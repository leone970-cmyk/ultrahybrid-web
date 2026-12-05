import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

// Isolated PostgreSQL only: no credentials, Supabase client, network or real athlete data.
// Temporary dependency: @electric-sql/pglite@0.6.1, as documented in HYROX_TEAMS.md.
let PGlite;
try {
  if (process.env.HYROX_PGLITE_ROOT) {
    const root = pathToFileURL(process.env.HYROX_PGLITE_ROOT.replace(/\/$/, '') + '/');
    ({ PGlite } = await import(new URL('dist/index.js', root)));
  } else {
    ({ PGlite } = await import('@electric-sql/pglite'));
  }
} catch (error) {
  if (process.env.HYROX_PGLITE_ROOT || error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
}

const owner = '20000000-0000-4000-8000-000000000001';
const other = '20000000-0000-4000-8000-000000000002';
const athlete = '900001';
const subscription = 700001;
const projection = (id = '1001') => ({ id, source: 'strava_api', displayOnly: true, name: 'Synthetic local activity' });
const codeIs = (promise, code) => assert.rejects(promise, error => {
  assert.equal(error.code, code, error.message);
  return true;
});

test('automatic Strava transport authorization and lifecycle in isolated PostgreSQL', {
  skip: !PGlite && 'Install temporary @electric-sql/pglite@0.6.1 and set HYROX_PGLITE_ROOT; production is never used.'
}, async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key);
    -- Only the existing token table's referenced contract is needed by this migration.
    create table public.integration_strava_tokens(
      user_id uuid primary key references auth.users(id) on delete cascade,
      access_token text not null default 'synthetic-never-used'
    );
    alter table public.integration_strava_tokens enable row level security;
    revoke all on public.integration_strava_tokens from public,anon,authenticated;
    grant all on public.integration_strava_tokens to service_role;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claims',true)::jsonb->>'sub','')::uuid
    $$;
    grant usage on schema auth to anon,authenticated,service_role;
  `);
  await db.query('insert into auth.users(id) values($1),($2)', [owner, other]);
  const sql = await readFile(new URL('../supabase/schema/automatic_strava_sync.sql', import.meta.url), 'utf8');
  await db.exec(sql);

  async function query(role, sql, params = [], uid = null) {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify(uid ? { sub: uid } : {})]);
    if (role) {
      assert.ok(['anon', 'authenticated', 'service_role'].includes(role));
      await db.exec('set role ' + role);
    }
    return db.query(sql, params);
  }
  const admin = (sql, params) => query(null, sql, params);
  const service = (sql, params) => query('service_role', sql, params);
  const readOwn = (uid = owner) => query('authenticated', 'select activity_id,activity from public.integration_strava_cache order by activity_id', [], uid);
  let epoch, sequence = 0;
  const connect = (uid = owner, id = athlete, reconnect = false, authorizedAt = null) => service(
    "select public.integration_sync_connect($1,$2,coalesce($3::timestamptz,now()-interval '1 day'),$4) as result",
    [uid, id, authorizedAt, reconnect]);
  const enqueue = (input = {}) => service('select public.integration_sync_enqueue($1,$2,$3,$4,$5,$6,$7,$8) as result', [
    input.key || 'synthetic-event-' + String(++sequence).padStart(12, '0'),
    input.owner ?? athlete, Object.hasOwn(input, 'subscription') ? input.subscription : subscription,
    input.object || '1001', input.type || 'activity', input.aspect || 'update', input.time ?? epoch - 60,
    input.revoked || false
  ]).then(result => result.rows[0].result);
  const claim = () => service('select * from public.integration_sync_claim(5)').then(result => result.rows);
  const finish = (job, activity = projection(job.object_id), removed = false) => service(
    'select public.integration_sync_finish($1,$2,$3,$4::jsonb,$5) as result',
    [job.id, job.generation, job.lease_token, activity === null ? null : JSON.stringify(activity), removed]
  ).then(result => result.rows[0].result);
  const retry = (job, when = new Date(Date.now() + 60000).toISOString()) => service(
    'select public.integration_sync_retry($1,$2,$3,$4,$5) as result',
    [job.id, job.generation, job.lease_token, when, 'synthetic-network-error']
  ).then(result => result.rows[0].result);
  async function reset() {
    await admin(`truncate public.integration_sync_jobs,public.integration_strava_cache,
      public.integration_sync_token_locks,public.integration_sync_connections,public.integration_strava_tokens cascade`);
    await admin('insert into public.integration_strava_tokens(user_id) values($1),($2)', [owner, other]);
    await admin('update public.integration_sync_config set subscription_id=$1,enabled=true where id=1', [subscription]);
    epoch = Number((await admin('select floor(extract(epoch from now())) as epoch')).rows[0].epoch);
    await connect();
    await connect(other, '900002');
  }
  async function scenario(name, fn) {
    await t.test(name, async () => { await reset(); await fn(); });
  }

  await scenario('private transport tables and all mutating RPCs are restricted to service_role', async () => {
    const tables = (await admin("select relname,relrowsecurity from pg_class where relnamespace='public'::regnamespace and relkind='r' and relname in ('integration_sync_config','integration_sync_connections','integration_sync_token_locks','integration_sync_jobs','integration_strava_cache')")).rows;
    assert.equal(tables.length, 5);
    assert.ok(tables.every(row => row.relrowsecurity));
    const funcs = (await admin(`select proname,prosecdef,
      has_function_privilege('authenticated',oid,'execute') as authenticated,
      has_function_privilege('anon',oid,'execute') as anon,
      has_function_privilege('service_role',oid,'execute') as service
      from pg_proc where pronamespace='public'::regnamespace and proname like 'integration_sync_%'`)).rows;
    assert.equal(funcs.length, 7);
    assert.ok(funcs.every(row => !row.prosecdef && !row.authenticated && !row.anon && row.service));
    await codeIs(query('authenticated', 'select * from public.integration_sync_config', [], owner), '42501');
    await codeIs(query('anon', 'select * from public.integration_strava_cache'), '42501');
    await codeIs(query('authenticated', 'select * from public.integration_sync_claim(1)', [], owner), '42501');
    await codeIs(query('authenticated', 'delete from public.integration_strava_cache where user_id=$1', [owner], owner), '42501');
  });

  await scenario('owner cache never exposes another athlete, hidden rows or expired rows', async () => {
    for (const [uid, id, hidden, expired] of [[owner, '1001', false, false], [other, '1002', false, false], [owner, '1003', true, false], [owner, '1004', false, true]]) {
      await service(`insert into public.integration_strava_cache(user_id,activity_id,activity,hidden,last_event_time,expires_at)
        values($1,$2,$3,$4,$5,case when $6 then now()-interval '1 second' else now()+interval '7 days' end)`,
      [uid, id, JSON.stringify(projection(id)), hidden, epoch, expired]);
    }
    assert.deepEqual((await readOwn()).rows.map(row => row.activity_id), ['1001']);
    assert.deepEqual((await readOwn(other)).rows.map(row => row.activity_id), ['1002']);
    assert.equal((await readOwn(null)).rows.length, 0);
    await codeIs(service(`insert into public.integration_strava_cache(user_id,activity_id,activity,last_event_time,expires_at)
      values($1,'1005',$2,$3,now()+interval '8 days')`, [owner, JSON.stringify(projection('1005')), epoch]), '23514');
    await codeIs(service(`insert into public.integration_strava_cache(user_id,activity_id,activity,last_event_time)
      values($1,'1006','{}'::jsonb,$2)`, [owner, epoch]), '23514');
  });

  await scenario('enqueue deduplicates delivery and rejects unknown, stale or future events', async () => {
    const key = 'synthetic-duplicate-event';
    assert.equal((await enqueue({ key, aspect: 'create' })).queued, true);
    assert.equal((await enqueue({ key, aspect: 'create' })).duplicate, true);
    for (const input of [{ subscription: 999 }, { owner: '999999' }, { time: epoch - 8 * 86400 }, { time: epoch + 3600 }, { type: 'athlete' }]) {
      assert.equal((await enqueue(input)).ignored, true);
    }
    assert.equal(Number((await service('select count(*) as n from public.integration_sync_jobs')).rows[0].n), 1);
  });

  await scenario('an unregistered NULL subscription never authorizes a webhook event', async () => {
    await admin('update public.integration_sync_config set subscription_id=null where id=1');
    assert.equal((await enqueue({ subscription: null })).ignored, true);
    assert.equal(Number((await service('select count(*) as n from public.integration_sync_jobs')).rows[0].n), 0);
  });

  await scenario('token refresh leases serialize callers and a stale unlock cannot release the successor', async () => {
    const lock = async () => (await service('select public.integration_sync_lock_token($1) as lease', [owner])).rows[0].lease;
    const first = await lock();
    assert.ok(first);
    assert.equal(await lock(), null);
    await admin("update public.integration_sync_token_locks set lease_until=now()-interval '1 second' where user_id=$1", [owner]);
    const next = await lock();
    assert.notEqual(next, first);
    await service('select public.integration_sync_unlock_token($1,$2)', [owner, first]);
    assert.equal(await lock(), null);
    await service('select public.integration_sync_unlock_token($1,$2)', [owner, next]);
    assert.ok(await lock());
  });

  await scenario('a crashed job is reclaimed with a new lease and stale workers cannot finish or retry it', async () => {
    await enqueue();
    const [first] = await claim();
    assert.equal(first.attempts, 1);
    assert.equal((await claim()).length, 0);
    await admin("update public.integration_sync_jobs set lease_until=now()-interval '1 second' where id=$1", [first.id]);
    const [next] = await claim();
    assert.equal(next.id, first.id);
    assert.equal(next.attempts, 2);
    assert.notEqual(next.lease_token, first.lease_token);
    assert.equal(await finish(first), false);
    assert.equal(await retry(first), false);
    assert.equal(await finish(next), true);
    assert.equal(await finish(next), false);
    assert.equal((await readOwn()).rows.length, 1);
  });

  await scenario('an expired lease cannot finish or retry even before another worker claims it', async () => {
    await enqueue();
    const [job] = await claim();
    await admin("update public.integration_sync_jobs set lease_until=now()-interval '1 second' where id=$1", [job.id]);
    assert.equal(await finish(job), false);
    assert.equal(await retry(job), false);
    assert.equal((await readOwn()).rows.length, 0);
  });

  await scenario('retry timing is bounded and invalid projections cannot enter the cache', async () => {
    await enqueue();
    const [job] = await claim();
    for (const value of [null, {}, { ...projection(), id: '9999' }, { ...projection(), source: 'manual' }, { ...projection(), displayOnly: false }]) {
      await assert.rejects(finish(job, value), /Invalid activity projection/);
    }
    assert.equal((await readOwn()).rows.length, 0);
    assert.equal(await retry(job, new Date(0).toISOString()), true);
    const delay = Number((await service('select extract(epoch from next_attempt_at-now()) as delay from public.integration_sync_jobs where id=$1', [job.id])).rows[0].delay);
    assert.ok(delay >= 14 && delay <= 15, String(delay));
    assert.equal((await claim()).length, 0);
    await admin("update public.integration_sync_jobs set next_attempt_at=now()-interval '1 second' where id=$1", [job.id]);
    const [next] = await claim();
    assert.equal(await retry(next, '2099-01-01T00:00:00Z'), true);
    const maximum = Number((await service('select extract(epoch from next_attempt_at-now()) as delay from public.integration_sync_jobs where id=$1', [job.id])).rows[0].delay);
    assert.ok(maximum >= 86399 && maximum <= 86400, String(maximum));
  });

  await scenario('new deletion immediately hides data and older or tied updates cannot resurrect it', async () => {
    await enqueue({ time: epoch - 90 });
    const [older] = await claim();
    await enqueue({ aspect: 'delete', time: epoch - 60 });
    assert.equal((await readOwn()).rows.length, 0);
    assert.equal(await finish(older), true);
    const [deletion] = await claim();
    assert.equal(await finish(deletion, null, true), true);
    for (const time of [epoch - 80, epoch - 60]) {
      await enqueue({ time });
      const [update] = await claim();
      assert.equal(await finish(update), true);
      assert.equal((await readOwn()).rows.length, 0);
    }
    const cached = (await service('select activity,hidden,last_event_time from public.integration_strava_cache')).rows[0];
    assert.equal(cached.activity, null);
    assert.equal(cached.hidden, true);
    assert.equal(Number(cached.last_event_time), epoch - 60);
  });

  await scenario('an older delete cannot remove a newer fetched version', async () => {
    await enqueue({ time: epoch - 20 });
    assert.equal(await finish((await claim())[0]), true);
    await enqueue({ aspect: 'delete', time: epoch - 40 });
    assert.equal((await readOwn()).rows.length, 1);
    assert.equal(await finish((await claim())[0], null, true), true);
    assert.equal((await readOwn()).rows.length, 1);
  });

  await scenario('reconnect replaces generation and old leases or preauthorization events cannot repopulate it', async () => {
    await enqueue();
    const [old] = await claim();
    const before = (await service('select generation from public.integration_sync_connections where user_id=$1', [owner])).rows[0].generation;
    await connect();
    assert.equal((await service('select generation from public.integration_sync_connections where user_id=$1', [owner])).rows[0].generation, before);
    await connect(owner, athlete, true, new Date(epoch * 1000).toISOString());
    const after = (await service('select generation from public.integration_sync_connections where user_id=$1', [owner])).rows[0].generation;
    assert.notEqual(after, before);
    assert.equal(await finish(old), false);
    assert.equal(await retry(old), false);
    assert.equal((await enqueue({ time: epoch - 1 })).ignored, true);
    assert.equal((await enqueue({ time: epoch })).queued, true);
    assert.equal(await finish((await claim())[0]), true);
  });

  await scenario('revocation cascades through cache, jobs and token leases and prevents in-flight writes', async () => {
    await enqueue();
    assert.equal(await finish((await claim())[0]), true);
    await enqueue({ object: '1002' });
    const [inflight] = await claim();
    await service('select public.integration_sync_lock_token($1)', [owner]);
    const result = await enqueue({ type: 'athlete', object: athlete, revoked: true, time: epoch });
    assert.equal(result.revoked, true);
    for (const table of ['integration_strava_tokens', 'integration_sync_connections', 'integration_sync_jobs', 'integration_sync_token_locks', 'integration_strava_cache']) {
      assert.equal(Number((await service('select count(*) as n from public.' + table + ' where user_id=$1', [owner])).rows[0].n), 0, table);
    }
    assert.equal(await finish(inflight), false);
    assert.equal((await enqueue({ time: epoch })).ignored, true);
    assert.equal((await readOwn()).rows.length, 0);
  });

  await scenario('expired jobs are physically removed and the migration is repeatable without losing live data', async () => {
    await enqueue();
    const [job] = await claim();
    await admin("update public.integration_sync_jobs set expires_at=now()-interval '1 second' where id=$1", [job.id]);
    assert.equal(await finish(job), false);
    assert.equal((await claim()).length, 0);
    assert.equal(Number((await service('select count(*) as n from public.integration_sync_jobs')).rows[0].n), 0);
    await enqueue({ object: '1002' });
    assert.equal(await finish((await claim())[0]), true);
    const before = (await readOwn()).rows;
    await admin('select 1');
    await db.exec(sql);
    assert.deepEqual((await readOwn()).rows, before);
  });
});

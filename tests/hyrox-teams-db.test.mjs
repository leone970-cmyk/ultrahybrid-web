import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

// Optional local PostgreSQL integration suite. It never connects to Supabase or
// reads a production credential. See HYROX_TEAMS.md for the temporary dependency.
let PGlite, pgcrypto;
try {
  if (process.env.HYROX_PGLITE_ROOT) {
    const root = pathToFileURL(process.env.HYROX_PGLITE_ROOT.replace(/\/$/, '') + '/');
    ({ PGlite } = await import(new URL('dist/index.js', root)));
    ({ pgcrypto } = await import(new URL('dist/contrib/pgcrypto.js', root)));
  } else {
    ({ PGlite } = await import('@electric-sql/pglite'));
    ({ pgcrypto } = await import('@electric-sql/pglite/contrib/pgcrypto'));
  }
} catch (error) {
  if (process.env.HYROX_PGLITE_ROOT || error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
}

const ids = Array.from({ length: 7 }, (_, n) => `10000000-0000-4000-8000-${String(n + 1).padStart(12, '0')}`);
const stations = ['ski', 'sled_push', 'sled_pull', 'burpee', 'row', 'farmers', 'lunge', 'wallball'];
const summary = extra => ({ schema: 1, basis: 'individual', runPaceSec: 300, stationSeconds: { ski: 240 }, source: { kind: 'race', event: 'Local test', date: '2025-11-01', category: 'Individual', sourceId: 'synthetic-only' }, officialTotalSec: 5400, penaltySec: 120, context: '', ...extra });
const doubles = () => ({ schema: 1, status: 'ready', runPaceSec: 300, roxzoneSec: 120, transitionSec: 40, stations: stations.map(key => ({ key, targetSec: 240, allocations: [{ userId: ids[0], share: 60 }, { userId: ids[1], share: 40 }] })) });
const relay = () => ({ schema: 1, status: 'ready', stations: stations.map((key, n) => ({ key, allocations: [{ userId: ids[Math.floor(n / 2)], share: 100 }] })) });
const codeIs = (promise, code) => assert.rejects(promise, error => { assert.equal(error.code, code, error.message); return true; });

test('HYROX team authorization and constraints in isolated local PostgreSQL', { skip: !PGlite && 'Install temporary @electric-sql/pglite and set HYROX_PGLITE_ROOT; no production DB is used.' }, async t => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create schema extensions;
    create extension pgcrypto with schema extensions;
    create table auth.users(id uuid primary key, is_anonymous boolean not null default false);
    create table public.profiles(id uuid primary key references auth.users(id) on delete cascade, name text not null, role text not null);
    create table public.athlete_data(id uuid primary key references public.profiles(id) on delete cascade, coach_id uuid not null references public.profiles(id), name text not null, payload jsonb not null default '{}', version integer not null default 0);
    create table public.coach_groups(id uuid primary key default gen_random_uuid(), coach_id uuid not null references public.profiles(id) on delete cascade, name text not null, members uuid[] not null default '{}');
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claims', true)::jsonb->>'sub','')::uuid
    $$;
    create function auth.jwt() returns jsonb language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claims', true),'')::jsonb,'{}'::jsonb)
    $$;
    grant usage on schema auth to anon, authenticated;
  `);
  for (const id of ids.slice(0, 6)) await db.query('insert into auth.users(id,is_anonymous) values($1,$2)', [id, id === ids[5]]);
  await db.exec(await readFile(new URL('../supabase/schema/hyrox_teams.sql', import.meta.url), 'utf8'));

  async function identity(id, { role = 'authenticated', anonymous = false } = {}) {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({ ...(id ? { sub: id } : {}), role, is_anonymous: anonymous })]);
    await db.exec(role === 'anon' ? 'set role anon' : 'set role authenticated');
  }
  async function action(id, input, options) {
    await identity(id, options);
    const result = await db.query('select public.hyrox_team_action($1::jsonb) as result', [JSON.stringify(input)]);
    return result.rows[0].result;
  }
  async function admin(sql, params = []) { await db.exec('reset role'); return db.query(sql, params); }
  let doubleTeam, doubleCode, spareCode, planA, planB, relayTeam, relaySpare;

  await t.test('private tables have RLS and only the authenticated dispatcher is callable', async () => {
    const tables = await admin("select relname,relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='hyrox_private' and c.relkind='r'");
    assert.equal(tables.rows.length, 5);
    assert.ok(tables.rows.every(row => row.relrowsecurity));
    const grants = await admin("select has_function_privilege('anon','public.hyrox_team_action(jsonb)','execute') as anonymous,has_function_privilege('authenticated','public.hyrox_team_action(jsonb)','execute') as caller,has_function_privilege('authenticated','hyrox_private.clean_performance(jsonb)','execute') as helper,has_table_privilege('authenticated','hyrox_private.members','select') as direct_read");
    assert.deepEqual(grants.rows[0], { anonymous: false, caller: true, helper: false, direct_read: false });
  });

  await t.test('anonymous role, missing identity, deleted identity and anonymous accounts are denied', async () => {
    await codeIs(action(null, { action: 'list' }, { role: 'anon' }), '42501');
    await codeIs(action(null, { action: 'list' }), 'PT401');
    await codeIs(action(ids[6], { action: 'list' }), 'PT401');
    await codeIs(action(ids[5], { action: 'list' }), 'PT401');
    await codeIs(action(ids[0], { action: 'list' }, { anonymous: true }), 'PT401');
  });

  await t.test('creation binds ownership and membership to auth.uid and shares no historical data', async () => {
    await codeIs(action(ids[0], { action: 'create', name: 'Local duo', format: 'doubles', displayName: 'Alpha', userId: ids[1] }), 'PT400');
    const result = await action(ids[0], { action: 'create', name: 'Local duo', format: 'doubles', displayName: 'Alpha' });
    doubleTeam = result.team;
    assert.equal(result.userId, ids[0]);
    assert.equal(doubleTeam.ownerId, ids[0]);
    assert.equal(doubleTeam.capacity, 2);
    assert.equal(doubleTeam.members.length, 1);
    assert.equal(doubleTeam.members[0].performance, null);
    assert.equal(doubleTeam.members[0].sharedAt, null);
  });

  await t.test('outsiders cannot list, read or mutate another team, even by direct RPC', async () => {
    assert.deepEqual((await action(ids[1], { action: 'list' })).teams, []);
    for (const kind of ['detail', 'invite', 'leave', 'unshare']) await codeIs(action(ids[1], { action: kind, teamId: doubleTeam.id }), 'PT403');
    await identity(ids[1]);
    await codeIs(db.query('select * from hyrox_private.members'), '42501');
    await codeIs(db.query("select hyrox_private.clean_performance('{}'::jsonb)"), '42501');
  });

  await t.test('invitations persist only a hash; accepted membership uses the joining identity', async () => {
    const invite = await action(ids[0], { action: 'invite', teamId: doubleTeam.id }); doubleCode = invite.code;
    spareCode = (await action(ids[0], { action: 'invite', teamId: doubleTeam.id })).code;
    assert.match(doubleCode, /^[0-9a-f]{32}$/);
    const stored = await admin('select encode(token_hash,\'hex\') as digest,expires_at-created_at as lifetime from hyrox_private.invites where team_id=$1 order by created_at,id', [doubleTeam.id]);
    assert.equal(stored.rows[0].digest.length, 64);
    assert.ok(!JSON.stringify(stored.rows).includes(doubleCode));
    doubleTeam = (await action(ids[1], { action: 'join', code: doubleCode, displayName: 'Beta' })).team;
    assert.equal(doubleTeam.members.length, 2);
    assert.equal(doubleTeam.members[1].userId, ids[1]);
    assert.equal(doubleTeam.members[1].performance, null);
  });

  await t.test('an accepted invite is single use, retries by its member are safe, and full teams cannot overfill', async () => {
    assert.equal((await action(ids[1], { action: 'join', code: doubleCode, displayName: 'Beta' })).team.members.length, 2);
    await codeIs(action(ids[2], { action: 'join', code: doubleCode, displayName: 'Gamma' }), 'PT400');
    await codeIs(action(ids[2], { action: 'join', code: spareCode, displayName: 'Gamma' }), 'PT409');
    await codeIs(action(ids[0], { action: 'invite', teamId: doubleTeam.id }), 'PT409');
    await codeIs(action(ids[1], { action: 'revokeInvites', teamId: doubleTeam.id }), 'PT403');
    const unused = await admin('select consumed_at from hyrox_private.invites where token_hash=extensions.digest($1,\'sha256\')', [spareCode]);
    assert.equal(unused.rows[0].consumed_at, null);
  });

  await t.test('direct RPC sharing requires consent, rejects private fields and cannot impersonate a teammate', async () => {
    const base = { action: 'share', teamId: doubleTeam.id, consent: true, performance: summary() };
    await codeIs(action(ids[0], { ...base, consent: false }), 'PT400');
    await codeIs(action(ids[0], { ...base, userId: ids[1] }), 'PT400');
    await codeIs(action(ids[0], { ...base, performance: summary({ email: 'private@example.test' }) }), 'PT400');
    await codeIs(action(ids[0], { ...base, performance: summary({ source: { kind: 'manual', phone: 'private' } }) }), 'PT400');
    await codeIs(action(ids[0], { ...base, performance: summary({ penaltySec: 5400 }) }), 'PT400');
    doubleTeam = (await action(ids[0], { ...base, performance: summary({ adjustedTotalSec: 1 }) })).team;
    const shared = (await action(ids[1], { action: 'detail', teamId: doubleTeam.id })).team.members[0].performance;
    assert.equal(shared.adjustedTotalSec, 5280);
    assert.equal(shared.officialTotalSec, 5400);
    assert.equal(shared.stationSeconds.row, null);
    assert.equal(doubleTeam.members[1].performance, null);
  });

  await t.test('each member shares their own explicit snapshot and collective basis remains visible', async () => {
    doubleTeam = (await action(ids[1], { action: 'share', teamId: doubleTeam.id, consent: true, performance: summary({ basis: 'team', source: { kind: 'race', category: 'Doubles' }, penaltySec: null }) })).team;
    const readByOwner = (await action(ids[0], { action: 'detail', teamId: doubleTeam.id })).team;
    assert.equal(readByOwner.members[1].performance.basis, 'team');
    assert.equal(readByOwner.members[1].performance.adjustedTotalSec, null);
    assert.equal(readByOwner.members[0].performance.basis, 'individual');
  });

  await t.test('strategy save rejects stale data and invalid allocations; valid doubles plans are shared', async () => {
    const base = { action: 'plan', teamId: doubleTeam.id, dataVersion: doubleTeam.dataVersion, title: 'Plan A', strategy: doubles() };
    await codeIs(action(ids[0], { ...base, dataVersion: doubleTeam.dataVersion - 1 }), 'PT409');
    const foreign = doubles(); foreign.stations[0].allocations[0].userId = ids[2];
    await codeIs(action(ids[0], { ...base, strategy: foreign }), 'PT400');
    doubleTeam = (await action(ids[0], base)).team; planA = doubleTeam.plans[0];
    assert.equal(planA.authorId, ids[0]);
    assert.equal(planA.stale, false);
    assert.equal(planA.strategy.roxzoneSec, 120);
    assert.equal((await action(ids[1], { action: 'detail', teamId: doubleTeam.id })).team.plans[0].id, planA.id);
  });

  await t.test('plan ownership and optimistic version prevent overwriting another person or device', async () => {
    const update = { action: 'plan', teamId: doubleTeam.id, id: planA.id, version: planA.version, dataVersion: doubleTeam.dataVersion, title: 'Plan A revised', strategy: doubles() };
    await codeIs(action(ids[1], update), 'PT403');
    await codeIs(action(ids[1], { action: 'deletePlan', teamId: doubleTeam.id, id: planA.id, version: planA.version }), 'PT403');
    doubleTeam = (await action(ids[0], update)).team; planA = doubleTeam.plans[0];
    assert.equal(planA.version, 2);
    await codeIs(action(ids[0], update), 'PT409');
    doubleTeam = (await action(ids[1], { action: 'plan', teamId: doubleTeam.id, title: 'Plan B', dataVersion: doubleTeam.dataVersion, strategy: { status: 'draft', stations: [] } })).team;
    planB = doubleTeam.plans.find(p => p.authorId === ids[1]);
    assert.ok(planB);
  });

  await t.test('sharing updates and withdrawal invalidate prior strategies and immediately remove snapshots', async () => {
    doubleTeam = (await action(ids[0], { action: 'share', teamId: doubleTeam.id, consent: true, performance: summary({ runPaceSec: 310 }) })).team;
    assert.ok(doubleTeam.plans.every(plan => plan.stale));
    doubleTeam = (await action(ids[1], { action: 'unshare', teamId: doubleTeam.id })).team;
    const withdrawn = doubleTeam.members.find(member => member.userId === ids[1]);
    assert.equal(withdrawn.performance, null);
    assert.equal(withdrawn.sharedAt, null);
    assert.equal((await action(ids[0], { action: 'detail', teamId: doubleTeam.id })).team.members[1].performance, null);
  });

  await t.test('only owner removes a member; removal revokes access and removes their authored plans', async () => {
    await codeIs(action(ids[1], { action: 'removeMember', teamId: doubleTeam.id, userId: ids[0] }), 'PT403');
    await codeIs(action(ids[0], { action: 'removeMember', teamId: doubleTeam.id, userId: ids[0] }), 'PT400');
    doubleTeam = (await action(ids[0], { action: 'removeMember', teamId: doubleTeam.id, userId: ids[1] })).team;
    assert.equal(doubleTeam.members.length, 1);
    assert.ok(!doubleTeam.plans.find(p => p.id === planB.id));
    await codeIs(action(ids[1], { action: 'detail', teamId: doubleTeam.id }), 'PT403');
    await codeIs(action(ids[1], { action: 'join', code: doubleCode, displayName: 'Beta' }), 'PT400');
    await codeIs(action(ids[1], { action: 'join', code: spareCode, displayName: 'Beta' }), 'PT400');
  });

  await t.test('revocation and expiry prevent accepting an otherwise valid unused invite', async () => {
    await action(ids[0], { action: 'revokeInvites', teamId: doubleTeam.id });
    await codeIs(action(ids[2], { action: 'join', code: spareCode, displayName: 'Gamma' }), 'PT400');
    const expiring = await action(ids[0], { action: 'invite', teamId: doubleTeam.id });
    await admin('update hyrox_private.invites set expires_at=now()-interval \'1 second\' where token_hash=extensions.digest($1,\'sha256\')', [expiring.code]);
    await codeIs(action(ids[2], { action: 'join', code: expiring.code, displayName: 'Gamma' }), 'PT400');
  });

  await t.test('relay drafts can be partial, but ready requires four current members', async () => {
    relayTeam = (await action(ids[0], { action: 'create', name: 'Local relay', format: 'relay', displayName: 'Alpha' })).team;
    relayTeam = (await action(ids[0], { action: 'plan', teamId: relayTeam.id, dataVersion: relayTeam.dataVersion, title: 'Draft', strategy: { status: 'draft', stations: [{ key: 'ski', allocations: [{ userId: ids[0], share: 100 }] }] } })).team;
    const soloReady = relay(); soloReady.stations.forEach(row => row.allocations = [{ userId: ids[0], share: 100 }]);
    await codeIs(action(ids[0], { action: 'plan', teamId: relayTeam.id, dataVersion: relayTeam.dataVersion, title: 'Premature', strategy: soloReady }), 'PT400');
    relaySpare = (await action(ids[0], { action: 'invite', teamId: relayTeam.id })).code;
    for (let i = 1; i < 4; i++) {
      const invite = await action(ids[0], { action: 'invite', teamId: relayTeam.id });
      relayTeam = (await action(ids[i], { action: 'join', code: invite.code, displayName: `Member ${i + 1}` })).team;
    }
    assert.equal(relayTeam.members.length, 4);
    assert.equal(relayTeam.capacity, 4);
  });

  await t.test('relay enforces one complete block per station and two blocks per participant', async () => {
    const base = { action: 'plan', teamId: relayTeam.id, dataVersion: relayTeam.dataVersion, title: 'Relay ready', strategy: relay() };
    const sharedStation = relay(); sharedStation.stations[0].allocations = [{ userId: ids[0], share: 50 }, { userId: ids[1], share: 50 }];
    await codeIs(action(ids[0], { ...base, strategy: sharedStation }), 'PT400');
    const uneven = relay(); uneven.stations[0].allocations = [{ userId: ids[1], share: 100 }];
    await codeIs(action(ids[0], { ...base, strategy: uneven }), 'PT400');
    const partial = relay(); partial.stations.pop();
    await codeIs(action(ids[0], { ...base, strategy: partial }), 'PT400');
    relayTeam = (await action(ids[0], base)).team;
    assert.equal(relayTeam.plans.find(p => p.title === 'Relay ready').strategy.status, 'ready');
  });

  await t.test('owner leave transfers administration, withdraws snapshots/plans and revokes outstanding invites', async () => {
    assert.equal((await action(ids[0], { action: 'leave', teamId: relayTeam.id })).left, true);
    relayTeam = (await action(ids[1], { action: 'detail', teamId: relayTeam.id })).team;
    assert.equal(relayTeam.ownerId, ids[1]);
    assert.equal(relayTeam.members.length, 3);
    assert.equal(relayTeam.plans.length, 0);
    await codeIs(action(ids[0], { action: 'detail', teamId: relayTeam.id }), 'PT403');
    await codeIs(action(ids[4], { action: 'join', code: relaySpare, displayName: 'New' }), 'PT400');
  });

  await t.test('account deletion cascade also invalidates strategies and removes former member data', async () => {
    relayTeam = (await action(ids[1], { action: 'plan', teamId: relayTeam.id, dataVersion: relayTeam.dataVersion, title: 'Member draft', strategy: { status: 'draft', stations: [] } })).team;
    const oldVersion = relayTeam.dataVersion;
    await admin('delete from auth.users where id=$1', [ids[3]]);
    relayTeam = (await action(ids[1], { action: 'detail', teamId: relayTeam.id })).team;
    assert.equal(relayTeam.members.length, 2);
    assert.ok(relayTeam.dataVersion > oldVersion);
    assert.equal(relayTeam.plans[0].stale, true);
    await codeIs(action(ids[3], { action: 'list' }), 'PT401');
  });

  await t.test('last member leaving deletes the team and its invitation records', async () => {
    assert.equal((await action(ids[0], { action: 'leave', teamId: doubleTeam.id })).left, true);
    const rows = await admin('select count(*)::integer as n from hyrox_private.teams where id=$1', [doubleTeam.id]);
    assert.equal(rows.rows[0].n, 0);
    await codeIs(action(ids[0], { action: 'detail', teamId: doubleTeam.id }), 'PT403');
  });

  await t.test('team and invitation limits apply even when the Edge Function is bypassed', async () => {
    let team;
    for (let i = 0; i < 12; i++) team = (await action(ids[4], { action: 'create', name: `Local limit ${i}`, format: 'doubles', displayName: 'Local tester' })).team;
    await codeIs(action(ids[4], { action: 'create', name: 'Thirteenth', format: 'doubles', displayName: 'Local tester' }), 'PT429');
    for (let i = 0; i < 10; i++) await action(ids[4], { action: 'invite', teamId: team.id });
    await codeIs(action(ids[4], { action: 'invite', teamId: team.id }), 'PT429');
    await action(ids[4], { action: 'revokeInvites', teamId: team.id });
    await codeIs(action(ids[4], { action: 'invite', teamId: team.id }), 'PT429');
  });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

// Entirely local PostgreSQL integration tests. No Supabase endpoint, production
// token or real user is read. The optional dependency lives outside the app.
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

const uuid = n => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const users = { coachA: uuid(1), coachB: uuid(2), athleteA: uuid(3), athleteB: uuid(4), athleteC: uuid(5), ungrouped: uuid(6), foreign: uuid(7), unrelated: uuid(8), anonymous: uuid(9) };
const groupId = uuid(101);
const keys = ['ski', 'sled_push', 'sled_pull', 'burpee', 'row', 'farmers', 'lunge', 'wallball'];
const clockSplits = (run = 300, station = 240) => Object.fromEntries([
  ...Array.from({ length: 8 }, (_, i) => [`run_${i + 1}`, { tempo: run }]),
  ...keys.map(key => [key, { tempo: station, notes: 'PRIVATE_STATION_NOTES' }])
]);
const race = (id, date, options = {}) => ({
  id, sourceId: `official-${id}`, name: `Local race ${id}`, date, category: 'Individual Open',
  splits: clockSplits(), total: 5400, officialTotalSeconds: 5400, penaltySeconds: 120,
  notes: ['PRIVATE_RACE_NOTES'], raceContext: 'PRIVATE_RECOVERY_CONTEXT',
  recoveryReport: { diagnosis: 'PRIVATE_HEALTH_DETAIL' },
  ...options
});
const profilePayload = history => ({
  hyrox: { _history: history },
  email: 'PRIVATE_PAYLOAD_EMAIL', phone: 'PRIVATE_PAYLOAD_PHONE',
  health: { injury: 'PRIVATE_INJURY_DETAIL' },
  activities: [{ description: 'PRIVATE_NON_HYROX_HISTORY' }],
  notes: 'PRIVATE_GENERAL_NOTES'
});
const failCode = (promise, code) => assert.rejects(promise, error => { assert.equal(error.code, code, error.message); return true; });
const getMember = (team, userId) => {
  const member = team.members.find(item => item.userId === userId);
  assert.ok(member, `Expected local test member ${userId}`);
  return member;
};
const noPrivatePayload = value => assert.ok(!JSON.stringify(value).includes('PRIVATE_'), 'A response leaked a field outside the sports whitelist');

async function bootstrapApp(db) {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create schema extensions;
    create extension pgcrypto with schema extensions;
    create table auth.users(id uuid primary key, is_anonymous boolean not null default false);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claims', true)::jsonb->>'sub','')::uuid
    $$;
    create function auth.jwt() returns jsonb language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claims', true),'')::jsonb,'{}'::jsonb)
    $$;
    create function auth.role() returns text language sql stable as $$
      select auth.jwt()->>'role'
    $$;
    grant usage on schema auth to anon, authenticated, service_role;
    create table public.profiles(
      id uuid primary key references auth.users(id) on delete cascade,
      name text not null,
      role text not null check(role in ('coach','aluno'))
    );
    create table public.athlete_data(
      id uuid primary key references public.profiles(id) on delete cascade,
      coach_id uuid not null references public.profiles(id),
      name text not null,
      payload jsonb not null,
      version integer not null default 0,
      email text,
      phone text
    );
    create table public.coach_groups(
      id uuid primary key default gen_random_uuid(),
      coach_id uuid not null references public.profiles(id) on delete cascade,
      name text not null,
      members uuid[] not null default '{}',
      payload jsonb not null default '{}',
      version integer not null default 0,
      updated_at timestamptz not null default now()
    );
    alter table public.profiles enable row level security;
    alter table public.athlete_data enable row level security;
    alter table public.coach_groups enable row level security;
    -- Keep table grants permissive here so mutation tests exercise RLS itself.
    grant select,insert,update,delete on public.profiles,public.athlete_data to authenticated;
    grant select,insert,update,delete on public.coach_groups to authenticated;
    grant all on public.profiles,public.athlete_data,public.coach_groups to service_role;
    create policy own_profile on public.profiles for select to authenticated using(id=auth.uid());
    create policy assigned_read on public.athlete_data for select to authenticated using(
      id=auth.uid() or (coach_id=auth.uid() and exists(select 1 from public.profiles where id=auth.uid() and role='coach'))
    );
    create policy assigned_update on public.athlete_data for update to authenticated using(
      id=auth.uid() or (coach_id=auth.uid() and exists(select 1 from public.profiles where id=auth.uid() and role='coach'))
    ) with check(
      id=auth.uid() or (coach_id=auth.uid() and exists(select 1 from public.profiles where id=auth.uid() and role='coach'))
    );
    create policy coach_groups_own on public.coach_groups for all to authenticated using(
      coach_id=auth.uid() and exists(select 1 from public.profiles where id=auth.uid() and role='coach')
    ) with check(
      coach_id=auth.uid() and exists(select 1 from public.profiles where id=auth.uid() and role='coach')
    );
    -- Literal existing guard, supplied as read-only production metadata.
    -- The new coach-assignment guard must coexist with this validation.
    create function public.guard_athlete_update() returns trigger
    language plpgsql security invoker set search_path=public as $$
    begin
      if new.version<>old.version+1 then raise exception 'Invalid version'; end if;
      if auth.uid()=old.id
        and not exists(select 1 from public.profiles where id=auth.uid() and role='coach')
        and (new.payload-array['done','notes','prs','hyrox','nextChallenge','fitness','lesao'])
          is distinct from (old.payload-array['done','notes','prs','hyrox','nextChallenge','fitness','lesao']) then
        raise exception 'Aluno pode alterar somente seus resultados';
      end if;
      return new;
    end;
    $$;
    create trigger protect_training before update on public.athlete_data
      for each row execute function public.guard_athlete_update();
  `);
}

test('existing athlete roster and profile sync authorization in local PostgreSQL', { skip: !PGlite && 'Install temporary @electric-sql/pglite and set HYROX_PGLITE_ROOT; production is never used.' }, async t => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  await bootstrapApp(db);
  const sourceByUser = new Map();
  for (const [name, id] of Object.entries(users)) {
    await db.query('insert into auth.users(id,is_anonymous) values($1,$2)', [id, name === 'anonymous']);
    await db.query('insert into public.profiles(id,name,role) values($1,$2,$3)', [id, `Local ${name}`, name.startsWith('coach') ? 'coach' : 'aluno']);
  }
  for (const [name, id] of Object.entries(users)) {
    if (name === 'unrelated') continue;
    let payload = profilePayload([race(`${name}-record`, '2026-01-01')]);
    if (name === 'athleteA') payload = profilePayload([
      race('older', '2025-01-01', { splits: clockSplits(320, 260) }),
      race('individual-latest', '2026-05-01'),
      race('excluded-individual', '2026-06-01', { excludeFromEstimate: true, splits: clockSplits(200, 100) }),
      race('collective-latest', '2026-07-01', { category: 'Duplas Open', splits: clockSplits(220, 100) })
    ]);
    if (name === 'athleteB') payload = { ...profilePayload([]), hyrox: { _history: [], ...clockSplits(310, 250) } };
    if (name === 'athleteC') payload = profilePayload([]);
    sourceByUser.set(id, payload);
    const coach = name === 'coachB' || name === 'foreign' ? users.coachB : users.coachA;
    await db.query('insert into public.athlete_data(id,coach_id,name,payload,version,email,phone) values($1,$2,$3,$4::jsonb,1,$5,$6)', [id, coach, `Local ${name}`, JSON.stringify(payload), 'PRIVATE_TABLE_EMAIL', 'PRIVATE_TABLE_PHONE']);
  }
  // The foreign ID is deliberately present in this local coach-created group.
  // Eligibility must still check its current coach relationship independently.
  await db.query('insert into public.coach_groups(id,coach_id,name,members,payload) values($1,$2,$3,$4::uuid[],$5::jsonb)', [groupId, users.coachA, 'Local established group', [users.athleteA, users.athleteB, users.athleteC, users.foreign], JSON.stringify({ private: 'PRIVATE_GROUP_PAYLOAD' })]);
  const policySnapshot = async () => (await db.query("select tablename,policyname,cmd,roles::text,qual,with_check from pg_policies where schemaname='public' order by tablename,policyname")).rows;
  const originalPolicies = await policySnapshot();
  await db.exec(await readFile(new URL('../supabase/schema/hyrox_teams.sql', import.meta.url), 'utf8'));

  async function identity(id, { role = 'authenticated', anonymous = false } = {}) {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({ ...(id ? { sub: id } : {}), role, is_anonymous: anonymous })]);
    await db.exec(role === 'anon' ? 'set role anon' : 'set role authenticated');
  }
  async function action(id, input, options) {
    await identity(id, options);
    return (await db.query('select public.hyrox_team_action($1::jsonb) as result', [JSON.stringify(input)])).rows[0].result;
  }
  async function admin(sql, params = []) { await db.exec('reset role'); return db.query(sql, params); }
  async function updateSource(id, change) {
    const payload = structuredClone(sourceByUser.get(id));
    change(payload); sourceByUser.set(id, payload);
    await admin('update public.athlete_data set payload=$2::jsonb,version=version+1 where id=$1', [id, JSON.stringify(payload)]);
  }
  const create = async (id, name, format = 'relay') => (await action(id, { action: 'create', name, format, displayName: `Local ${id.slice(-2)}` })).team;
  let coachTeam, peerTeam, ungroupedTeam, foreignCoachTeam, trackedPlan;

  await t.test('existing table policies stay unchanged and sync preferences remain private', async () => {
    await admin('select 1');
    assert.deepEqual(await policySnapshot(), originalPolicies);
    const privacy = (await admin("select c.relrowsecurity as rls,has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE') as anon_access,has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE') as client_access from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='hyrox_private' and c.relname='profile_sync_preferences'")).rows[0];
    assert.deepEqual(privacy, { rls: true, anon_access: false, client_access: false });
    const exposedHelpers = (await admin("select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='hyrox_private' and p.proname<>'team_action' and has_function_privilege('authenticated',p.oid,'EXECUTE')")).rows;
    assert.deepEqual(exposedHelpers, []);
  });

  await t.test('coach roster contains only current eligible athletes and returns no profile payload', async () => {
    coachTeam = await create(users.coachA, 'Local coach roster');
    foreignCoachTeam = await create(users.coachB, 'Local other coach');
    const roster = await action(users.coachA, { action: 'roster', teamId: coachTeam.id });
    assert.equal(roster.scope, 'coach_roster');
    assert.equal(roster.userId, users.coachA);
    assert.equal(roster.teamId, coachTeam.id);
    assert.deepEqual(roster.candidates.map(c => c.userId).sort(), [users.athleteA, users.athleteB, users.athleteC, users.ungrouped].sort());
    for (const candidate of roster.candidates) {
      assert.deepEqual(Object.keys(candidate).sort(), ['alreadyMember', 'canSyncProfile', 'displayName', 'userId']);
      assert.equal(candidate.alreadyMember, false);
      assert.equal(candidate.canSyncProfile, true);
    }
    noPrivatePayload(roster);
    const other = await action(users.coachB, { action: 'roster', teamId: foreignCoachTeam.id });
    assert.deepEqual(other.candidates.map(c => c.userId), [users.foreign]);
  });

  await t.test('only the team owner can list a roster or add selected linked athletes', async () => {
    await failCode(action(null, { action: 'roster', teamId: coachTeam.id }, { role: 'anon' }), '42501');
    await failCode(action(users.athleteA, { action: 'roster', teamId: coachTeam.id }), 'PT403');
    await failCode(action(users.coachB, { action: 'addMember', teamId: coachTeam.id, userId: users.foreign }), 'PT403');
    await failCode(action(users.coachA, { action: 'addMember', teamId: coachTeam.id, userId: users.foreign }), 'PT403');
    await failCode(action(users.coachA, { action: 'addMember', teamId: coachTeam.id, userId: users.unrelated }), 'PT403');
    assert.equal((await action(users.coachA, { action: 'detail', teamId: coachTeam.id })).team.members.length, 1);
  });

  await t.test('coach adds a selected athlete without code and syncs only the latest usable individual snapshot', async () => {
    coachTeam = (await action(users.coachA, { action: 'addMember', teamId: coachTeam.id, userId: users.athleteA })).team;
    const member = getMember(coachTeam, users.athleteA);
    assert.equal(member.sync.mode, 'coach');
    assert.equal(member.sync.status, 'shared');
    assert.equal(member.sync.managedBy, users.coachA);
    assert.equal(member.sync.managedByName, 'Local coachA');
    assert.equal(member.sync.sourceKind, 'history');
    assert.equal(member.sync.recordId, 'individual-latest');
    assert.equal(member.sync.sourceVersion, 1);
    assert.equal(member.performance.basis, 'individual');
    assert.equal(member.performance.runPaceSec, 300);
    assert.equal(member.performance.stationSeconds.ski, 240);
    assert.equal(member.performance.source.category, 'Individual Open');
    assert.equal(member.performance.source.date, '2026-05-01');
    assert.equal(member.performance.officialTotalSec, 5400);
    assert.equal(member.performance.penaltySec, 120);
    assert.equal(member.performance.adjustedTotalSec, 5280);
    assert.equal(member.performance.context, '');
    assert.ok(member.sharedAt);
    noPrivatePayload(coachTeam);
    const ownView = (await action(users.athleteA, { action: 'detail', teamId: coachTeam.id })).team;
    assert.equal(getMember(ownView, users.athleteA).sync.mode, 'coach');
    const roster = await action(users.coachA, { action: 'roster', teamId: coachTeam.id });
    assert.equal(roster.candidates.find(c => c.userId === users.athleteA).alreadyMember, true);
  });

  await t.test('registered station times are a manual fallback and absence is explicit pending data', async () => {
    coachTeam = (await action(users.coachA, { action: 'addMember', teamId: coachTeam.id, userId: users.athleteB })).team;
    const registered = getMember(coachTeam, users.athleteB);
    assert.equal(registered.sync.sourceKind, 'registered');
    assert.equal(registered.sync.mode, 'coach');
    assert.equal(registered.performance.basis, 'manual');
    assert.equal(registered.performance.runPaceSec, 310);
    assert.equal(registered.performance.stationSeconds.ski, 250);
    assert.equal(registered.performance.context, '');
    coachTeam = (await action(users.coachA, { action: 'addMember', teamId: coachTeam.id, userId: users.athleteC })).team;
    const pending = getMember(coachTeam, users.athleteC);
    assert.equal(pending.sync.status, 'pending');
    assert.equal(pending.performance, null);
    assert.equal(pending.sharedAt, null);
    noPrivatePayload(coachTeam);
  });

  await t.test('direct addition preserves capacity and repeated selection is idempotent', async () => {
    assert.equal(coachTeam.members.length, 4);
    const version = coachTeam.dataVersion;
    const repeat = await action(users.coachA, { action: 'addMember', teamId: coachTeam.id, userId: users.athleteA });
    assert.equal(repeat.team.members.length, 4);
    assert.equal(repeat.team.dataVersion, version);
    await failCode(action(users.coachA, { action: 'addMember', teamId: coachTeam.id, userId: users.ungrouped }), 'PT409');
    await failCode(action(users.athleteA, { action: 'addMember', teamId: coachTeam.id, userId: users.ungrouped }), 'PT403');
  });

  await t.test('detail refreshes authorized sports changes and stales existing strategies', async () => {
    coachTeam = (await action(users.coachA, { action: 'plan', teamId: coachTeam.id, title: 'Local tracked plan', dataVersion: coachTeam.dataVersion, strategy: { status: 'draft', stations: [] } })).team;
    trackedPlan = coachTeam.plans[0];
    const oldVersion = coachTeam.dataVersion;
    await updateSource(users.athleteA, payload => { payload.hyrox._history.find(r => r.id === 'individual-latest').splits.ski.tempo = 255; });
    coachTeam = (await action(users.athleteB, { action: 'detail', teamId: coachTeam.id })).team;
    assert.equal(getMember(coachTeam, users.athleteA).performance.stationSeconds.ski, 255);
    assert.equal(getMember(coachTeam, users.athleteA).sync.sourceVersion, 2);
    assert.ok(coachTeam.dataVersion > oldVersion);
    assert.equal(coachTeam.plans.find(p => p.id === trackedPlan.id).stale, true);
    await failCode(action(users.coachA, { action: 'plan', teamId: coachTeam.id, id: trackedPlan.id, version: trackedPlan.version, dataVersion: oldVersion, title: 'Stale update', strategy: { status: 'draft', stations: [] } }), 'PT409');
    noPrivatePayload(coachTeam);
  });

  await t.test('saving a strategy detects a newer profile source even before another detail refresh', async () => {
    const oldVersion = coachTeam.dataVersion;
    await updateSource(users.athleteA, payload => { payload.hyrox._history.find(r => r.id === 'individual-latest').splits.ski.tempo = 257; });
    const update = { action: 'plan', teamId: coachTeam.id, id: trackedPlan.id, version: trackedPlan.version, dataVersion: oldVersion, title: 'Review after profile change', strategy: { status: 'draft', stations: [] } };
    await failCode(action(users.coachA, update), 'PT409');
    coachTeam = (await action(users.coachA, { action: 'detail', teamId: coachTeam.id })).team;
    assert.equal(getMember(coachTeam, users.athleteA).performance.stationSeconds.ski, 257);
    assert.ok(coachTeam.dataVersion > oldVersion);
    assert.equal(coachTeam.plans.find(p => p.id === trackedPlan.id).version, trackedPlan.version);
    coachTeam = (await action(users.coachA, { ...update, dataVersion: coachTeam.dataVersion })).team;
    trackedPlan = coachTeam.plans.find(p => p.id === trackedPlan.id);
    assert.equal(trackedPlan.version, 2);
    assert.equal(trackedPlan.stale, false);
  });

  await t.test('health-only source changes do not leak data or change the sports data version', async () => {
    coachTeam = (await action(users.coachA, { action: 'detail', teamId: coachTeam.id })).team;
    const oldVersion = coachTeam.dataVersion;
    const snapshot = getMember(coachTeam, users.athleteA).performance;
    await updateSource(users.athleteA, payload => { payload.health.injury = 'PRIVATE_NEW_DIAGNOSIS'; payload.hyrox._history.find(r => r.id === 'individual-latest').raceContext = 'PRIVATE_NEW_RECOVERY_NOTE'; });
    coachTeam = (await action(users.coachA, { action: 'detail', teamId: coachTeam.id })).team;
    assert.equal(coachTeam.dataVersion, oldVersion);
    assert.deepEqual(getMember(coachTeam, users.athleteA).performance, snapshot);
    noPrivatePayload(coachTeam);
  });

  await t.test('a pending managed snapshot becomes available when sports data is later registered', async () => {
    await updateSource(users.athleteC, payload => { Object.assign(payload.hyrox, clockSplits(330, 270)); });
    coachTeam = (await action(users.coachA, { action: 'detail', teamId: coachTeam.id })).team;
    const member = getMember(coachTeam, users.athleteC);
    assert.equal(member.sync.mode, 'coach');
    assert.equal(member.sync.status, 'shared');
    assert.equal(member.sync.sourceKind, 'registered');
    assert.equal(member.performance.runPaceSec, 330);
  });

  await t.test('manual sharing disables automatic replacement by a coach-managed source', async () => {
    const manual = { schema: 1, basis: 'manual', runPaceSec: 400, stationSeconds: { ski: 444 }, source: { kind: 'manual', event: 'Chosen local reference' }, context: '' };
    coachTeam = (await action(users.athleteA, { action: 'share', teamId: coachTeam.id, consent: true, performance: manual })).team;
    assert.equal(getMember(coachTeam, users.athleteA).sync.mode, 'manual');
    await updateSource(users.athleteA, payload => { payload.hyrox._history.find(r => r.id === 'individual-latest').splits.ski.tempo = 222; });
    coachTeam = (await action(users.coachA, { action: 'detail', teamId: coachTeam.id })).team;
    assert.equal(getMember(coachTeam, users.athleteA).performance.stationSeconds.ski, 444);
    coachTeam = (await action(users.coachA, { action: 'addMember', teamId: coachTeam.id, userId: users.athleteA })).team;
    assert.equal(getMember(coachTeam, users.athleteA).performance.stationSeconds.ski, 444);
  });

  await t.test('own opt-out removes the summary and survives administrator removal and re-addition', async () => {
    coachTeam = (await action(users.athleteA, { action: 'unshare', teamId: coachTeam.id })).team;
    let member = getMember(coachTeam, users.athleteA);
    assert.equal(member.sync.mode, 'off');
    assert.equal(member.sync.status, 'paused');
    assert.equal(member.performance, null);
    await action(users.coachA, { action: 'removeMember', teamId: coachTeam.id, userId: users.athleteA });
    coachTeam = (await action(users.coachA, { action: 'addMember', teamId: coachTeam.id, userId: users.athleteA })).team;
    member = getMember(coachTeam, users.athleteA);
    assert.equal(member.sync.mode, 'off');
    assert.equal(member.sync.status, 'paused');
    assert.equal(member.performance, null);
    assert.equal(member.sharedAt, null);
  });

  await t.test('only the member can explicitly enable self-sync, and disabling it clears the snapshot', async () => {
    await failCode(action(users.athleteA, { action: 'syncProfile', teamId: coachTeam.id, enabled: true }), 'PT400');
    await failCode(action(users.coachA, { action: 'syncProfile', teamId: coachTeam.id, enabled: true, consent: true, userId: users.athleteA }), 'PT400');
    coachTeam = (await action(users.athleteA, { action: 'syncProfile', teamId: coachTeam.id, enabled: true, consent: true })).team;
    let member = getMember(coachTeam, users.athleteA);
    assert.equal(member.sync.mode, 'self');
    assert.equal(member.sync.status, 'shared');
    assert.equal(member.sync.managedBy, null);
    assert.equal(member.performance.stationSeconds.ski, 222);
    coachTeam = (await action(users.athleteA, { action: 'syncProfile', teamId: coachTeam.id, enabled: false })).team;
    member = getMember(coachTeam, users.athleteA);
    assert.equal(member.performance, null);
    assert.equal(member.sync.status, 'paused');
    coachTeam = (await action(users.athleteA, { action: 'syncProfile', teamId: coachTeam.id, enabled: true, consent: true })).team;
  });

  await t.test('peer roster includes every current same-coach account, independently of optional groups, without profile reads', async () => {
    peerTeam = await create(users.athleteA, 'Local peer roster');
    const roster = await action(users.athleteA, { action: 'roster', teamId: peerTeam.id });
    assert.equal(roster.scope, 'coach_roster_peers');
    assert.deepEqual(roster.candidates.map(c => c.userId).sort(), [users.coachA, users.athleteB, users.athleteC, users.ungrouped].sort());
    assert.ok(roster.candidates.every(c => c.canSyncProfile === false));
    for (const candidate of roster.candidates) assert.deepEqual(Object.keys(candidate).sort(), ['alreadyMember', 'canSyncProfile', 'displayName', 'userId']);
    noPrivatePayload(roster);
    await identity(users.athleteA);
    assert.deepEqual((await db.query('select payload from public.athlete_data where id=$1', [users.athleteB])).rows, []);
    assert.deepEqual((await db.query('select payload from public.athlete_data where id=$1', [users.ungrouped])).rows, []);
    peerTeam = (await action(users.athleteA, { action: 'addMember', teamId: peerTeam.id, userId: users.ungrouped })).team;
    assert.equal(getMember(peerTeam, users.ungrouped).sync.mode, 'pending');
    assert.equal(getMember(peerTeam, users.ungrouped).performance, null);
    await failCode(action(users.athleteA, { action: 'addMember', teamId: peerTeam.id, userId: users.foreign }), 'PT403');
    await failCode(action(users.athleteA, { action: 'addMember', teamId: peerTeam.id, userId: users.unrelated }), 'PT403');
    await failCode(action(users.athleteA, { action: 'addMember', teamId: peerTeam.id, userId: users.athleteA }), 'PT403');
  });

  await t.test('a peer adds existing linked accounts without a code but cannot reuse snapshots shared in another team', async () => {
    peerTeam = (await action(users.athleteA, { action: 'addMember', teamId: peerTeam.id, userId: users.athleteB })).team;
    let member = getMember(peerTeam, users.athleteB);
    assert.equal(member.performance, null);
    assert.equal(member.sync.mode, 'pending');
    assert.equal(member.sync.status, 'pending');
    assert.equal(member.sync.managedBy, null);
    await failCode(action(users.athleteA, { action: 'syncProfile', teamId: peerTeam.id, enabled: true, consent: true, userId: users.athleteB }), 'PT400');
    peerTeam = (await action(users.athleteB, { action: 'syncProfile', teamId: peerTeam.id, enabled: true, consent: true })).team;
    member = getMember(peerTeam, users.athleteB);
    assert.equal(member.sync.mode, 'self');
    assert.equal(member.performance.runPaceSec, 310);
    noPrivatePayload(peerTeam);
  });

  await t.test('an athlete cannot forge a coach relationship, identity or role to enumerate another roster', async () => {
    ungroupedTeam = await create(users.ungrouped, 'Local ungrouped athlete', 'doubles');
    let roster = await action(users.ungrouped, { action: 'roster', teamId: ungroupedTeam.id });
    assert.equal(roster.scope, 'coach_roster_peers');
    assert.deepEqual(roster.candidates.map(c => c.userId).sort(), [users.coachA, users.athleteA, users.athleteB, users.athleteC].sort());
    // The own-row RLS branch remains permissive for training updates, but the
    // new database trigger makes its coach binding authoritative for rosters.
    await identity(users.ungrouped);
    await failCode(db.query('update public.athlete_data set coach_id=$2,version=version+1 where id=$1', [users.ungrouped, users.coachB]), '42501');
    await failCode(db.query('update public.athlete_data set id=$2,version=version+1 where id=$1', [users.ungrouped, users.unrelated]), '42501');
    await failCode(db.query("insert into public.athlete_data(id,coach_id,name,payload,version) values($1,$2,'Local forged insert','{}',1)", [users.unrelated, users.coachB]), '42501');
    await failCode(db.query("insert into public.athlete_data(id,coach_id,name,payload,version) values($1,$2,'Local forged upsert','{}',1) on conflict(id) do update set coach_id=excluded.coach_id,version=athlete_data.version+1", [users.ungrouped, users.coachB]), '42501');
    assert.deepEqual((await db.query("update public.profiles set role='coach' where id=$1 returning id", [users.ungrouped])).rows, []);
    assert.equal((await db.query('select role from public.profiles where id=$1', [users.ungrouped])).rows[0].role, 'aluno');
    roster = await action(users.ungrouped, { action: 'roster', teamId: ungroupedTeam.id });
    assert.equal(roster.scope, 'coach_roster_peers');
    assert.ok(!roster.candidates.some(c => c.userId === users.foreign));
    await failCode(action(users.ungrouped, { action: 'addMember', teamId: ungroupedTeam.id, userId: users.foreign }), 'PT403');
    const stored = (await admin('select coach_id from public.athlete_data where id=$1', [users.ungrouped])).rows[0];
    assert.equal(stored.coach_id, users.coachA);
  });

  await t.test('the coach assignment guard preserves normal versioned training saves and the existing training restrictions', async () => {
    await identity(users.ungrouped);
    const before = (await db.query('select version from public.athlete_data where id=$1', [users.ungrouped])).rows[0].version;
    const saved = (await db.query("update public.athlete_data set payload=jsonb_set(payload,'{done}','{\"local\":true}'::jsonb,true),coach_id=coach_id,version=version+1 where id=$1 returning version,coach_id,payload->'done' as done", [users.ungrouped])).rows[0];
    assert.equal(saved.version, before + 1);
    assert.equal(saved.coach_id, users.coachA);
    assert.deepEqual(saved.done, { local: true });
    await assert.rejects(db.query("update public.athlete_data set payload=payload||'{\"done\":{}}'::jsonb where id=$1", [users.ungrouped]), /Invalid version/);
    await assert.rejects(db.query("update public.athlete_data set payload=payload||'{\"trainingPrescription\":\"forbidden\"}'::jsonb,version=version+1 where id=$1", [users.ungrouped]), /Aluno pode alterar somente seus resultados/);
    assert.equal((await db.query('select version from public.athlete_data where id=$1', [users.ungrouped])).rows[0].version, before + 1);
  });

  await t.test('an account without an assigned athlete row has no implicit roster or direct-add permission', async () => {
    const team = await create(users.unrelated, 'Local account without an athlete row', 'doubles');
    const roster = await action(users.unrelated, { action: 'roster', teamId: team.id });
    assert.equal(roster.scope, 'none');
    assert.deepEqual(roster.candidates, []);
    await failCode(action(users.unrelated, { action: 'addMember', teamId: team.id, userId: users.athleteA }), 'PT403');
  });

  await t.test('membership eligibility is rechecked at selection time instead of trusting an old roster response', async () => {
    const before = await action(users.athleteA, { action: 'roster', teamId: peerTeam.id });
    assert.ok(before.candidates.some(c => c.userId === users.athleteC));
    await admin('update public.athlete_data set coach_id=$2,version=version+1 where id=$1', [users.athleteC, users.coachB]);
    await failCode(action(users.athleteA, { action: 'addMember', teamId: peerTeam.id, userId: users.athleteC }), 'PT403');
    await admin('update public.athlete_data set coach_id=$2,version=version+1 where id=$1', [users.athleteC, users.coachA]);
  });

  await t.test('loss of the coach relationship withdraws managed data while independent self-sync remains valid', async () => {
    await admin('update public.athlete_data set coach_id=$2,version=version+1 where id=$1', [users.athleteB, users.coachB]);
    coachTeam = (await action(users.coachA, { action: 'detail', teamId: coachTeam.id })).team;
    const revoked = getMember(coachTeam, users.athleteB);
    assert.equal(revoked.performance, null);
    assert.equal(revoked.sharedAt, null);
    assert.equal(revoked.sync.status, 'unavailable');
    peerTeam = (await action(users.athleteA, { action: 'detail', teamId: peerTeam.id })).team;
    assert.equal(getMember(peerTeam, users.athleteB).sync.mode, 'self');
    assert.equal(getMember(peerTeam, users.athleteB).performance.runPaceSec, 310);
    const roster = await action(users.coachA, { action: 'roster', teamId: coachTeam.id });
    assert.ok(!roster.candidates.some(c => c.userId === users.athleteB));
  });

  await t.test('coach-managed sharing ends when its manager leaves the team', async () => {
    await action(users.coachA, { action: 'leave', teamId: coachTeam.id });
    coachTeam = (await action(users.athleteC, { action: 'detail', teamId: coachTeam.id })).team;
    assert.equal(getMember(coachTeam, users.athleteC).performance, null);
    assert.equal(getMember(coachTeam, users.athleteC).sync.status, 'unavailable');
    assert.equal(getMember(coachTeam, users.athleteA).sync.mode, 'self');
    assert.equal(getMember(coachTeam, users.athleteA).performance.stationSeconds.ski, 222);
  });

  await t.test('direct addition enforces the selected athlete membership cap as well as team capacity', async () => {
    const targetTeam = await create(users.coachA, 'Local selected athlete cap', 'doubles');
    let memberships = (await action(users.ungrouped, { action: 'list' })).teams.length;
    while (memberships < 12) { await create(users.ungrouped, `Local athlete limit ${memberships}`, 'doubles'); memberships++; }
    await failCode(action(users.coachA, { action: 'addMember', teamId: targetTeam.id, userId: users.ungrouped }), 'PT429');
    assert.equal((await action(users.coachA, { action: 'detail', teamId: targetTeam.id })).team.members.length, 1);
    assert.equal((await action(users.ungrouped, { action: 'list' })).teams.length, 12);
  });
});

test('upgrading existing v1 teams preserves shared data and strategy versions', { skip: !PGlite && 'Install temporary @electric-sql/pglite and set HYROX_PGLITE_ROOT; production is never used.' }, async t => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create schema extensions;
    create extension pgcrypto with schema extensions;
    create table auth.users(id uuid primary key, is_anonymous boolean not null default false);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claims', true)::jsonb->>'sub','')::uuid
    $$;
    create function auth.jwt() returns jsonb language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claims', true),'')::jsonb,'{}'::jsonb)
    $$;
    grant usage on schema auth to anon, authenticated;
    create table public.profiles(id uuid primary key references auth.users(id), name text not null, role text not null);
    create table public.athlete_data(
      id uuid primary key references public.profiles(id), coach_id uuid not null references public.profiles(id),
      name text not null, payload jsonb not null default '{}', version integer not null default 0, email text, phone text
    );
    create table public.coach_groups(
      id uuid primary key default gen_random_uuid(), coach_id uuid not null references public.profiles(id),
      name text not null, members uuid[] not null default '{}', payload jsonb not null default '{}',
      version integer not null default 0, updated_at timestamptz not null default now()
    );
  `);
  const owner = uuid(201), partner = uuid(202);
  for (const [id, name] of [[owner, 'Local upgrade owner'], [partner, 'Local upgrade partner']]) {
    await db.query('insert into auth.users(id) values($1)', [id]);
    await db.query("insert into public.profiles(id,name,role) values($1,$2,'aluno')", [id, name]);
  }
  const sql = await readFile(new URL('../supabase/schema/hyrox_teams.sql', import.meta.url), 'utf8');
  const marker = sql.indexOf('-- BEGIN HYROX ROSTER V2 UPGRADE');
  assert.ok(marker > 0, 'The versioned upgrade boundary must be explicit');
  await db.exec(sql.slice(0, marker));
  async function action(id, input) {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({ sub: id, role: 'authenticated', is_anonymous: false })]);
    await db.exec('set role authenticated');
    return (await db.query('select public.hyrox_team_action($1::jsonb) as result', [JSON.stringify(input)])).rows[0].result;
  }
  let team = (await action(owner, { action: 'create', name: 'Local existing v1 team', format: 'doubles', displayName: 'Local upgrade owner' })).team;
  const invite = await action(owner, { action: 'invite', teamId: team.id });
  team = (await action(partner, { action: 'join', code: invite.code, displayName: 'Local upgrade partner' })).team;
  team = (await action(owner, {
    action: 'share', teamId: team.id, consent: true,
    performance: {
      schema: 1, basis: 'individual', runPaceSec: 300,
      stationSeconds: Object.fromEntries(keys.map(key => [key, 240])),
      source: { kind: 'race', event: 'Local upgrade race', date: '2026-01-01', category: 'Individual Open', sourceId: 'local-upgrade-result' },
      officialTotalSec: 5400, penaltySec: 120, context: 'An explicit note already shared in v1'
    }
  })).team;
  team = (await action(owner, { action: 'plan', teamId: team.id, title: 'Existing v1 strategy', dataVersion: team.dataVersion, strategy: { status: 'draft', stations: [], notes: 'Existing v1 proposal' } })).team;
  const before = structuredClone(team);
  assert.equal(before.plans.length, 1);
  assert.equal(before.plans[0].stale, false);
  assert.ok(getMember(before, owner).sharedAt);
  assert.equal(getMember(before, partner).performance, null);

  await db.exec('reset role');
  await db.exec(sql.slice(marker));
  const storedVersion = (await db.query('select data_version,updated_at from hyrox_private.teams where id=$1', [team.id])).rows[0];
  assert.equal(storedVersion.data_version, before.dataVersion, 'Metadata backfill must not invalidate an existing strategy');
  assert.equal(new Date(storedVersion.updated_at).toISOString(), new Date(before.updatedAt).toISOString());
  const after = (await action(owner, { action: 'detail', teamId: team.id })).team;
  assert.equal(after.dataVersion, before.dataVersion);
  assert.equal(after.updatedAt, before.updatedAt);
  assert.equal(after.createdAt, before.createdAt);
  assert.equal(after.members.length, before.members.length);
  for (const previous of before.members) {
    const member = getMember(after, previous.userId);
    assert.equal(member.displayName, previous.displayName);
    assert.equal(member.joinedAt, previous.joinedAt);
    assert.equal(member.sharedAt, previous.sharedAt);
    assert.deepEqual(member.performance, previous.performance);
  }
  assert.equal(getMember(after, owner).sync.mode, 'manual');
  assert.equal(getMember(after, owner).sync.status, 'shared');
  assert.equal(getMember(after, partner).sync.mode, 'pending');
  assert.equal(getMember(after, partner).sync.status, 'pending');
  assert.deepEqual(after.plans, before.plans, 'Plan identity, content, versions and stale state must survive the upgrade');
});

test('incremental v3 expands an existing v2 peer roster while preserving data, privileges and training guards', { skip: !PGlite && 'Install temporary @electric-sql/pglite and set HYROX_PGLITE_ROOT; production is never used.' }, async t => {
  const db = new PGlite({ extensions: { pgcrypto } });
  t.after(() => db.close());
  await bootstrapApp(db);
  for (const name of ['coachA', 'coachB', 'athleteA', 'athleteB', 'ungrouped', 'foreign']) {
    const id = users[name];
    await db.query('insert into auth.users(id) values($1)', [id]);
    await db.query('insert into public.profiles(id,name,role) values($1,$2,$3)', [id, `Local v3 ${name}`, name.startsWith('coach') ? 'coach' : 'aluno']);
  }
  for (const name of ['coachA', 'coachB', 'athleteA', 'athleteB', 'ungrouped', 'foreign']) {
    const coach = name === 'coachB' || name === 'foreign' ? users.coachB : users.coachA;
    await db.query('insert into public.athlete_data(id,coach_id,name,payload,version) values($1,$2,$3,$4::jsonb,1)', [users[name], coach, `Local v3 ${name}`, JSON.stringify(profilePayload([race(`v3-${name}`, '2026-01-01')]))]);
  }
  await db.query('insert into public.coach_groups(id,coach_id,name,members) values($1,$2,$3,$4::uuid[])', [groupId, users.coachA, 'Local v2 group', [users.athleteA, users.athleteB, users.foreign]]);
  const sql = await readFile(new URL('../supabase/schema/hyrox_teams.sql', import.meta.url), 'utf8');
  const marker = sql.indexOf('-- BEGIN HYROX ROSTER V3 UPGRADE');
  assert.ok(marker > sql.indexOf('-- BEGIN HYROX ROSTER V2 UPGRADE'), 'The v3 migration boundary must follow the complete v2 upgrade');
  await db.exec(sql.slice(0, marker));
  async function identity(id) {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({ sub: id, role: 'authenticated', is_anonymous: false })]);
    await db.exec('set role authenticated');
  }
  async function action(id, input) {
    await identity(id);
    return (await db.query('select public.hyrox_team_action($1::jsonb) as result', [JSON.stringify(input)])).rows[0].result;
  }
  async function admin(sql, params = []) { await db.exec('reset role'); return db.query(sql, params); }
  const policies = async () => (await db.query("select tablename,policyname,cmd,roles::text,qual,with_check from pg_policies where schemaname='public' order by tablename,policyname")).rows;
  const privileges = async () => ({
    tables: (await db.query("select n.nspname,c.relname,c.relrowsecurity,r.rolname,has_table_privilege(r.oid,c.oid,'SELECT') as can_select,has_table_privilege(r.oid,c.oid,'INSERT') as can_insert,has_table_privilege(r.oid,c.oid,'UPDATE') as can_update,has_table_privilege(r.oid,c.oid,'DELETE') as can_delete from pg_class c join pg_namespace n on n.oid=c.relnamespace cross join pg_roles r where n.nspname in ('public','hyrox_private') and c.relkind='r' and r.rolname in ('anon','authenticated','service_role') order by n.nspname,c.relname,r.rolname")).rows,
    functions: (await db.query("select n.nspname,p.proname,pg_get_function_identity_arguments(p.oid) as arguments,p.prosecdef,p.proconfig,r.rolname,has_function_privilege(r.oid,p.oid,'EXECUTE') as can_execute from pg_proc p join pg_namespace n on n.oid=p.pronamespace cross join pg_roles r where n.nspname in ('public','hyrox_private') and p.proname<>'guard_coach_assignment' and r.rolname in ('anon','authenticated','service_role') order by n.nspname,p.proname,arguments,r.rolname")).rows
  });
  const trainingGuard = async () => (await db.query("select pg_get_triggerdef(t.oid) as trigger_definition,pg_get_functiondef(p.oid) as function_definition from pg_trigger t join pg_proc p on p.oid=t.tgfoid where t.tgrelid='public.athlete_data'::regclass and t.tgname='protect_training'")).rows;
  const storedData = async () => (await db.query(`select jsonb_build_object(
    'teams',(select jsonb_agg(to_jsonb(t) order by id) from hyrox_private.teams t),
    'members',(select jsonb_agg(to_jsonb(m) order by team_id,user_id) from hyrox_private.members m),
    'plans',(select jsonb_agg(to_jsonb(p) order by id) from hyrox_private.plans p),
    'invites',(select jsonb_agg(to_jsonb(i) order by id) from hyrox_private.invites i),
    'preferences',(select jsonb_agg(to_jsonb(p) order by team_id,user_id) from hyrox_private.profile_sync_preferences p),
    'athletes',(select jsonb_agg(to_jsonb(a) order by id) from public.athlete_data a)
  ) as state`)).rows[0].state;

  let team = (await action(users.athleteA, { action: 'create', name: 'Local existing v2 roster', format: 'relay', displayName: 'Local v3 athleteA' })).team;
  team = (await action(users.athleteA, { action: 'addMember', teamId: team.id, userId: users.athleteB })).team;
  team = (await action(users.athleteA, { action: 'syncProfile', teamId: team.id, enabled: true, consent: true })).team;
  team = (await action(users.athleteB, { action: 'unshare', teamId: team.id })).team;
  await action(users.athleteA, { action: 'invite', teamId: team.id });
  team = (await action(users.athleteA, { action: 'plan', teamId: team.id, title: 'Local existing v2 strategy', dataVersion: team.dataVersion, strategy: { status: 'draft', stations: [] } })).team;
  const before = structuredClone(team);
  const oldRoster = await action(users.athleteA, { action: 'roster', teamId: team.id });
  assert.equal(oldRoster.scope, 'coach_group');
  assert.deepEqual(oldRoster.candidates.map(c => c.userId), [users.athleteB]);
  await admin('select 1');
  const previousData = await storedData();
  const previousPrivileges = await privileges();
  const previousPolicies = await policies();
  const previousTrainingGuard = await trainingGuard();
  assert.equal(previousTrainingGuard.length, 1);

  await db.exec(sql.slice(marker));
  assert.deepEqual(await storedData(), previousData, 'A scope-only upgrade must not rewrite teams, snapshots, plans, invitations, opt-outs or profile bindings');
  assert.deepEqual(await privileges(), previousPrivileges, 'Existing routine and table privileges must not expand');
  assert.deepEqual(await policies(), previousPolicies, 'Existing app RLS policies remain unchanged');
  assert.deepEqual(await trainingGuard(), previousTrainingGuard, 'The existing training guard must remain exactly intact');
  const guard = (await db.query("select p.prosecdef,p.proconfig,has_function_privilege('anon',p.oid,'EXECUTE') as anon_access,has_function_privilege('authenticated',p.oid,'EXECUTE') as client_access from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='hyrox_private' and p.proname='guard_coach_assignment'")).rows[0];
  assert.equal(guard.prosecdef, false);
  assert.equal(guard.anon_access, false);
  assert.equal(guard.client_access, false);
  assert.ok(guard.proconfig.some(setting => /^search_path="?"?$/.test(setting)), 'The new trigger needs an empty, explicit search_path');
  assert.deepEqual((await db.query("select tgname from pg_trigger where tgrelid='public.athlete_data'::regclass and not tgisinternal order by tgname")).rows.map(r => r.tgname), ['hyrox_protect_coach_assignment', 'protect_training']);

  const after = (await action(users.athleteA, { action: 'detail', teamId: team.id })).team;
  assert.deepEqual(after, before, 'Reading the upgraded team must retain data versions, summaries, opt-outs and plan freshness');
  const roster = await action(users.athleteA, { action: 'roster', teamId: team.id });
  assert.equal(roster.scope, 'coach_roster_peers');
  assert.deepEqual(roster.candidates.map(c => c.userId).sort(), [users.coachA, users.athleteB, users.ungrouped].sort());
  assert.ok(roster.candidates.every(c => c.canSyncProfile === false));
  assert.equal(roster.candidates.find(c => c.userId === users.athleteB).alreadyMember, true);
  noPrivatePayload(roster);
  team = (await action(users.athleteA, { action: 'addMember', teamId: team.id, userId: users.ungrouped })).team;
  assert.equal(getMember(team, users.ungrouped).sync.mode, 'pending');
  assert.equal(getMember(team, users.ungrouped).performance, null);
  await failCode(action(users.athleteA, { action: 'addMember', teamId: team.id, userId: users.foreign }), 'PT403');

  await identity(users.ungrouped);
  await failCode(db.query('update public.athlete_data set coach_id=$2,version=version+1 where id=$1', [users.ungrouped, users.coachB]), '42501');
  // A JWT string claiming a server role cannot substitute for that database role.
  await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({ sub: users.ungrouped, role: 'service_role', user_metadata: { role: 'coach' } })]);
  await failCode(db.query('update public.athlete_data set coach_id=$2,version=version+1 where id=$1', [users.ungrouped, users.coachB]), '42501');
  assert.equal((await db.query('select current_user as db_role,auth.role() as jwt_role')).rows[0].db_role, 'authenticated');

  // The existing admin and BYPASSRLS service paths are retained, even if a
  // connection still carries an athlete sub from a previous local request.
  await admin('update public.athlete_data set coach_id=$2,version=version+1 where id=$1', [users.ungrouped, users.coachB]);
  assert.equal((await db.query('select coach_id from public.athlete_data where id=$1', [users.ungrouped])).rows[0].coach_id, users.coachB);
  await db.exec('set role service_role');
  const service = (await db.query('select current_user as db_role,rolsuper,rolbypassrls from pg_roles where rolname=current_user')).rows[0];
  assert.deepEqual(service, { db_role: 'service_role', rolsuper: false, rolbypassrls: true });
  await db.query('update public.athlete_data set coach_id=$2,version=version+1 where id=$1', [users.ungrouped, users.coachA]);
  await identity(users.ungrouped);
  const saved = (await db.query("update public.athlete_data set payload=jsonb_set(payload,'{done}','{\"upgrade\":true}'::jsonb,true),version=version+1 where id=$1 returning coach_id,payload->'done' as done", [users.ungrouped])).rows[0];
  assert.equal(saved.coach_id, users.coachA);
  assert.deepEqual(saved.done, { upgrade: true });
  await assert.rejects(db.query('update public.athlete_data set version=version where id=$1', [users.ungrouped]), /Invalid version/);
});

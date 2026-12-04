import test from 'node:test';
import assert from 'node:assert/strict';
import { createTeamsHandler } from '../supabase/functions/hyrox-teams/handler.mjs';
import { normalizePerformance, normalizeStrategy, normalizeTeamAction, TEAM_STATIONS } from '../supabase/functions/hyrox-teams/validation.mjs';

const ids = [1, 2, 3, 4, 5].map(n => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`);
const teamId = '20000000-0000-4000-8000-000000000001';
const token = 'test.user.jwt';
const env = name => ({ SUPABASE_URL: 'https://project.supabase.co', SUPABASE_ANON_KEY: 'public-test-key', SUPABASE_SERVICE_ROLE_KEY: 'NEVER-USE-THIS' })[name];
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const request = (body, { authorization = `Bearer ${token}`, origin, method = 'POST' } = {}) => new Request('https://project.supabase.co/functions/v1/hyrox-teams', {
  method, headers: { ...(authorization ? { Authorization: authorization } : {}), ...(origin ? { Origin: origin } : {}), 'Content-Type': 'application/json' },
  ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {})
});
const manual = extra => ({ schema: 1, basis: 'manual', source: { kind: 'manual' }, stationSeconds: { ski: 240 }, ...extra });
const strategy = (format = 'doubles', extra = {}) => ({
  schema: 1, status: 'ready', runPaceSec: 300, roxzoneSec: 180, transitionSec: 40,
  stations: TEAM_STATIONS.map((key, n) => ({ key, targetSec: 240, allocations: format === 'relay'
    ? [{ userId: ids[Math.floor(n / 2)], share: 100 }]
    : [{ userId: ids[0], share: 60 }, { userId: ids[1], share: 40 }] })), ...extra
});
function harness({ user = { id: ids[0], is_anonymous: false }, authStatus = 200, rpc = { userId: ids[0], teams: [] }, rpcStatus = 200 } = {}) {
  const calls = [];
  const handler = createTeamsHandler({ env, fetch: async (url, options) => {
    calls.push({ url, options });
    return url.endsWith('/auth/v1/user') ? json(user, authStatus) : json(rpc, rpcStatus);
  } });
  return { handler, calls };
}

test('missing bearer token is rejected before any network call', async () => {
  const { handler, calls } = harness();
  assert.equal((await handler(request({ action: 'list' }, { authorization: '' }))).status, 401);
  assert.equal(calls.length, 0);
});

test('untrusted origins are rejected and allowed preflights need no authentication', async () => {
  const { handler, calls } = harness();
  assert.equal((await handler(request({ action: 'list' }, { origin: 'https://attacker.example' }))).status, 403);
  const preflight = await handler(request(null, { method: 'OPTIONS', origin: 'https://ultrahybrid.com.br', authorization: '' }));
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://ultrahybrid.com.br');
  assert.equal(calls.length, 0);
});

test('Auth outages and anonymous accounts cannot reach the RPC', async () => {
  for (const config of [{ authStatus: 503 }, { authStatus: 429 }, { user: { id: ids[0], is_anonymous: true } }, { authStatus: 401 }]) {
    const { handler, calls } = harness(config);
    const response = await handler(request({ action: 'list' }));
    assert.equal(response.status, config.authStatus === 503 || config.authStatus === 429 ? 503 : 401);
    assert.equal(calls.length, 1);
  }
});

test('RPC uses the verified user JWT and public key, never a service-role credential', async () => {
  const { handler, calls } = harness();
  const response = await handler(request({ action: 'list' }, { origin: 'https://ultrahybrid.com.br' }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, 'https://project.supabase.co/rest/v1/rpc/hyrox_team_action');
  for (const { options } of calls) {
    assert.equal(options.headers.Authorization, `Bearer ${token}`);
    assert.equal(options.headers.apikey, 'public-test-key');
    assert.equal(options.redirect, 'error');
  }
  assert.deepEqual(JSON.parse(calls[1].options.body), { p_input: { action: 'list' } });
  assert.ok(!JSON.stringify(calls).includes('NEVER-USE-THIS'));
});

test('caller cannot inject an athlete ID into create/share or unknown private fields into snapshots', async () => {
  const attempts = [
    { action: 'create', name: 'Equipe', format: 'doubles', displayName: 'Eu', userId: ids[1] },
    { action: 'share', teamId, consent: true, performance: manual(), userId: ids[1] },
    { action: 'share', teamId, consent: true, performance: manual({ email: 'private@example.test' }) },
    { action: 'share', teamId, consent: true, performance: manual({ source: { kind: 'race', phone: 'private' } }) }
  ];
  for (const attempt of attempts) {
    const { handler, calls } = harness();
    assert.equal((await handler(request(attempt))).status, 400);
    assert.equal(calls.length, 1);
  }
});

test('sharing requires explicit consent and does not accept string true', () => {
  for (const consent of [undefined, false, 'true', 1]) {
    assert.throws(() => normalizeTeamAction({ action: 'share', teamId, performance: manual(), consent }), /Confirme/);
  }
});

test('snapshot keeps team basis and source while recomputing adjusted total', () => {
  const value = normalizePerformance(manual({ basis: 'team', officialTotalSec: 5400, penaltySec: 120, adjustedTotalSec: 1, context: 'Ultra na semana anterior', source: { kind: 'race', event: 'Evento 2025', date: '2025-11-01', category: 'Doubles', sourceId: 'sample' } }));
  assert.equal(value.basis, 'team');
  assert.equal(value.source.category, 'Doubles');
  assert.equal(value.adjustedTotalSec, 5280);
  assert.equal(value.officialTotalSec, 5400);
  assert.equal(value.context, 'Ultra na semana anterior');
  assert.equal(value.stationSeconds.row, null);
});

test('unknown penalty stays unknown; an impossible deduction is rejected', () => {
  assert.equal(normalizePerformance(manual({ officialTotalSec: 5400 })).adjustedTotalSec, null);
  assert.equal(normalizePerformance(manual({ officialTotalSec: 5400, penaltySec: 0 })).adjustedTotalSec, 5400);
  for (const penaltySec of [-1, 5400, 5401]) assert.throws(() => normalizePerformance(manual({ officialTotalSec: 5400, penaltySec })));
  assert.throws(() => normalizePerformance(manual({ source: { kind: 'race', date: '2025-02-30' } })), /Data/);
});

test('a ready doubles plan accepts fractional effort across current members', () => {
  const result = normalizeStrategy(strategy(), { format: 'doubles', memberIds: ids.slice(0, 2) });
  assert.equal(result.status, 'ready');
  assert.equal(result.stations[0].allocations[0].share, 60);
  assert.equal(result.roxzoneSec, 180);
  assert.equal(result.transitionSec, 40);
});

test('relay ready requires all four members and exactly two complete blocks per person', () => {
  assert.equal(normalizeStrategy(strategy('relay'), { format: 'relay', memberIds: ids.slice(0, 4) }).stations.length, 8);
  const uneven = strategy('relay');
  uneven.stations[0].allocations = [{ userId: ids[1], share: 100 }];
  assert.throws(() => normalizeStrategy(uneven, { format: 'relay', memberIds: ids.slice(0, 4) }), /exatamente dois/);
  assert.throws(() => normalizeStrategy(strategy('relay'), { format: 'relay', memberIds: ids.slice(0, 3) }), /participantes atuais|Complete a equipe/);
  assert.throws(() => normalizeStrategy(strategy(), { format: 'relay', memberIds: ids.slice(0, 4) }), /uma pessoa/);
});

test('drafts allow partial stations while ready plans require eight assigned stations', () => {
  const partial = { status: 'draft', stations: [{ key: 'ski', allocations: [{ userId: ids[0], share: 100 }] }] };
  assert.equal(normalizeStrategy(partial, { format: 'relay', memberIds: [ids[0]] }).status, 'draft');
  assert.throws(() => normalizeStrategy({ ...partial, status: 'ready' }, { format: 'relay', memberIds: ids.slice(0, 4) }), /oito/);
  const empty = strategy(); empty.stations[0].allocations = [];
  assert.throws(() => normalizeStrategy(empty, { format: 'doubles', memberIds: ids.slice(0, 2) }), /Distribua/);
});

test('allocations reject former members, duplicates, totals other than 100 and duplicate stations', () => {
  for (const rows of [
    [{ key: 'ski', allocations: [{ userId: ids[4], share: 100 }] }],
    [{ key: 'ski', allocations: [{ userId: ids[0], share: 50 }, { userId: ids[0], share: 50 }] }],
    [{ key: 'ski', allocations: [{ userId: ids[0], share: 90 }] }],
    [{ key: 'ski', allocations: [] }, { key: 'ski', allocations: [] }]
  ]) assert.throws(() => normalizeStrategy({ stations: rows }, { format: 'doubles', memberIds: ids.slice(0, 2) }));
});

test('plan writes require current data version and updates also require plan version', () => {
  const plan = { action: 'plan', teamId, title: 'Plano A', dataVersion: 3, strategy: { status: 'draft' } };
  assert.equal(normalizeTeamAction(plan).dataVersion, 3);
  assert.throws(() => normalizeTeamAction({ ...plan, dataVersion: undefined }), /Atualize/);
  assert.throws(() => normalizeTeamAction({ ...plan, id: ids[0] }), /Atualize/);
  assert.throws(() => normalizeTeamAction({ ...plan, version: 2 }), /inválida/);
  assert.equal(normalizeTeamAction({ ...plan, id: ids[0], version: 2 }).version, 2);
});

test('invite input is normalized but malformed codes and identifiers are rejected', () => {
  assert.equal(normalizeTeamAction({ action: 'join', code: 'ABCD-EF01 2345 6789 ABCD EF01 2345 6789', displayName: ' Atleta ' }).code, 'abcdef0123456789abcdef0123456789');
  assert.throws(() => normalizeTeamAction({ action: 'join', code: '123456', displayName: 'Atleta' }), /convite/);
  assert.throws(() => normalizeTeamAction({ action: 'detail', teamId: 'arbitrary-id' }), /Identificador/);
  assert.throws(() => normalizeTeamAction({ action: '__proto__' }), /desconhecida/);
});

test('oversized or malformed requests never call the mutation RPC', async () => {
  for (const body of ['{bad json', JSON.stringify({ action: 'list', padding: 'x'.repeat(65000) })]) {
    const { handler, calls } = harness();
    const result = await handler(request(body));
    assert.ok([400, 413].includes(result.status));
    assert.equal(calls.length, 1);
  }
});

test('controlled conflict messages are shown while database internals stay hidden', async () => {
  const conflict = harness({ rpc: { code: 'PT409', message: 'Os dados da equipe mudaram.' }, rpcStatus: 409 });
  const conflictReply = await conflict.handler(request({ action: 'list' }));
  assert.equal(conflictReply.status, 409);
  assert.deepEqual(await conflictReply.json(), { error: 'Os dados da equipe mudaram.' });
  const internal = harness({ rpc: { code: 'XX000', message: 'SQL secret payload', detail: 'private rows' }, rpcStatus: 500 });
  const internalReply = await internal.handler(request({ action: 'list' }));
  assert.equal(internalReply.status, 503);
  assert.ok(!(await internalReply.text()).includes('secret'));
});

test('RPC timeouts ask for refresh because a write may already have committed', async () => {
  const handler = createTeamsHandler({ env, fetch: async url => {
    if (url.endsWith('/auth/v1/user')) return json({ id: ids[0], is_anonymous: false });
    throw new Error('timeout');
  } });
  const result = await handler(request({ action: 'create', name: 'Equipe', format: 'doubles', displayName: 'Eu' }));
  assert.equal(result.status, 503);
  assert.match((await result.json()).error, /Atualize a equipe/);
});

test('roster and direct addition accept only team and target identity, never profile data', () => {
  assert.deepEqual(normalizeTeamAction({ action: 'roster', teamId }), { action: 'roster', teamId });
  assert.deepEqual(normalizeTeamAction({ action: 'addMember', teamId, userId: ids[1] }), { action: 'addMember', teamId, userId: ids[1] });
  for (const extra of [{ performance: manual() }, { displayName: 'Impersonated' }, { coachId: ids[0] }]) {
    assert.throws(() => normalizeTeamAction({ action: 'addMember', teamId, userId: ids[1], ...extra }), /campo não permitido/);
  }
});

test('profile sync is own-user only and needs explicit boolean consent to enable', () => {
  assert.deepEqual(normalizeTeamAction({ action: 'syncProfile', teamId, enabled: true, consent: true }), { action: 'syncProfile', teamId, enabled: true, consent: true });
  assert.deepEqual(normalizeTeamAction({ action: 'syncProfile', teamId, enabled: false }), { action: 'syncProfile', teamId, enabled: false });
  for (const value of [undefined, false, 'true', 1]) assert.throws(() => normalizeTeamAction({ action: 'syncProfile', teamId, enabled: true, consent: value }), /Confirme/);
  assert.throws(() => normalizeTeamAction({ action: 'syncProfile', teamId, enabled: 'true', consent: true }), /Informe/);
  assert.throws(() => normalizeTeamAction({ action: 'syncProfile', teamId, enabled: true, consent: true, userId: ids[1] }), /campo não permitido/);
});

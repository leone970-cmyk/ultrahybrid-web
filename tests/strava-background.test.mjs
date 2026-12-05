import test from 'node:test';
import assert from 'node:assert/strict';
import { createBackgroundSync } from '../supabase/functions/athlete-integrations/background-sync.mjs';

const time = Date.parse('2026-12-05T13:05:00Z');
const user = '11111111-1111-4111-8111-111111111111';
const otherUser = '22222222-2222-4222-8222-222222222222';
const generation = '33333333-3333-4333-8333-333333333333';
const lease = '44444444-4444-4444-8444-444444444444';
const callbackSecret = 'synthetic-callback-secret-never-real';
const verifyToken = 'synthetic-verify-token-never-real';
const baseUrl = 'https://project.example/functions/v1/athlete-integrations';
const callbackUrl = baseUrl + '/strava-webhook/' + callbackSecret;
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const event = (overrides = {}) => ({ subscription_id: 73, owner_id: 42, object_id: 500, object_type: 'activity', aspect_type: 'create', event_time: time / 1000 - 10, ...overrides });
const post = (body = event(), url = callbackUrl, headers = {}) => new Request(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const job = (overrides = {}) => ({ id: '55555555-5555-4555-8555-555555555555', user_id: user, generation, lease_token: lease, object_id: '500', object_type: 'activity', aspect_type: 'create', event_time: time / 1000 - 10, attempts: 1, state: 'leased', ...overrides });
const activity = (overrides = {}) => ({ id: 500, athlete: { id: 42 }, name: 'Synthetic run', sport_type: 'Run', start_date: '2026-12-05T12:00:00Z', distance: 5000, moving_time: 1500, elapsed_time: 1510, average_heartrate: 150, total_elevation_gain: 10, description: 'must not survive', start_latlng: [1, 2], map: { secret: 'must not survive' }, ...overrides });

function setup(options = {}) {
  const config = { id: 1, enabled: true, callback_secret: callbackSecret, verify_token: verifyToken, worker_secret: 'synthetic-worker-secret', subscription_id: 73, registration_state: 'active', next_registration_at: null, next_activity_at: null, ...options.config };
  const connection = { user_id: user, athlete_id: '42', generation, connected: true, authorized_at: '2026-12-01T00:00:00Z', last_success_at: null, last_error: null, ...options.connection };
  const calls = [], providerCalls = [], tokenCalls = [], queued = new Set();
  const db = async (path, method = 'GET', body, prefer) => {
    calls.push({ path, method, body, prefer });
    if (options.dbHook) {
      const result = await options.dbHook(path, method, body, prefer);
      if (result !== undefined) return result;
    }
    if (path.startsWith('integration_sync_config?')) {
      if (method === 'PATCH') { Object.assign(config, body); return [{ ...config }]; }
      return [{ ...config }];
    }
    if (path.startsWith('integration_sync_connections?')) return options.noConnection ? [] : [{ ...connection }];
    if (path === 'rpc/integration_sync_enqueue') {
      const duplicate = queued.has(body.p_event_key);
      queued.add(body.p_event_key);
      return [{ accepted: true, duplicate }];
    }
    if (path === 'rpc/integration_sync_claim') return options.jobs || [];
    if (path === 'rpc/integration_sync_finish' || path === 'rpc/integration_sync_retry') return true;
    if (path.startsWith('integration_strava_cache?')) return method === 'DELETE' ? [] : options.cache || [];
    throw new Error('Unexpected database operation');
  };
  const app = createBackgroundSync({
    db, now: () => time, baseUrl, clientId: '123', clientSecret: 'synthetic-client-secret',
    tokenFor: async (id, settings) => {
      tokenCalls.push({ id, settings });
      return options.tokenFor ? options.tokenFor(id, settings) : { access_token: 'synthetic-access-secret' };
    },
    fetch: async (url, init) => {
      providerCalls.push({ url: String(url), init });
      if (options.fetchHook) return options.fetchHook(String(url), init);
      return json(activity());
    },
  });
  return { app, calls, providerCalls, tokenCalls, config, connection, queued };
}

test('callback challenge requires both callback secret and the exact verification token', async () => {
  const state = setup();
  const url = callbackUrl + '?hub.mode=subscribe&hub.challenge=synthetic-challenge&hub.verify_token=' + verifyToken;
  const response = await state.app.webhook(new Request(url));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { 'hub.challenge': 'synthetic-challenge' });
  assert.equal((await state.app.webhook(new Request(url.replace(verifyToken, 'wrong')))).status, 403);
  assert.equal((await state.app.webhook(new Request(url.replace(callbackSecret, 'wrong')))).status, 403);
  assert.equal(state.providerCalls.length, 0);
  assert.ok(state.calls.every(call => call.method === 'GET'));
});

test('POST does not acknowledge before its owner-mapped durable enqueue commits', async () => {
  let commit;
  const gate = new Promise(resolve => { commit = resolve; });
  let enqueued;
  const entered = new Promise(resolve => { enqueued = resolve; });
  const state = setup({ dbHook: async path => {
    if (path === 'rpc/integration_sync_enqueue') { enqueued(); await gate; return [{ accepted: true }]; }
  } });
  let acknowledged = false;
  const response = state.app.webhook(post()).then(value => { acknowledged = true; return value; });
  await entered;
  assert.equal(acknowledged, false);
  assert.equal(state.providerCalls.length, 0);
  commit();
  assert.equal((await response).status, 200);
  const write = state.calls.find(call => call.path === 'rpc/integration_sync_enqueue').body;
  assert.equal(write.p_owner_id, '42');
  assert.equal(write.p_subscription_id, '73');
  assert.equal(write.p_object_id, '500');
  assert.equal(write.p_revoked, false);
  assert.ok(!Object.hasOwn(write, 'p_user_id'), 'owner resolution must remain inside the trusted RPC');
});

test('failed durable write returns 503 and provider payload/errors/secrets never enter the response', async () => {
  const state = setup({ dbHook: async path => {
    if (path === 'rpc/integration_sync_enqueue') throw new Error('synthetic-client-secret raw internal payload');
  } });
  const response = await state.app.webhook(post());
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'temporarily_unavailable' });
});

test('duplicate deliveries use one stable event key while changed updates remain distinct', async () => {
  const state = setup();
  const original = event({ aspect_type: 'update', updates: { title: 'One', type: 'Run' } });
  assert.equal((await state.app.webhook(post(original))).status, 200);
  assert.equal((await state.app.webhook(post({ ...original, updates: { type: 'Run', title: 'One' } }))).status, 200);
  assert.equal(state.queued.size, 1);
  assert.equal((await state.app.webhook(post({ ...original, updates: { title: 'Two', type: 'Run' } }))).status, 200);
  assert.equal(state.queued.size, 2);
  assert.ok(state.calls.filter(call => call.path === 'rpc/integration_sync_enqueue').every(call => !JSON.stringify(call.body).includes('title')));
});

test('wrong secret, subscription, oversized UTF-8, malformed and unsafe numeric IDs cannot enqueue', async () => {
  const state = setup();
  assert.equal((await state.app.webhook(post(event(), callbackUrl.replace(callbackSecret, 'wrong')))).status, 403);
  assert.equal((await state.app.webhook(post(event({ subscription_id: 74 })))).status, 403);
  assert.equal((await state.app.webhook(post('{'))).status, 400);
  assert.equal((await state.app.webhook(post(event({ object_id: Number.MAX_SAFE_INTEGER + 1 })))).status, 400);
  assert.equal((await state.app.webhook(post(event({ updates: { title: 'á'.repeat(4200) } })))).status, 413);
  assert.equal((await state.app.webhook(post(event(), callbackUrl, { 'content-type': 'text/plain' }))).status, 415);
  assert.equal(state.calls.filter(call => call.path === 'rpc/integration_sync_enqueue').length, 0);
});

test('delete and revocation preserve identity and chronology for immediate transactional removal', async () => {
  const state = setup();
  assert.equal((await state.app.webhook(post(event({ aspect_type: 'delete' })))).status, 200);
  assert.equal((await state.app.webhook(post(event({ object_type: 'athlete', object_id: 42, aspect_type: 'update', updates: { authorized: 'false' } })))).status, 200);
  const writes = state.calls.filter(call => call.path === 'rpc/integration_sync_enqueue');
  assert.equal(writes[0].body.p_aspect_type, 'delete');
  assert.equal(writes[0].body.p_event_time, time / 1000 - 10);
  assert.equal(writes[1].body.p_revoked, true);
  assert.equal(writes[1].body.p_owner_id, writes[1].body.p_object_id);
  assert.equal(state.providerCalls.length, 0);
});

test('worker writes only the display projection and carries generation plus lease to the RPC', async () => {
  const state = setup({ jobs: [job()] });
  const result = await state.app.tick();
  assert.equal(result.processed, 1);
  const write = state.calls.find(call => call.path === 'rpc/integration_sync_finish').body;
  assert.equal(write.p_generation, generation);
  assert.equal(write.p_lease_token, lease);
  assert.equal(write.p_activity.source, 'strava_api');
  assert.equal(write.p_activity.displayOnly, true);
  assert.equal(write.p_activity.distance, 5000);
  assert.ok(!JSON.stringify(write).includes('must not survive'));
  assert.ok(!JSON.stringify(result).includes('Synthetic run'));
  assert.ok(!JSON.stringify(result).includes('synthetic-access-secret'));
  assert.equal(state.providerCalls[0].init.redirect, 'error');
  assert.equal(state.providerCalls[0].init.headers.Authorization, 'Bearer synthetic-access-secret');
  assert.ok(state.calls.some(call => call.path.startsWith('integration_strava_cache?expires_at=lte.') && call.method === 'DELETE'));
});

test('stale generation or revoked connection never fetches or writes an activity', async () => {
  for (const connection of [{ generation: lease }, { connected: false }]) {
    const state = setup({ jobs: [job()], connection });
    const result = await state.app.tick();
    assert.equal(result.discarded, 1);
    assert.equal(state.providerCalls.length, 0);
    assert.equal(state.tokenCalls.length, 0);
    const write = state.calls.find(call => call.path === 'rpc/integration_sync_finish').body;
    assert.equal(write.p_activity, null);
    assert.equal(write.p_lease_token, lease);
  }
});

test('mismatched provider owner is never placed in cache', async () => {
  const state = setup({ jobs: [job()], fetchHook: () => json(activity({ athlete: { id: 99 } })) });
  const result = await state.app.tick();
  assert.equal(result.retried, 1);
  assert.equal(state.calls.filter(call => call.path === 'rpc/integration_sync_finish').length, 0);
  const write = state.calls.find(call => call.path === 'rpc/integration_sync_retry').body;
  assert.equal(write.p_error_code, 'owner_mismatch');
  assert.equal(write.p_lease_token, lease);
});

test('429 pauses the application and postpones the rest of a claimed batch without new fetches', async () => {
  const state = setup({ jobs: [job(), job({ id: '66666666-6666-4666-8666-666666666666', object_id: '501' })], fetchHook: () => json({}, 429, {
    'X-ReadRateLimit-Limit': '100,1000', 'X-ReadRateLimit-Usage': '100,1000',
  }) });
  const result = await state.app.tick();
  assert.equal(result.retried, 2);
  assert.equal(state.providerCalls.length, 1);
  assert.equal(state.config.next_activity_at, '2026-12-06T00:00:01.000Z');
  const repeated = await state.app.tick();
  assert.equal(repeated.paused, true);
  assert.equal(state.providerCalls.length, 1);
  assert.equal(state.calls.filter(call => call.path === 'rpc/integration_sync_claim').length, 1);
});

test('401 forces exactly one coordinated refresh before requesting the activity again', async () => {
  let count = 0;
  const state = setup({ jobs: [job()], fetchHook: () => ++count === 1 ? json({}, 401) : json(activity()) });
  assert.equal((await state.app.tick()).processed, 1);
  assert.equal(state.tokenCalls.length, 2);
  assert.equal(state.tokenCalls[1].settings.forceRefresh, true);
  assert.equal(state.providerCalls.length, 2);
});

test('delete jobs and unavailable upstream activities remove cache without fabricating an activity', async () => {
  const deleted = setup({ jobs: [job({ aspect_type: 'delete' })] });
  await deleted.app.tick();
  assert.equal(deleted.providerCalls.length, 0);
  assert.equal(deleted.calls.find(call => call.path === 'rpc/integration_sync_finish').body.p_removed, true);
  const missing = setup({ jobs: [job()], fetchHook: () => json({}, 404) });
  await missing.app.tick();
  assert.equal(missing.calls.find(call => call.path === 'rpc/integration_sync_finish').body.p_removed, true);
});

test('a finish rejected after a lease or generation race is discarded, never counted as persisted', async () => {
  for (const kind of ['activity', 'delete', 'missing']) {
    const state = setup({
      jobs: [job(kind === 'delete' ? { aspect_type: 'delete' } : {})],
      fetchHook: () => kind === 'missing' ? json({}, 404) : json(activity()),
      dbHook: async path => path === 'rpc/integration_sync_finish' ? false : undefined,
    });
    const result = await state.app.tick();
    assert.equal(result.processed, 0, kind + ' must not claim an uncommitted change');
    assert.equal(result.discarded, 1);
    assert.equal(result.retried, 0);
    assert.equal(state.calls.filter(call => call.path === 'rpc/integration_sync_finish').length, 1);
  }
});

test('cache enforces own user, active connection, expiry and projection even if DB returns extra rows', async () => {
  const cached = { user_id: user, activity_id: '500', hidden: false, expires_at: '2026-12-12T12:00:00Z', activity: { id: '500', name: 'Cached run', sport: 'Run', date: '2026-12-05T12:00:00Z', distance: 5000, duration: 1500, secret: 'must not survive' } };
  const state = setup({ cache: [cached, { ...cached, user_id: otherUser }, { ...cached, hidden: true }, { ...cached, expires_at: '2026-12-05T12:00:00Z' }] });
  const result = await state.app.cache(user);
  assert.equal(result.activities.length, 1);
  assert.equal(result.displayOnly, true);
  assert.equal(result.activities[0].displayOnly, true);
  assert.equal(result.activities[0].expiresAt, new Date(cached.expires_at).toISOString());
  assert.ok(!JSON.stringify(result).includes('must not survive'));
  assert.equal((await setup({ cache: [cached], connection: { connected: false } }).app.cache(user)).activities.length, 0);
  assert.ok(state.calls.find(call => call.path.startsWith('integration_strava_cache?user_id=eq.')).path.includes(user));
});

test('status never exposes credentials or another user connection', async () => {
  const state = setup({ connection: { last_error: 'raw-secret-value$' } });
  const result = await state.app.status(user);
  assert.equal(result.automatic, true);
  assert.equal(result.lastError, null);
  assert.ok(!JSON.stringify(result).includes('synthetic'));
  assert.equal((await state.app.status(otherUser)).connected, false);
  assert.equal((await setup({ config: { enabled: false } }).app.status(user)).automatic, false);
});

test('registration reuses the exact existing callback and never deletes another subscription', async () => {
  const reused = setup({ config: { subscription_id: null, registration_state: 'pending' }, fetchHook: () => json([{ id: 81, callback_url: callbackUrl }]) });
  assert.equal((await reused.app.tick()).subscription, 'active');
  assert.equal(reused.config.subscription_id, '81');
  assert.equal(reused.providerCalls.length, 1);
  const foreign = setup({ config: { subscription_id: null, registration_state: 'pending' }, fetchHook: () => json([{ id: 82, callback_url: 'https://other.example/callback' }]) });
  assert.equal((await foreign.app.tick()).subscription, 'conflict');
  assert.equal(foreign.providerCalls.length, 1);
  assert.ok(foreign.providerCalls.every(call => call.init.method === 'GET'));
});

test('registration creates only an absent subscription with the documented form fields', async () => {
  const state = setup({ config: { subscription_id: null, registration_state: 'pending' }, fetchHook: (url, init) => init.method === 'GET' ? json([]) : json({ id: 91 }) });
  const result = await state.app.tick();
  assert.equal(result.subscription, 'active');
  assert.equal(state.providerCalls.length, 2);
  const creation = state.providerCalls[1].init;
  assert.equal(creation.method, 'POST');
  assert.equal(creation.body.get('callback_url'), callbackUrl);
  assert.equal(creation.body.get('verify_token'), verifyToken);
  assert.equal(creation.body.get('client_id'), '123');
  assert.equal(state.config.subscription_id, '91');
  assert.ok(!JSON.stringify(result).includes('synthetic'));
});

test('registration distinguishes a listing HTTP error without retaining provider messages or secrets', async () => {
  const state = setup({ config: { subscription_id: null, registration_state: 'pending' }, fetchHook: () => json({
    message: 'synthetic-client-secret must never appear',
    errors: [{ resource: 'Application', field: 'client_id', code: 'invalid' }, { resource: 'synthetic-secret', field: 'https://secret.example', code: 'synthetic-secret' }],
  }, 401) });
  const result = await state.app.tick();
  assert.equal(result.subscription, 'retry');
  assert.deepEqual(result.registrationStatus, { stage: 'list', httpStatus: 401 });
  assert.deepEqual(result.registrationError, { code: 'http_error', details: [
    { resource: 'Application', field: 'client_id', code: 'invalid' }, { resource: 'unknown', field: 'unknown', code: 'unknown' },
  ] });
  assert.equal(state.providerCalls.length, 1);
  assert.ok(!JSON.stringify(result).includes('synthetic'));
  assert.ok(!JSON.stringify(result).includes('https://'));
});

test('registration diagnoses create-time challenge failure with only whitelisted values', async () => {
  const state = setup({ config: { subscription_id: null, registration_state: 'pending' }, fetchHook: (url, init) => init.method === 'GET' ? json([]) : json({
    message: callbackSecret,
    errors: [{ resource: 'PushSubscription', field: 'callback_url', code: 'GET to callback URL does not return 200: ' + callbackSecret }],
  }, 400) });
  const result = await state.app.tick();
  assert.equal(result.subscription, 'retry');
  assert.deepEqual(result.registrationStatus, { stage: 'create', httpStatus: 400 });
  assert.deepEqual(result.registrationError, { code: 'http_error', details: [{ resource: 'PushSubscription', field: 'callback_url', code: 'callback_not_200' }] });
  assert.equal(state.providerCalls.length, 2);
  assert.ok(!JSON.stringify(result).includes('synthetic'));
});

test('a delayed registration retry preserves its prior sanitized diagnostic', async () => {
  const prior = { registrationStatus: { stage: 'create', httpStatus: 400 }, registrationError: { code: 'http_error', details: [{ resource: 'PushSubscription', field: 'callback_url', code: 'callback_not_200' }] } };
  const state = setup({ config: { subscription_id: null, registration_state: 'retry', next_registration_at: new Date(time + 60000).toISOString(), last_tick_summary: { ...prior, secret: callbackSecret } } });
  const result = await state.app.tick();
  assert.deepEqual(result.registrationStatus, prior.registrationStatus);
  assert.deepEqual(result.registrationError, prior.registrationError);
  assert.equal(state.providerCalls.length, 0);
  assert.ok(!JSON.stringify(result).includes(callbackSecret));
});

test('the registered callback accepts a literal appended query on both gateway paths', async () => {
  const state = setup({ config: { subscription_id: null, registration_state: 'pending' }, fetchHook: (url, init) => init.method === 'GET' ? json([]) : json({ id: 91 }) });
  await state.app.tick();
  const registered = state.providerCalls[1].init.body.get('callback_url');
  assert.equal(new URL(registered).search, '');
  const challenge = '?hub.mode=subscribe&hub.verify_token=' + verifyToken + '&hub.challenge=literal-query';
  for (const url of [registered, registered.replace('/functions/v1/', '/')]) {
    const response = await state.app.webhook(new Request(url + challenge));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { 'hub.challenge': 'literal-query' });
    assert.equal((await state.app.webhook(post(event({ subscription_id: 91 }), url))).status, 200);
  }
  for (const suffix of ['/extra', '%2Fextra', '/']) assert.equal((await state.app.webhook(new Request(registered + suffix + challenge))).status, 403);
  assert.equal((await state.app.webhook(new Request(registered.replace('athlete-integrations', 'another-function') + challenge))).status, 403);
});

test('a registration already leased by another tick causes no duplicate remote creation', async () => {
  const state = setup({ config: { subscription_id: null, registration_state: 'pending' }, dbHook: async (path, method) => {
    if (path.startsWith('integration_sync_config?') && method === 'PATCH' && path.includes('&registration_state=')) return [];
  } });
  assert.equal((await state.app.tick()).subscription, 'registering');
  assert.equal(state.providerCalls.length, 0);
});

test('a near-expired job lease is returned to the queue before any remote request', async () => {
  const state = setup({ jobs: [job({ lease_until: new Date(time + 10000).toISOString() })] });
  const result = await state.app.tick();
  assert.equal(result.retried, 1);
  assert.equal(state.providerCalls.length, 0);
  assert.equal(state.calls.find(call => call.path === 'rpc/integration_sync_retry').body.p_error_code, 'worker_yielded');
});

test('a stalled durable write returns a retryable response within the webhook deadline', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const state = setup({ dbHook: async path => {
    if (path === 'rpc/integration_sync_enqueue') { await gate; return [{ accepted: true }]; }
  } });
  const started = Date.now();
  const response = await state.app.webhook(post());
  const elapsed = Date.now() - started;
  release();
  assert.equal(response.status, 503);
  assert.ok(elapsed < 1950, 'a slow DB must not hold webhook acknowledgement beyond two seconds');
  assert.deepEqual(await response.json(), { error: 'temporarily_unavailable' });
});

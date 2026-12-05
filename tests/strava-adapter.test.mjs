import test from 'node:test';
import assert from 'node:assert/strict';

const user = '11111111-1111-4111-8111-111111111111';
const otherUser = '22222222-2222-4222-8222-222222222222';
const generation = '33333333-3333-4333-8333-333333333333';
const lease = '44444444-4444-4444-8444-444444444444';
const base = 'https://project.example';
const endpoint = base + '/functions/v1/athlete-integrations';
const workerSecret = 'synthetic-worker-secret-never-real';
const callbackSecret = 'synthetic-callback-secret-never-real';
const verifyToken = 'synthetic-verify-token-never-real';
const encryptionKey = new Uint8Array(32).fill(19);
const b64 = bytes => Buffer.from(bytes).toString('base64');
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
let instance = 0;

async function seal(token) {
  const key = await crypto.subtle.importKey('raw', encryptionKey, 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(token)));
  return b64(iv) + '.' + b64(new Uint8Array(encrypted));
}

async function setup(options = {}) {
  const token = { access_token: 'synthetic-old-access', refresh_token: 'synthetic-old-refresh', expires_at: Math.floor(Date.now() / 1000) + (options.expired ? -100 : 21600) };
  const state = {
    credentials: options.noToken ? null : await seal(token),
    updatedAt: '2026-12-01T00:00:00.000Z',
    connection: options.noConnection ? null : { user_id: user, athlete_id: '42', generation, connected: true, last_success_at: null, last_error: null },
    config: { id: 1, enabled: true, callback_secret: callbackSecret, verify_token: verifyToken, worker_secret: workerSecret, subscription_id: 73, registration_state: 'active', next_registration_at: null, next_activity_at: null, ...options.config },
    dbCalls: [], providerCalls: [], authCalls: [], lockBusy: false, cache: options.cache || [],
  };
  const settings = { SUPABASE_URL: base, APP_URL: 'https://ultrahybrid.com.br', SUPABASE_SECRET_KEYS: JSON.stringify({ default: 'sb_secret_synthetic' }), SUPABASE_PUBLISHABLE_KEYS: JSON.stringify({ default: 'sb_publishable_synthetic' }), STRAVA_CLIENT_ID: '123', STRAVA_CLIENT_SECRET: 'synthetic-client-secret', TOKEN_ENCRYPTION_KEY: b64(encryptionKey) };
  let handler;
  globalThis.Deno = { env: { get: key => settings[key] }, serve: callback => { handler = callback; } };
  globalThis.fetch = async (url, init = {}) => {
    const parsed = new URL(url), method = init.method || 'GET';
    if (parsed.href === base + '/auth/v1/user') { state.authCalls.push(init); return json({ id: user }, options.authStatus || 200); }
    if (parsed.pathname.startsWith('/rest/v1/')) {
      const path = parsed.pathname.slice('/rest/v1/'.length);
      const body = init.body ? JSON.parse(init.body) : undefined;
      state.dbCalls.push({ path, method, body, query: parsed.searchParams });
      if (path === 'athlete_data') return json([{ id: user }]);
      if (path === 'integration_oauth_states') return json([{ user_id: user }]);
      if (path === 'integration_sync_config') {
        if (method === 'PATCH') Object.assign(state.config, body);
        return json([{ ...state.config }]);
      }
      if (path === 'integration_sync_connections') return json(state.connection ? [{ ...state.connection }] : []);
      if (path === 'integration_strava_tokens') {
        if (method === 'POST') { state.credentials = body.credentials; state.updatedAt = body.updated_at; return json([{ user_id: user }]); }
        const expected = parsed.searchParams.get('credentials')?.slice(3);
        if (method === 'PATCH') {
          if (!state.credentials || expected !== state.credentials) return json([]);
          state.credentials = body.credentials; state.updatedAt = body.updated_at;
          return json([{ user_id: user }]);
        }
        if (method === 'DELETE') {
          if (!expected || state.credentials === expected) { state.credentials = null; state.connection = null; state.cache = []; }
          return json([]);
        }
        return json(state.credentials ? [{ user_id: user, credentials: state.credentials, updated_at: state.updatedAt }] : []);
      }
      if (path === 'rpc/integration_sync_lock_token') return json(state.lockBusy ? null : lease);
      if (path === 'rpc/integration_sync_unlock_token') return json(null);
      if (path === 'rpc/integration_sync_connect') {
        if (state.credentials && (!state.connection || body.p_reconnect)) state.connection = { user_id: body.p_user_id, athlete_id: body.p_athlete_id, generation, connected: true, authorized_at: body.p_authorized_at };
        return json({ connected: Boolean(state.connection?.connected) });
      }
      if (path === 'rpc/integration_sync_claim') {
        if (options.claimError) throw new Error(options.claimError);
        return json([]);
      }
      if (path === 'integration_strava_cache') return json(method === 'DELETE' ? [] : state.cache);
      if (path === 'rpc/integration_sync_enqueue') return json({ queued: true });
      throw new Error('Unexpected database path ' + path);
    }
    state.providerCalls.push({ url: parsed.href, method, init });
    if (parsed.pathname === '/api/v3/push_subscriptions' && options.registrationResponse) return options.registrationResponse(method, init);
    if (parsed.href === 'https://www.strava.com/oauth/token') {
      const fields = new URLSearchParams(init.body);
      if (fields.get('grant_type') === 'refresh_token' && options.onRefresh) await options.onRefresh(state);
      return json({ access_token: 'synthetic-refreshed-access', refresh_token: 'synthetic-refreshed-refresh', expires_at: Math.floor(Date.now() / 1000) + 21600, athlete: { id: 42 } });
    }
    if (parsed.href === 'https://www.strava.com/oauth/revoke') return new Response(null, { status: 200 });
    if (parsed.pathname === '/api/v3/athlete') return json({ id: 42, firstname: 'Private synthetic name', email: 'private@example.test' });
    if (parsed.pathname === '/api/v3/athlete/activities') return json([{ id: 500, name: 'Legacy activity', sport_type: 'Run', start_date: '2026-12-05T12:00:00Z', distance: 5000, moving_time: 1500, average_heartrate: 150 }]);
    if (parsed.pathname === '/api/v3/activities/500/streams') return json({ time: { data: [0, 1] }, distance: { data: [0, 2] }, heartrate: { data: [140, 141] } });
    throw new Error('Unexpected provider URL');
  };
  await import('../supabase/functions/athlete-integrations/index.ts?adapter-test=' + (++instance));
  assert.equal(typeof handler, 'function');
  return { state, handler };
}

const request = (action, extra = {}, authenticated = true) => new Request(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', ...(authenticated ? { Authorization: 'Bearer synthetic-session' } : {}) }, body: JSON.stringify({ action, ...extra }) });
const workerRequest = (secret = workerSecret) => new Request(endpoint + '?sync_worker=1', { method: 'POST', headers: { 'x-sync-secret': secret } });

test('webhook challenge is reachable without a user JWT and still requires its independent secrets', async () => {
  const app = await setup();
  const url = endpoint + '?strava_webhook=1&hook_key=' + callbackSecret + '&hub.mode=subscribe&hub.verify_token=' + verifyToken + '&hub.challenge=synthetic';
  const response = await app.handler(new Request(url));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { 'hub.challenge': 'synthetic' });
  assert.equal((await app.handler(new Request(url.replace(callbackSecret, 'wrong')))).status, 403);
  assert.equal(app.state.authCalls.length, 0);
  assert.equal(app.state.providerCalls.length, 0);
});

test('worker requires its secret and enabled flag, independently of user authentication', async () => {
  const app = await setup();
  assert.equal((await app.handler(workerRequest('wrong'))).status, 401);
  app.state.config.enabled = false;
  assert.equal((await app.handler(workerRequest())).status, 409);
  app.state.config.enabled = true;
  const response = await app.handler(workerRequest());
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
  assert.equal(app.state.authCalls.length, 0);
  assert.equal((await app.handler(new Request(endpoint + '?sync_worker=1'))).status, 405);
});

test('only an authorized enabled worker records a sanitized timestamp and operational summary', async () => {
  const app = await setup();
  await app.handler(workerRequest('wrong'));
  app.state.config.enabled = false;
  await app.handler(workerRequest());
  assert.ok(!app.state.dbCalls.some(call => call.path === 'integration_sync_config' && call.body?.last_tick_at));
  app.state.config.enabled = true;
  const started = Date.now();
  assert.equal((await app.handler(workerRequest())).status, 200);
  assert.ok(Date.parse(app.state.config.last_tick_at) >= started);
  assert.deepEqual(app.state.config.last_tick_summary, {
    ok: true, subscription: 'active', claimed: 0, processed: 0, retried: 0, discarded: 0,
    paused: false, displayOnly: true, bootstrap: { connected: 0, deferred: 0 },
    registrationStatus: { stage: 'active', httpStatus: null }, registrationError: null,
  });
  const serialized = JSON.stringify(app.state.config.last_tick_summary);
  for (const forbidden of [user, 'synthetic', 'access_token', 'credentials', 'activities']) assert.ok(!serialized.includes(forbidden));
});

test('an authorized worker failure records only its generic failure code, never the underlying error', async () => {
  const app = await setup({ claimError: 'private provider payload synthetic-client-secret' });
  const response = await app.handler(workerRequest());
  assert.equal(response.status, 503);
  const failure = { ok: false, error: 'sync_temporarily_unavailable' };
  assert.deepEqual(await response.json(), failure);
  assert.deepEqual(app.state.config.last_tick_summary, failure);
  assert.ok(Number.isFinite(Date.parse(app.state.config.last_tick_at)));
  assert.ok(!JSON.stringify(app.state.config.last_tick_summary).includes('synthetic'));
});

test('worker persistence retains only sanitized registration diagnostics', async () => {
  const app = await setup({ config: { subscription_id: null, registration_state: 'pending' }, registrationResponse: method => method === 'GET' ? json([]) : json({
    message: 'synthetic-client-secret', errors: [{ resource: 'PushSubscription', field: 'callback_url', code: 'GET to callback URL does not return 200 ' + callbackSecret }],
  }, 400) });
  const response = await app.handler(workerRequest());
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result.registrationStatus, { stage: 'create', httpStatus: 400 });
  assert.deepEqual(app.state.config.last_tick_summary.registrationStatus, result.registrationStatus);
  assert.deepEqual(app.state.config.last_tick_summary.registrationError, { code: 'http_error', details: [{ resource: 'PushSubscription', field: 'callback_url', code: 'callback_not_200' }] });
  assert.ok(!JSON.stringify(app.state.config.last_tick_summary).includes('synthetic'));
});

test('path callbacks route before JWT on external and internal gateway paths and reject extra segments', async () => {
  const app = await setup();
  const challenge = '?hub.mode=subscribe&hub.verify_token=' + verifyToken + '&hub.challenge=path-query';
  for (const prefix of ['/functions/v1/athlete-integrations', '/athlete-integrations']) {
    const path = base + prefix + '/strava-webhook/' + callbackSecret;
    assert.equal((await app.handler(new Request(path + challenge))).status, 200);
    for (const suffix of ['/extra', '%2Fextra', '/']) assert.equal((await app.handler(new Request(path + suffix + challenge))).status, 403);
  }
  assert.equal(app.state.authCalls.length, 0);
});

test('owner cache/status require a valid session and ignore a requested foreign user', async () => {
  const expires = new Date(Date.now() + 3600000).toISOString();
  const app = await setup({ cache: [{ user_id: user, activity_id: '500', activity: { name: 'Synthetic cache', sport: 'Run', date: '2026-12-05T12:00:00Z' }, hidden: false, expires_at: expires }] });
  assert.equal((await app.handler(request('background-cache', {}, false))).status, 401);
  const response = await app.handler(request('background-cache', { user_id: otherUser }));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.activities.length, 1);
  assert.equal(data.displayOnly, true);
  assert.equal(data.source, 'strava_api');
  assert.equal(app.state.dbCalls.find(call => call.path === 'integration_strava_cache').query.get('user_id'), 'eq.' + user);
  const status = await (await app.handler(request('status'))).json();
  assert.equal(status.connected, true);
  assert.equal(status.automatic, true);
  assert.ok(!JSON.stringify(status).includes('secret'));
});

test('temporary authentication outage is not reported as an expired user session', async () => {
  const app = await setup({ authStatus: 503 });
  assert.equal((await app.handler(request('status'))).status, 503);
  assert.equal(app.state.dbCalls.length, 0);
});

test('refresh acquires a server-generated lease and CAS never overwrites a concurrent OAuth authorization', async () => {
  const newer = await seal({ access_token: 'synthetic-new-oauth-access', refresh_token: 'synthetic-new-oauth-refresh', expires_at: Math.floor(Date.now() / 1000) + 21600 });
  const app = await setup({ expired: true, onRefresh: async state => { state.credentials = newer; } });
  const response = await app.handler(request('sync'));
  assert.equal(response.status, 200);
  assert.equal(app.state.credentials, newer);
  const lock = app.state.dbCalls.find(call => call.path === 'rpc/integration_sync_lock_token');
  assert.deepEqual(lock.body, { p_user_id: user });
  const unlock = app.state.dbCalls.find(call => call.path === 'rpc/integration_sync_unlock_token');
  assert.deepEqual(unlock.body, { p_user_id: user, p_lease_token: lease });
  assert.ok(app.state.dbCalls.some(call => call.path === 'integration_strava_tokens' && call.method === 'PATCH' && call.query.has('credentials')));
  assert.ok(!app.state.dbCalls.some(call => call.path === 'integration_strava_tokens' && call.method === 'POST'));
  const listing = app.state.providerCalls.find(call => call.url.includes('/athlete/activities'));
  assert.equal(listing.init.headers.Authorization, 'Bearer synthetic-new-oauth-access');
});

test('refresh cannot recreate credentials removed by a simultaneous disconnection', async () => {
  const app = await setup({ expired: true, onRefresh: async state => { state.credentials = null; state.connection = null; } });
  const response = await app.handler(request('sync'));
  assert.equal(response.status, 400);
  assert.equal(app.state.credentials, null);
  assert.ok(!app.state.dbCalls.some(call => call.path === 'integration_strava_tokens' && call.method === 'POST'));
  assert.equal(app.state.providerCalls.filter(call => call.url.includes('/athlete/activities')).length, 0);
  assert.ok(app.state.dbCalls.some(call => call.path === 'rpc/integration_sync_unlock_token'));
});

test('a busy refresh lease does not perform a second token rotation', async () => {
  const app = await setup({ expired: true });
  app.state.lockBusy = true;
  assert.equal((await app.handler(request('sync'))).status, 400);
  assert.equal(app.state.providerCalls.length, 0);
  assert.equal(app.state.dbCalls.filter(call => call.path === 'rpc/integration_sync_unlock_token').length, 0);
});

test('legacy bootstrap resolves athlete identity only on the server and does not reactivate missing tokens', async () => {
  const app = await setup({ noConnection: true });
  const response = await app.handler(workerRequest());
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.bootstrap.connected, 1);
  assert.ok(!JSON.stringify(result).includes('Private synthetic'));
  assert.ok(!JSON.stringify(result).includes('private@example.test'));
  assert.ok(!JSON.stringify(result).includes('synthetic-old-access'));
  const mapping = app.state.dbCalls.find(call => call.path === 'rpc/integration_sync_connect');
  assert.deepEqual(mapping.body, { p_user_id: user, p_athlete_id: '42', p_authorized_at: '2026-12-01T00:00:00.000Z', p_reconnect: false });
  app.state.credentials = null; app.state.connection = null; app.state.providerCalls.length = 0;
  await app.handler(workerRequest());
  assert.equal(app.state.providerCalls.length, 0);
});

test('OAuth callback stores tokens before creating a new connection generation', async () => {
  const app = await setup({ noToken: true, noConnection: true });
  const response = await app.handler(new Request(endpoint + '?callback=1&state=synthetic-state&code=synthetic-code&scope=activity:read_all'));
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), 'https://ultrahybrid.com.br/?strava=connected');
  const storeIndex = app.state.dbCalls.findIndex(call => call.path === 'integration_strava_tokens' && call.method === 'POST');
  const connectIndex = app.state.dbCalls.findIndex(call => call.path === 'rpc/integration_sync_connect');
  assert.ok(storeIndex >= 0 && connectIndex > storeIndex);
  assert.equal(app.state.dbCalls[connectIndex].body.p_reconnect, true);
  assert.equal(app.state.dbCalls[connectIndex].body.p_athlete_id, '42');
  assert.equal(app.state.authCalls.length, 0);
});

test('legacy sync and streams preserve their response contract while using the shared token helper', async () => {
  const app = await setup();
  const sync = await (await app.handler(request('sync'))).json();
  assert.deepEqual(Object.keys(sync), ['activities']);
  assert.equal(sync.activities[0].id, '500');
  assert.equal(sync.activities[0].duration, 1500);
  const streams = await (await app.handler(request('activity', { id: '500' }))).json();
  assert.deepEqual(streams, { streams: { t: [0, 1], d: [0, 2], hr: [140, 141] } });
  assert.equal(app.state.dbCalls.filter(call => call.path === 'rpc/integration_sync_lock_token').length, 0);
});

test('disconnect revokes the refresh token without renewing it and removes local token ownership', async () => {
  const app = await setup({ expired: true });
  const response = await app.handler(request('disconnect'));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { connected: false });
  assert.equal(app.state.credentials, null);
  assert.equal(app.state.connection, null);
  assert.equal(app.state.providerCalls.length, 1);
  assert.equal(app.state.providerCalls[0].url, 'https://www.strava.com/oauth/revoke');
  assert.equal(new URLSearchParams(app.state.providerCalls[0].init.body).get('token_type_hint'), 'refresh_token');
});

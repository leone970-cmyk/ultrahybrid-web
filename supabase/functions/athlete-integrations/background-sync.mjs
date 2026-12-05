// Strava's background feed is a temporary, owner-only display cache.
// Never connect this module or its output to training, prediction, or AI inputs.
const API = 'https://www.strava.com/api/v3';
const MAX_BODY_BYTES = 8192;
const DAY = 86400000;
const RETENTION_DAYS = 7;
const CALLBACK_PATHS = ['/functions/v1/athlete-integrations/strava-webhook/', '/athlete-integrations/strava-webhook/'];
const CALLBACK_SECRET = /^[A-Za-z0-9_-]{16,128}$/;
const encoder = new TextEncoder();
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const first = value => Array.isArray(value) ? value[0] : value;
const q = encodeURIComponent;
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const id = value => {
  if (typeof value === 'number' && (!Number.isSafeInteger(value) || value <= 0)) return null;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value);
  return /^[1-9][0-9]{0,19}$/.test(text) ? text : null;
};
const shortCode = value => typeof value === 'string' && /^[a-z_]{1,60}$/.test(value) ? value : null;
const date = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const iso = value => new Date(value).toISOString();
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
});

export const isStravaWebhookPath = pathname => CALLBACK_PATHS.some(prefix => pathname.startsWith(prefix));
function callbackSecretFromURL(url) {
  const prefix = CALLBACK_PATHS.find(value => url.pathname.startsWith(value));
  if (prefix) {
    const segment = url.pathname.slice(prefix.length);
    // Exactly one unreserved segment: encoded slashes and extra segments fail.
    return CALLBACK_SECRET.test(segment) ? segment : null;
  }
  if (['/functions/v1/athlete-integrations', '/athlete-integrations'].includes(url.pathname) && url.searchParams.get('strava_webhook') === '1') {
    const legacy = url.searchParams.get('hook_key');
    return typeof legacy === 'string' && CALLBACK_SECRET.test(legacy) ? legacy : null;
  }
  return null;
}

class SyncError extends Error {
  constructor(code, status = 503) { super(code); this.code = code; this.status = status; }
}

const REGISTRATION_STAGES = ['config', 'list', 'create', 'persist', 'waiting', 'active'];
const REGISTRATION_ERRORS = ['configuration_missing', 'callback_url_invalid', 'http_error', 'network_error', 'invalid_json', 'invalid_response', 'existing_subscription', 'persistence_error', 'unknown'];
const REGISTRATION_RESOURCES = ['PushSubscription', 'Application', 'Client', 'Authorization', 'Subscription', 'VerifyToken'];
const REGISTRATION_FIELDS = ['callback_url', 'client_id', 'client_secret', 'verify_token', 'subscription_id', 'access_token'];
const REGISTRATION_CODES = ['invalid', 'missing', 'already_exists', 'not_found', 'unauthorized', 'forbidden', 'rate_limit_exceeded', 'callback_not_200', 'callback_timeout', 'callback_invalid_json', 'callback_invalid_challenge', 'callback_unreachable', 'callback_validation_failed'];

// This sanitizer is deliberately applied again by the HTTP adapter before logging.
// Never retain a raw provider message, callback URL, or credential value.
export function sanitizeRegistrationDiagnostics(value) {
  const status = value?.registrationStatus, failure = value?.registrationError;
  return {
    registrationStatus: object(status) && REGISTRATION_STAGES.includes(status.stage) ? {
      stage: status.stage,
      httpStatus: Number.isInteger(status.httpStatus) && status.httpStatus >= 100 && status.httpStatus <= 599 ? status.httpStatus : null,
    } : null,
    registrationError: object(failure) ? {
      code: REGISTRATION_ERRORS.includes(failure.code) ? failure.code : 'unknown',
      details: (Array.isArray(failure.details) ? failure.details : []).slice(0, 5).filter(object).map(detail => ({
        resource: REGISTRATION_RESOURCES.includes(detail.resource) ? detail.resource : 'unknown',
        field: REGISTRATION_FIELDS.includes(detail.field) ? detail.field : 'unknown',
        code: REGISTRATION_CODES.includes(detail.code) ? detail.code : 'unknown',
      })),
    } : null,
  };
}

function registrationDiagnostics(stage, httpStatus, code = null, details = []) {
  return sanitizeRegistrationDiagnostics({ registrationStatus: { stage, httpStatus }, registrationError: code ? { code, details } : null });
}

async function registrationErrorDetails(response) {
  try {
    const payload = await response.json();
    return (Array.isArray(payload?.errors) ? payload.errors : []).slice(0, 5).filter(object).map(error => {
      const raw = typeof error.code === 'string' ? error.code.toLowerCase().slice(0, 500) : '';
      let code = REGISTRATION_CODES.includes(raw) ? raw : 'unknown';
      if (raw.includes('callback') && raw.includes('does not return 200')) code = 'callback_not_200';
      else if (raw.includes('callback') && /timeout|timed out/.test(raw)) code = 'callback_timeout';
      else if (raw.includes('callback') && raw.includes('json')) code = 'callback_invalid_json';
      else if (raw.includes('challenge') && /invalid|match/.test(raw)) code = 'callback_invalid_challenge';
      else if (raw.includes('callback') && /validation|verify/.test(raw)) code = 'callback_validation_failed';
      else if (raw.includes('callback') && /unreachable|connection|failed/.test(raw)) code = 'callback_unreachable';
      return { resource: error.resource, field: error.field, code };
    });
  } catch { return []; }
}

async function digest(value) {
  return new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', encoder.encode(value)));
}

async function secretMatches(expected, received) {
  if (typeof expected !== 'string' || expected.length < 16 || typeof received !== 'string' || received.length > 512) return false;
  const [left, right] = await Promise.all([digest(expected), digest(received)]);
  let difference = 0;
  for (let index = 0; index < left.length; index++) difference |= left[index] ^ right[index];
  return difference === 0;
}

async function eventKey(event) {
  // Changes distinguish two updates in the same second, but no title is persisted.
  const updates = Object.keys(event.updates || {}).sort().map(key => [key, event.updates[key]]);
  const bytes = await digest(JSON.stringify([
    event.subscription_id, event.owner_id, event.object_type, event.object_id,
    event.aspect_type, event.event_time, updates,
  ]));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function readEvent(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) throw new SyncError('invalid_content_type', 415);
  const length = Number(request.headers.get('content-length'));
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) throw new SyncError('body_too_large', 413);
  const reader = request.body?.getReader();
  if (!reader) throw new SyncError('invalid_event', 400);
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        throw new SyncError('body_too_large', 413);
      }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new SyncError('invalid_event', 400); }
}

function validateEvent(raw, subscription, currentTime) {
  if (!object(raw) || !id(raw.owner_id) || !id(raw.object_id) || !id(raw.subscription_id)) throw new SyncError('invalid_event', 400);
  if (id(raw.subscription_id) !== id(subscription)) throw new SyncError('unknown_subscription', 403);
  if (!['activity', 'athlete'].includes(raw.object_type) || !['create', 'update', 'delete'].includes(raw.aspect_type)) throw new SyncError('invalid_event', 400);
  if (!Number.isSafeInteger(raw.event_time) || raw.event_time <= 0 || raw.event_time * 1000 > currentTime + 300000) throw new SyncError('invalid_event_time', 400);
  if (raw.updates !== undefined && !object(raw.updates)) throw new SyncError('invalid_event', 400);
  const updates = {};
  for (const [key, value] of Object.entries(raw.updates || {})) {
    if (!['title', 'type', 'private', 'authorized'].includes(key)) continue;
    if (typeof value !== 'string' && typeof value !== 'boolean') throw new SyncError('invalid_event', 400);
    updates[key] = String(value);
  }
  if (raw.object_type === 'athlete' && (raw.aspect_type !== 'update' || updates.authorized !== 'false' || id(raw.owner_id) !== id(raw.object_id))) throw new SyncError('invalid_event', 400);
  return { ...raw, owner_id: id(raw.owner_id), object_id: id(raw.object_id), subscription_id: id(raw.subscription_id), updates };
}

function numeric(value, fallback = null) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function activityForDisplay(raw, expectedId) {
  if (!object(raw) || id(raw.id) !== expectedId || !date(raw.start_date)) throw new SyncError('invalid_activity');
  return {
    id: expectedId,
    name: typeof raw.name === 'string' ? raw.name.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 200) : 'Atividade',
    sport: typeof (raw.sport_type || raw.type) === 'string' ? (raw.sport_type || raw.type).slice(0, 60) : 'Workout',
    date: date(raw.start_date),
    distance: numeric(raw.distance),
    duration: numeric(raw.moving_time),
    elapsed: numeric(raw.elapsed_time),
    hr: numeric(raw.average_heartrate),
    elev: numeric(raw.total_elevation_gain),
    source: 'strava_api',
    displayOnly: true,
  };
}

function quotaResume(headers, currentTime, isLimited = false) {
  let resume = 0;
  for (const prefix of ['x-ratelimit', 'x-readratelimit']) {
    const limit = (headers.get(prefix + '-limit') || '').split(',').map(Number);
    const usage = (headers.get(prefix + '-usage') || '').split(',').map(Number);
    if (limit.length !== 2 || usage.length !== 2) continue;
    if (limit[0] > 0 && usage[0] >= limit[0]) resume = Math.max(resume, (Math.floor(currentTime / 900000) + 1) * 900000 + 1000);
    if (limit[1] > 0 && usage[1] >= limit[1]) resume = Math.max(resume, (Math.floor(currentTime / DAY) + 1) * DAY + 1000);
  }
  if (isLimited) {
    const retryAfter = headers.get('retry-after');
    if (retryAfter) {
      const seconds = Number(retryAfter);
      const retryDate = Number.isFinite(seconds) ? currentTime + Math.max(1, seconds) * 1000 : Date.parse(retryAfter);
      if (Number.isFinite(retryDate)) resume = Math.max(resume, retryDate);
    }
    if (!resume) resume = (Math.floor(currentTime / 900000) + 1) * 900000 + 1000;
  }
  return resume;
}

/** The caller authenticates userId before calling status/cache. The worker route
 * must separately authenticate worker_secret; webhook() authenticates itself.
 * db is a service-only PostgREST adapter returning parsed JSON, never a browser client.
 */
export function createBackgroundSync({ db, fetch: fetcher = globalThis.fetch, now = Date.now, baseUrl, clientId, clientSecret, tokenFor }) {
  if (typeof db !== 'function' || typeof fetcher !== 'function' || typeof tokenFor !== 'function') throw new TypeError('Missing background sync dependencies');
  const getConfig = async () => first(await db('integration_sync_config?id=eq.1')) || null;
  const patchConfig = (body, suffix = '') => db('integration_sync_config?id=eq.1' + suffix, 'PATCH', body);
  const getConnection = async userId => first(await db('integration_sync_connections?user_id=eq.' + q(userId) + '&select=user_id,athlete_id,generation,connected,authorized_at,last_success_at,last_error')) || null;
  const safeFetch = (url, init = {}) => fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(12000) });

  async function webhookImpl(request) {
    if (!['GET', 'POST'].includes(request.method)) return json({ error: 'method_not_allowed' }, 405);
    const config = await getConfig();
    if (!config) return json({ error: 'not_configured' }, 503);
    const url = new URL(request.url);
    if (!await secretMatches(config.callback_secret, callbackSecretFromURL(url))) return json({ error: 'invalid_callback' }, 403);
    if (request.method === 'GET') {
      const challenge = url.searchParams.get('hub.challenge');
      if (url.searchParams.get('hub.mode') !== 'subscribe' || !challenge || challenge.length > 512 || !await secretMatches(config.verify_token, url.searchParams.get('hub.verify_token'))) return json({ error: 'invalid_challenge' }, 403);
      return json({ 'hub.challenge': challenge });
    }
    const event = validateEvent(await readEvent(request), config.subscription_id, now());
    if (event.event_time * 1000 < now() - RETENTION_DAYS * DAY) return json({ accepted: true, ignored: true });
    // The RPC resolves owner_id to a connection, checks generation and timestamp,
    // applies deletion/revocation atomically, and deduplicates the durable job.
    await db('rpc/integration_sync_enqueue', 'POST', {
      p_event_key: await eventKey(event), p_owner_id: event.owner_id,
      p_subscription_id: event.subscription_id, p_object_id: event.object_id,
      p_object_type: event.object_type, p_aspect_type: event.aspect_type,
      p_event_time: event.event_time,
      p_revoked: event.object_type === 'athlete' && event.updates.authorized === 'false',
    });
    return json({ accepted: true });
  }

  async function webhook(request) {
    let timer;
    try {
      return await Promise.race([
        webhookImpl(request),
        new Promise(resolve => { timer = setTimeout(() => resolve(json({ error: 'temporarily_unavailable' }, 503)), 1750); }),
      ]);
    } catch (error) {
      return json({ error: error instanceof SyncError ? error.code : 'temporarily_unavailable' }, error instanceof SyncError ? error.status : 503);
    } finally { clearTimeout(timer); }
  }

  async function ensureSubscription(config) {
    if (id(config.subscription_id) && config.registration_state === 'active') return { ...config, ...registrationDiagnostics('active', null) };
    if (config.next_registration_at && Date.parse(config.next_registration_at) > now()) {
      const previous = sanitizeRegistrationDiagnostics(config.last_tick_summary);
      return { ...config, ...(previous.registrationStatus ? previous : registrationDiagnostics('waiting', null)) };
    }
    if (!clientId || !clientSecret || typeof config.callback_secret !== 'string' || !CALLBACK_SECRET.test(config.callback_secret) || typeof config.verify_token !== 'string' || config.verify_token.length < 16) {
      await patchConfig({ registration_state: 'unconfigured', next_registration_at: iso(now() + 300000) });
      return { ...config, registration_state: 'unconfigured', ...registrationDiagnostics('config', null, 'configuration_missing') };
    }
    let callback;
    try {
      callback = new URL(baseUrl);
      if (callback.protocol !== 'https:' || callback.username || callback.password) throw new Error();
      callback.pathname = callback.pathname.replace(/\/$/, '') + '/strava-webhook/' + q(config.callback_secret);
      callback.search = ''; callback.hash = '';
      if (callback.href.length > 255) throw new Error();
    } catch {
      await patchConfig({ registration_state: 'unconfigured', next_registration_at: iso(now() + 300000) });
      return { ...config, registration_state: 'unconfigured', ...registrationDiagnostics('config', null, 'callback_url_invalid') };
    }
    const stateFilter = config.registration_state == null ? '&registration_state=is.null' : '&registration_state=eq.' + q(config.registration_state);
    const timeFilter = config.next_registration_at == null ? '&next_registration_at=is.null' : '&next_registration_at=eq.' + q(config.next_registration_at);
    const locked = await patchConfig({ registration_state: 'registering', next_registration_at: iso(now() + 60000) }, stateFilter + timeFilter);
    if (!first(locked)) return { ...config, registration_state: 'registering', ...registrationDiagnostics('waiting', null) };
    let stage = 'list', httpStatus = null, failureCode = 'network_error', details = [];
    try {
      const query = new URLSearchParams({ client_id: String(clientId), client_secret: clientSecret });
      const listed = await safeFetch(API + '/push_subscriptions?' + query, { method: 'GET' });
      httpStatus = listed.status;
      if (!listed.ok) { failureCode = 'http_error'; details = await registrationErrorDetails(listed); throw new SyncError('subscription_unavailable'); }
      failureCode = 'invalid_json';
      const subscriptions = await listed.json();
      if (!Array.isArray(subscriptions)) { failureCode = 'invalid_response'; throw new SyncError('invalid_subscription'); }
      const matching = subscriptions.find(item => object(item) && item.callback_url === callback.href && id(item.id));
      let subscriptionId = matching ? id(matching.id) : null;
      if (!matching && subscriptions.length) {
        // There is one subscription per app. Never remove someone else's callback.
        await patchConfig({ registration_state: 'conflict', next_registration_at: iso(now() + DAY) });
        return { ...config, registration_state: 'conflict', ...registrationDiagnostics('list', httpStatus, 'existing_subscription') };
      }
      if (!subscriptionId) {
        stage = 'create'; httpStatus = null; failureCode = 'network_error';
        const created = await safeFetch(API + '/push_subscriptions', {
          method: 'POST', body: new URLSearchParams({ client_id: String(clientId), client_secret: clientSecret, callback_url: callback.href, verify_token: config.verify_token }),
        });
        httpStatus = created.status;
        if (!created.ok) { failureCode = 'http_error'; details = await registrationErrorDetails(created); throw new SyncError('subscription_unavailable'); }
        failureCode = 'invalid_json';
        subscriptionId = id((await created.json())?.id);
        if (!subscriptionId) { failureCode = 'invalid_response'; throw new SyncError('invalid_subscription'); }
      }
      const updated = { subscription_id: subscriptionId, registration_state: 'active', next_registration_at: null };
      const successful = registrationDiagnostics(stage, httpStatus);
      stage = 'persist'; httpStatus = null; failureCode = 'persistence_error';
      await patchConfig(updated);
      return { ...config, ...updated, ...successful };
    } catch {
      await patchConfig({ registration_state: 'retry', next_registration_at: iso(now() + 300000) });
      return { ...config, registration_state: 'retry', ...registrationDiagnostics(stage, httpStatus, failureCode, details) };
    }
  }

  const finish = async (job, activity = null, removed = false) => first(await db('rpc/integration_sync_finish', 'POST', {
    p_job_id: job.id, p_generation: job.generation, p_lease_token: job.lease_token,
    p_activity: activity, p_removed: removed,
  })) === true;
  const retry = (job, code, resume) => db('rpc/integration_sync_retry', 'POST', {
    p_job_id: job.id, p_generation: job.generation, p_lease_token: job.lease_token,
    p_retry_at: iso(resume), p_error_code: shortCode(code) || 'temporarily_unavailable',
  });
  const accessToken = async (userId, options) => {
    const result = await tokenFor(userId, options);
    const value = typeof result === 'string' ? result : result?.access_token;
    if (typeof value !== 'string' || !value) throw new SyncError('reauthorization_required');
    return value;
  };

  async function tick() {
    const startedAt = now();
    const summary = { ok: true, subscription: 'not_configured', claimed: 0, processed: 0, retried: 0, discarded: 0, displayOnly: true };
    let config = await getConfig();
    if (!config) return summary;
    await db('integration_strava_cache?expires_at=lte.' + q(iso(now())), 'DELETE', undefined, 'return=minimal');
    config = await ensureSubscription(config);
    summary.subscription = shortCode(config.registration_state) || 'pending';
    Object.assign(summary, sanitizeRegistrationDiagnostics(config));
    if (config.registration_state !== 'active' || !id(config.subscription_id)) return summary;
    if (config.next_activity_at && Date.parse(config.next_activity_at) > now()) return { ...summary, paused: true, nextAttemptAt: date(config.next_activity_at) };
    const jobs = await db('rpc/integration_sync_claim', 'POST', { p_batch_size: 5 });
    if (!Array.isArray(jobs)) throw new SyncError('invalid_queue');
    summary.claimed = jobs.length;
    let pausedUntil = 0;
    for (const job of jobs) {
      try {
        if (pausedUntil > now()) { await retry(job, 'rate_limited', pausedUntil); summary.retried++; continue; }
        // Do not start another remote operation when this batch or its lease is
        // close to expiry. A following cron run can safely resume the job.
        if (now() - startedAt > 75000 || (job.lease_until && Date.parse(job.lease_until) < now() + 40000)) {
          await retry(job, 'worker_yielded', now() + 5000); summary.retried++; continue;
        }
        if (!uuid(job.user_id) || !uuid(job.generation) || !uuid(job.lease_token) || !id(job.object_id)) {
          await finish(job); summary.discarded++; continue;
        }
        const connection = await getConnection(job.user_id);
        if (!connection || connection.user_id !== job.user_id || !connection.connected || connection.generation !== job.generation) {
          await finish(job); summary.discarded++; continue;
        }
        if (job.object_type !== 'activity' || job.aspect_type === 'delete') {
          summary[await finish(job, null, true) ? 'processed' : 'discarded']++; continue;
        }
        let token = await accessToken(job.user_id);
        const requestActivity = currentToken => safeFetch(API + '/activities/' + id(job.object_id), { headers: { Authorization: 'Bearer ' + currentToken } });
        let response = await requestActivity(token);
        if (response.status === 401) {
          token = await accessToken(job.user_id, { forceRefresh: true });
          response = await requestActivity(token);
        }
        pausedUntil = Math.max(pausedUntil, quotaResume(response.headers, now(), response.status === 429));
        if (pausedUntil > now()) await patchConfig({ next_activity_at: iso(pausedUntil) }, '&or=(next_activity_at.is.null,next_activity_at.lt.' + q(iso(pausedUntil)) + ')');
        if (response.status === 429) { await retry(job, 'rate_limited', pausedUntil); summary.retried++; continue; }
        if (response.status === 404) { summary[await finish(job, null, true) ? 'processed' : 'discarded']++; continue; }
        if (response.status === 401) throw new SyncError('reauthorization_required');
        if (response.status === 403) throw new SyncError('scope_required');
        if (!response.ok) throw new SyncError('provider_unavailable');
        const raw = await response.json();
        if (id(raw?.athlete?.id) !== id(connection.athlete_id)) {
          // Never store activity data obtained for a mismatching owner.
          await retry(job, 'owner_mismatch', now() + DAY); summary.retried++; continue;
        }
        summary[await finish(job, activityForDisplay(raw, id(job.object_id))) ? 'processed' : 'discarded']++;
      } catch (error) {
        const allowed = ['reauthorization_required', 'token_refresh_busy', 'scope_required', 'provider_unavailable', 'invalid_activity'];
        const code = allowed.includes(error?.code) ? error.code : 'temporarily_unavailable';
        const attempts = Math.max(0, Math.min(8, Number(job.attempts) || 0));
        const delay = ['reauthorization_required', 'scope_required'].includes(code) ? DAY : Math.min(3600000, 30000 * 2 ** attempts);
        // If persisting the retry fails, the existing lease expires and the durable
        // queue can reclaim it. Do not falsely report successful completion.
        await retry(job, code, now() + delay);
        summary.retried++;
      }
    }
    return summary;
  }

  async function status(userId) {
    if (!uuid(userId)) throw new SyncError('invalid_user', 401);
    const [connection, config] = await Promise.all([getConnection(userId), getConfig()]);
    const connected = connection?.user_id === userId && connection.connected === true;
    return {
      connected, automatic: connected && config?.enabled === true && config?.registration_state === 'active' && Boolean(id(config.subscription_id)),
      registrationState: shortCode(config?.registration_state) || 'not_configured',
      lastSyncAt: date(connection?.last_success_at), lastError: shortCode(connection?.last_error),
      nextAttemptAt: date(config?.next_activity_at), source: 'strava_api', displayOnly: true, retentionDays: RETENTION_DAYS,
    };
  }

  async function cache(userId) {
    if (!uuid(userId)) throw new SyncError('invalid_user', 401);
    const output = { activities: [], source: 'strava_api', displayOnly: true, retentionDays: RETENTION_DAYS };
    const connection = await getConnection(userId);
    if (!connection || connection.user_id !== userId || !connection.connected) return output;
    const rows = await db('integration_strava_cache?user_id=eq.' + q(userId) + '&hidden=eq.false&expires_at=gt.' + q(iso(now())) + '&order=fetched_at.desc&limit=200');
    if (!Array.isArray(rows)) throw new SyncError('invalid_cache');
    output.activities = rows.filter(row => row.user_id === userId && row.hidden === false && Date.parse(row.expires_at) > now() && object(row.activity)).map(row => {
      const value = row.activity;
      return {
        id: id(row.activity_id), name: typeof value.name === 'string' ? value.name.slice(0, 200) : 'Atividade',
        sport: typeof value.sport === 'string' ? value.sport.slice(0, 60) : 'Workout', date: date(value.date),
        distance: numeric(value.distance), duration: numeric(value.duration), elapsed: numeric(value.elapsed),
        hr: numeric(value.hr), elev: numeric(value.elev), source: 'strava_api', displayOnly: true, expiresAt: date(row.expires_at),
      };
    }).filter(value => value.id && value.date);
    return output;
  }

  return { webhook, tick, status, cache };
}

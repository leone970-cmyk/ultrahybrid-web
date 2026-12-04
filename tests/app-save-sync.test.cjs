const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function saveHarness() {
  const marker = 'onExit:n.role==="coach"?()=>c(null):A,onSave:';
  const start = html.indexOf(marker) + marker.length;
  const end = html.indexOf('}}):e&&n&&n.role==="coach"', start);
  assert.ok(start >= marker.length && end > start);
  const rowA = { id: 'athlete-a', version: 1, payload: { value: 'before' } };
  const rowB = { id: 'athlete-b', version: 3, payload: { value: 'other athlete' } };
  const response = deferred();
  const state = { selected: rowA, rows: [rowA, rowB], generation: 1, predicates: [], writes: [] };
  const chain = {
    update(payload) { state.writes.push(payload); return this; },
    eq(column, value) { state.predicates.push([column, value]); return this; },
    select() { return this; },
    single() { return response.promise; },
  };
  const context = {
    client: { from: () => chain }, i: rowA,
    ctxNow: () => ({ generation: state.generation }),
    ctxOk: context => context.generation === state.generation,
    c: update => { state.selected = typeof update === 'function' ? update(state.selected) : update; },
    l: update => { state.rows = update(state.rows); },
  };
  vm.createContext(context);
  const save = vm.runInContext('(' + html.slice(start, end + 1) + ')', context);
  const saved = { ...rowA, version: 2, payload: { value: 'saved' } };
  return { state, rowA, rowB, saved, save, finish: () => response.resolve({ error: null, data: saved }) };
}

test('late save of athlete A preserves selection of athlete B and still saves A', async () => {
  const h = saveHarness();
  const pending = h.save({ value: 'saved' });
  h.state.selected = h.rowB;
  h.finish();
  await pending;
  assert.equal(h.state.selected, h.rowB);
  assert.equal(h.state.rows.find(row => row.id === h.rowA.id), h.saved);
  assert.ok(h.state.predicates.some(([column, value]) => column === 'id' && value === 'athlete-a'));
  assert.equal(h.state.writes.length, 1);
});

test('late save does not reopen an athlete after returning to the coach list', async () => {
  const h = saveHarness();
  const pending = h.save({ value: 'saved' });
  h.state.selected = null;
  h.finish();
  await pending;
  assert.equal(h.state.selected, null);
});

test('save updates the selected athlete when the same view is still open', async () => {
  const h = saveHarness();
  const pending = h.save({ value: 'saved' });
  h.finish();
  await pending;
  assert.equal(h.state.selected, h.saved);
});

test('late save response does not populate a different authenticated account', async () => {
  const h = saveHarness();
  const pending = h.save({ value: 'saved' });
  h.state.generation++;
  h.state.selected = h.rowB;
  h.state.rows = [h.rowB];
  h.finish();
  await pending;
  assert.equal(h.state.selected, h.rowB);
  assert.deepEqual(h.state.rows, [h.rowB]);
});

function syncHarness({ firstRead, stravaFailure = false, writeConflict = false } = {}) {
  const start = html.indexOf('async function autoSyncShare(');
  const end = html.indexOf('function FitnessPanel(', start);
  assert.ok(start >= 0 && end > start);
  const storage = new Map();
  const state = { reads: 0, writes: 0 };
  const row = { id: 'athlete-a', version: 1, payload: { hyrox: { _history: [{ total: 5000 }] } } };
  const readChain = { select() { return this; }, eq() { return this; }, async single() {
    state.reads++;
    return state.reads === 1 && firstRead ? firstRead : { error: null, data: row };
  } };
  const writeResult = { error: null, data: writeConflict ? null : { id: 'athlete-a' } };
  const writeChain = { eq() { return this; }, select() { return this; }, async maybeSingle() { return writeResult; },
    then(resolve, reject) { return Promise.resolve(writeResult).then(resolve, reject); } };
  const context = {
    AUTO_SYNC_INFLIGHT: new Set(),
    ctxNow: () => ({ uid: 'athlete-a', gen: 1 }), ctxOk: () => true,
    OFF: { on: false }, navigator: { onLine: true }, Date,
    lsGet: key => storage.get(key), lsSet: (key, value) => storage.set(key, value),
    stravaMode: () => stravaFailure ? 'server' : null,
    stravaSync: async () => { if (stravaFailure) throw new Error('temporary upstream failure'); },
    actsAll: () => [],
    fitnessReport: () => ({ ok: writeConflict }),
    fitnessSnapshot: () => ({ at: '2026-12-04', pred: {} }),
    fitnessSame: () => false,
    client: { from: () => ({ ...readChain, update() { state.writes++; return writeChain; } }) },
  };
  vm.createContext(context);
  vm.runInContext(html.slice(start, end).trim(), context);
  return { state, storage, sync: () => context.autoSyncShare('athlete-a') };
}

test('failed automatic sync can retry without waiting three hours', async () => {
  const h = syncHarness({ firstRead: { error: { message: 'temporary failure' }, data: null } });
  await h.sync();
  assert.equal(h.storage.has('bp-autosync:athlete-a'), false);
  await h.sync();
  assert.equal(h.state.reads, 2);
  assert.equal(h.storage.has('bp-autosync:athlete-a'), true);
});

test('simultaneous sync requests are coalesced and cooldown begins only after success', async () => {
  const read = deferred();
  const h = syncHarness({ firstRead: read.promise });
  const first = h.sync();
  await h.sync();
  assert.equal(h.state.reads, 1);
  assert.equal(h.storage.has('bp-autosync:athlete-a'), false);
  read.resolve({ error: null, data: { id: 'athlete-a', version: 1, payload: {} } });
  await first;
  assert.equal(h.storage.has('bp-autosync:athlete-a'), true);
  await h.sync();
  assert.equal(h.state.reads, 1, 'successful sync retains the three-hour cooldown');
});

test('failed Strava sync does not mark the automatic sync as successful', async () => {
  const h = syncHarness({ stravaFailure: true });
  await h.sync();
  assert.equal(h.storage.has('bp-autosync:athlete-a'), false);
});

test('concurrent profile update prevents automatic sync success cooldown', async () => {
  const h = syncHarness({ writeConflict: true });
  await h.sync();
  assert.equal(h.state.writes, 1);
  assert.equal(h.storage.has('bp-autosync:athlete-a'), false);
});

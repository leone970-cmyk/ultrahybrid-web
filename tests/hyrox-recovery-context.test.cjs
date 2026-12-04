const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
process.env.TZ = 'America/Sao_Paulo';
const source = fs.readFileSync(path.join(__dirname, '../components/hyrox-recovery-context.js'), 'utf8');
function make(overrides = {}) {
  const scope = vm.createContext({ Date, Map, Promise, IS_PREVIEW: false, CURRENT_ROW: { id: 'own' }, LS_USER: { id: 'own' }, ctxNow: () => ({ n: 1 }), ctxOk: context => context.n === 1, ...overrides });
  vm.runInContext(source, scope); return scope;
}
const rows = [
  { id: '101', name: 'Corrida', sport: 'Run', date: '2025-11-22T10:00:00Z', distance: 50000, duration: 18000 },
  { id: '102', name: 'Workout', sport: 'Workout', date: '2025-11-28T10:00:00Z', distance: 0, duration: 1800 },
  { id: '103', name: 'Força', sport: 'WeightTraining', date: '2025-11-02T10:00:00Z', distance: 0, duration: 2400 },
  { id: '104', name: 'Pedal', sport: 'Ride', date: '2025-11-28T10:00:00Z', distance: 20000, duration: 3600 },
  { id: '105', name: 'Prova', sport: 'Workout', date: '2025-11-29T14:00:00Z', duration: 4200 },
  { id: '106', name: 'Fora da janela', sport: 'Run', date: '2025-10-31T10:00:00Z', distance: 10000, duration: 3000 },
  { id: '107', name: 'Sem duração', sport: 'Rowing', date: '2025-11-28T12:00:00Z' },
  { id: '108', name: 'Treino à noite', sport: 'Workout', date: '2025-11-29T02:30:00Z', duration: 1200 }
];
test('28-day query uses local calendar boundaries and rejects invalid race dates', () => {
  const c = make(), value = c.hyroxPriorWindow('2025-11-29');
  assert.equal(value.after, 1761966000); assert.equal(value.before, 1764385200);
  for (const day of ['', '2025-02-31', 'tomorrow']) assert.throws(() => c.hyroxPriorWindow(day));
});
test('all modalities count independently, without adding race-day or out-of-window activities', () => {
  const c = make(), result = c.hyroxActivityContext([...rows, rows[0], { id: 'bad/url', date: '2025-11-28' }], '2025-11-29');
  assert.equal(result.activities.length, 6);
  assert.equal(result.activities.find(x => x.id === '101').daysBefore, 7);
  assert.equal(result.activities.find(x => x.id === '108').daysBefore, 1);
  assert.equal(result.activities.find(x => x.id === '102').distanceMeters, 0);
  assert.equal(result.summary.groups.find(x => x.sport === 'Workout').count7, 2);
  assert.equal(result.summary.groups.find(x => x.sport === 'WeightTraining').count7, 0);
  assert.equal(result.summary.groups.find(x => x.sport === 'Run').distance7, 50000);
  assert.equal(result.summary.groups.find(x => x.sport === 'Ride').distance7, 20000);
  assert.equal(result.summary.groups.find(x => x.sport === 'Rowing').missingTime, 1);
});
test('moving time does not become elapsed time, a rest duration, or a physiological score', () => {
  const c = make(), result = c.hyroxActivityContext(rows, '2025-11-29');
  const activity = result.activities.find(x => x.id === '101');
  assert.equal(activity.movingSeconds, 18000); assert.equal(activity.elapsedSeconds, null);
  assert.equal(activity.restHours, undefined); assert.equal(activity.recoveryScore, undefined);
  assert.equal(activity.rpeLoadAu, undefined); assert.equal(result.summary.complete, false);
  const limited = c.hyroxActivityContext(Array.from({ length: 200 }, (_, i) => ({ ...rows[1], id: String(i + 1) })), '2025-11-29');
  assert.equal(limited.summary.possibleTruncation, true);
});
test('session RPE load requires both explicit inputs and does not treat a blank as zero', () => {
  const c = make();
  assert.equal(c.hyroxSessionLoad('', ''), null);
  assert.equal(c.hyroxSessionLoad('8', '60').rpeLoadAu, 480);
  assert.equal(c.hyroxSessionLoad('0', '40').rpeLoadAu, 0);
  assert.equal(c.hyroxSessionLoad('8', '60').effortRetrospective, true);
  for (const pair of [['', '60'], ['8', ''], ['11', '60'], ['8', '-1'], ['bad', '60']]) assert.throws(() => c.hyroxSessionLoad(...pair));
});
test('concurrent own-context queries coalesce; a changed account invalidates the response', async () => {
  let calls = 0, resolve, generation = 1;
  const c = make({ ctxNow: () => ({ n: generation }), ctxOk: value => value.n === generation,
    bpIntegration: async (action, window) => { calls++; assert.equal(action, 'sync'); assert.equal(window.before, 1764385200); return new Promise(done => { resolve = done; }); } });
  const first = c.hyroxLoadTrainingContext('2025-11-29'), second = c.hyroxLoadTrainingContext('2025-11-29');
  assert.equal(first, second); await new Promise(done => setImmediate(done)); assert.equal(calls, 1);
  generation++; resolve({ activities: rows });
  await assert.rejects(first, /conta mudou/);
  c.CURRENT_ROW.id = 'other'; await assert.rejects(c.hyroxLoadTrainingContext('2025-11-29'), /próprio perfil/);
  assert.equal(calls, 1);
});
function harness(component, props, extra = {}) {
  let slot = 0, slots = [], effects = [], generation = 1;
  const c = make({
    ...extra, ctxNow: () => ({ n: generation }), ctxOk: value => value.n === generation,
    raceClock: value => String(value), prettyDay: value => value,
    React: { Fragment: 'fragment', createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(value => value != null && value !== false) }) },
    useState: initial => { const index = slot++; if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial; return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }]; },
    useRef: initial => { const index = slot++; if (!(index in slots)) slots[index] = { current: initial }; return slots[index]; },
    useEffect: (callback, deps) => { const index = slot++, old = slots[index]; if (!old || deps.some((value, i) => value !== old.deps[i])) effects.push(() => { old?.cleanup?.(); slots[index] = { deps, cleanup: callback() }; }); }
  });
  return { c, render: () => { slot = 0; const tree = c[component](props); const pending = effects; effects = []; pending.forEach(fn => fn()); return tree; }, invalidate: () => { generation++; }, unmount: () => slots.forEach(value => value?.cleanup?.()) };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
test('race context loads and saves a bounded summary automatically without linking or claiming an ultra', async () => {
  let calls = 0, saved;
  const record = { id: 'rio', date: '2025-11-29' };
  const h = harness('HyroxPriorActivities', { record, onUpdate: patch => { saved = patch; } }, { bpIntegration: async () => { calls++; return { activities: rows }; } });
  h.render(); await flush(); h.render();
  assert.equal(calls, 1); assert.equal(saved.trainingContext.count, 6);
  assert.equal(saved.priorActivity, undefined); assert.equal(saved.trainingContext.complete, false);
  h.unmount();
});
test('recent cached context skips fetching and late responses cannot save to another account', async () => {
  let calls = 0, saved = 0, resolve;
  const cached = harness('HyroxPriorActivities', { record: { id: 'rio', date: '2025-11-29', trainingContext: { beforeDate: '2025-11-29', observedAt: new Date().toISOString(), groups: [], count: 0 } }, onUpdate: () => saved++ }, { bpIntegration: async () => { calls++; return { activities: [] }; } });
  cached.render(); await flush(); assert.equal(calls, 0); cached.unmount();
  const late = harness('HyroxPriorActivities', { record: { id: 'rio', date: '2025-11-29' }, onUpdate: () => saved++ }, { bpIntegration: async () => new Promise(done => { resolve = done; }) });
  late.render(); await flush(); late.invalidate(); resolve({ activities: rows }); await flush(); late.render();
  assert.equal(saved, 0); late.unmount();
});
test('background analysis refreshes multiple races while reusing the same date query and respecting profile ownership', async () => {
  let calls = 0, writes = 0;
  const db = { hyrox: { _history: [{ id: 'a', date: '2025-11-29', total: 4247 }, { id: 'b', date: '2025-11-29', total: 5000 }] } };
  const h = harness('HyroxRecoverySync', { db, contextKey: 'own', update: change => { writes++; change(db); } }, { bpIntegration: async () => { calls++; return { activities: rows }; } });
  h.render(); await flush(); h.render();
  assert.equal(calls, 1); assert.equal(writes, 2); assert.equal(db.hyrox._history[1].trainingContext.count, 6); h.unmount();
  const other = harness('HyroxRecoverySync', { db, contextKey: 'other', update: () => writes++ }, { CURRENT_ROW: { id: 'other' }, bpIntegration: async () => { calls++; return { activities: rows }; } });
  other.render(); await flush(); assert.equal(calls, 1); assert.equal(writes, 2); other.unmount();
});

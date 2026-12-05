const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
function componentSource(name) {
  const start = html.indexOf('function ' + name + '(');
  const end = html.indexOf('}function ', start);
  assert.ok(start >= 0 && end > start, 'component source is present');
  return html.slice(start, end + 1);
}

const ownActivities = [{ id: 'strava-viewer-run', sport: 'Run', distance: 10000, moving: 2800, hr: 160 }];
const athleteHistory = [{ id: 'race-athlete', category: 'Individual Pro', date: '2026-04-25', total: 5039, splits: {} }];
const athleteDb = { hyrox: { _history: athleteHistory } };

function render(name, { viewer, profile, preview = false }) {
  const calls = { fitness: [], backtest: [], race: [], preferences: [] };
  const context = {
    IS_PREVIEW: preview,
    LS_USER: { id: viewer },
    CURRENT_ROW: { id: profile },
    RaceEstimate: function RaceEstimate() {},
    useActs: () => ownActivities,
    useState: value => [typeof value === 'function' ? value() : value, () => {}],
    useEffect: () => {},
    React: { useMemo: fn => fn(), createElement: (...args) => ({ element: args[0] }) },
    lsGet: key => { calls.preferences.push(key); return key === 'bp-hrmax' ? 201 : 'Cidade do coach'; },
    fitnessReport: (activities, db, options) => { calls.fitness.push({ activities, db, options }); return { ok: false }; },
    estimateBacktest: (db, activities, options) => { calls.backtest.push({ db, activities, options }); return { n: 0, items: [], mape: 0, bias: 0 }; },
    estimateRace: (history, activities, registered, category) => { calls.race.push({ history, activities, registered, category }); return { ok: false, reason: 'sem dados suficientes no teste' }; },
    // Cache behavior is covered by hyrox-recovery-estimate.test.cjs; this harness isolates activity ownership.
    // Chronology is exercised separately; this identity stub preserves reference assertions.
    estPreRaceInputs: (db, activities) => ({ db, activities }),
    localDay: date => date.toISOString().slice(0,10),
    estEstimateKey: db => JSON.stringify(db.hyrox?._history || []),
    estKind: category => /Duplas|Revezamento/.test(category) ? 'team' : 'solo',
    Date,
  };
  vm.createContext(context);
  const helpersFrom=html.indexOf('function useRaceForecastInputs('), helpersTo=html.indexOf('function RaceEstimate(', helpersFrom);
  assert.ok(helpersFrom>=0 && helpersTo>helpersFrom);
  vm.runInContext(html.slice(helpersFrom,helpersTo),context);
  vm.runInContext(componentSource(name), context);
  context[name]({ db: athleteDb, update: () => {} });
  return calls;
}

for (const name of ['RaceEstimate', 'UltraRacePace']) {
  test(name + ' does not use viewer activities while viewing another athlete', () => {
    const calls = render(name, { viewer: 'coach-a', profile: 'athlete-b' });
    assert.equal(calls.race.length, 1);
    assert.equal(calls.race[0].activities.length, 0, 'coach activities must not enter athlete estimate');
    assert.equal(calls.race[0].history, athleteHistory, 'athlete race history is preserved');
    for (const call of [...calls.fitness, ...calls.backtest]) {
      assert.equal(call.activities.length, 0);
      assert.notEqual(call.options.hrmax, 201);
      assert.notEqual(call.options.city, 'Cidade do coach');
    }
    assert.equal(calls.preferences.length, 0, 'must not read coach heart rate or training city');
  });

  test(name + ' preserves activities when the viewer opens their own profile', () => {
    const calls = render(name, { viewer: 'coach-a', profile: 'coach-a' });
    assert.equal(calls.race[0].activities, ownActivities);
    assert.equal(calls.race[0].history, athleteHistory);
    for (const call of [...calls.fitness, ...calls.backtest]) {
      assert.equal(call.activities, ownActivities);
      assert.equal(call.options.hrmax, 201);
      assert.equal(call.options.city, 'Cidade do coach');
    }
  });

  test(name + ' keeps preview calculations working without an authenticated profile', () => {
    const calls = render(name, { viewer: null, profile: null, preview: true });
    assert.equal(calls.race[0].activities, ownActivities);
    assert.equal(calls.race[0].history, athleteHistory);
  });
}

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Load the actual application's model functions without starting its browser UI.
const dir = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
const model = vm.createContext({});
function loadDeclaration(prefix, delimiter) {
  const start = source.indexOf(prefix);
  assert.ok(start >= 0, 'Declaration missing: ' + prefix);
  for (let end = source.indexOf(delimiter, start); end >= 0; end = source.indexOf(delimiter, end + 1)) {
    let script;
    try { script = new vm.Script(source.slice(start, end + 1)); }
    catch (err) { if (!(err instanceof SyntaxError)) throw err; continue; }
    script.runInContext(model);
    return;
  }
  throw new Error('Could not parse ' + prefix);
}
for (const name of ['ESTACOES', 'EST', 'HX_REF', 'FIT_DISTS', 'CLIMATE_CITIES', 'hxPop']) {
  loadDeclaration('const ' + name + '=', ';');
}
for (const name of [
  'localDay', 'estActivityFinished', 'estPreRaceInputs', 'estimateBacktest', 'estRecoverySummary',
  'estimateRace', 'estKind', 'estScaled', 'estDays', 'estWeight', 'estRunEF', 'estRunEF2', 'estVolume',
  'estIsSim', 'wmean', 'wsd', 'median', 'legTime', 'hxStations', 'hxRunPrior', 'hxRunLearn',
  'hyroxFromTraining', 'hxRoxShare', 'estEstimateKey', 'estCalibrationKey', 'estCacheHash', 'estHistoryKey',
  'estPopulationFresh', 'fitnessReport', 'fitnessRuns', 'fitnessCity', 'fitnessCalibration', 'fitnessCalResults',
  'allTrainings', 'planTrainings', 'trainLoad', 'trainKind', 'trainingSummary', 'riegel', 'heatFactor',
  'heatEF', 'climateByName', 'stripAccents', 'climateByLatLng', 'climateFeels', 'climateMonthTemp', 'climateLabel'
]) loadDeclaration('function ' + name + '(', '}');

const day = date => Date.parse(date + 'T00:00:00');
const cutoff = day('2026-09-15');
const completed = date => ({ start: date + 'T10:00:00', name: '5k teste', sport: 'Run', distance: 5000, moving: 1500, hr: 155 });
function race(id, date, sec) {
  const keys = ['ski', 'sled_push', 'sled_pull', 'burpee', 'row', 'farmers', 'lunge', 'wallball'];
  const splits = { roxzone: { tempo: 360 } };
  for (let i = 0; i < keys.length; i++) {
    splits[keys[i]] = { tempo: 240 };
    splits['run_' + (i + 1)] = { tempo: sec };
  }
  return { id, date, name: id, category: 'Individual Pro', splits, total: sec * 8 + 240 * 8 + 360 };
}

test('fitness, estimator and volume discard future and unfinished activities and future results', () => {
  const history = [race('prior', '2026-08-15', 290)];
  const activities = [completed('2026-08-12'), completed('2026-08-10'), completed('2026-09-10'), completed('2026-09-11')];
  const contamination = [
    { ...completed('2026-09-14'), start: '2026-09-14T23:55:00', moving: 1250 },
    { ...completed('2026-09-14'), start: '2026-09-14T23:25:00', moving: 1200, elapsedSeconds: 3600 },
    { ...completed('2026-09-15'), moving: 1200 }, completed('2026-09-16')
  ];
  const db = { alunos: [{}], hyrox: { _history: history } };
  const modelReport = acts => model.fitnessReport(acts, db, { now: cutoff, calibrate: false });
  assert.equal(modelReport(activities).ok, true);
  assert.equal(modelReport([...activities, ...contamination]).t10, modelReport(activities).t10);
  assert.equal(modelReport([...activities, ...contamination]).runs, activities.length);
  const fit = (rows, acts) => model.estimateRace(rows, acts, {}, 'Individual Pro', cutoff);
  const valid = fit(history, activities);
  const contaminated = fit([...history, race('target', '2026-09-15', 180), race('future', '2026-09-19', 200)],
    [...activities, ...contamination]);
  assert.equal(contaminated.T, valid.T);
  assert.equal(contaminated.R, valid.R);
  assert.equal(contaminated.nowEF.n, 2);
  assert.equal(contaminated.volNow.n, valid.volNow.n);
  assert.equal(contaminated.volNow.runKm, valid.volNow.runKm);
  assert.ok(valid.volNow.runKm > 0);
  assert.equal(contaminated.refEF.n, 2);
  assert.equal(fit(history, [...activities, completed('2026-08-15')]).refEF.n, 2);
});

test('backtest and nested race learning use only observations before each original race', () => {
  const history = [race('anchor', '2026-08-15', 294), race('target', '2026-09-15', 275)];
  const db = { alunos: [{ id: 'a' }], hyrox: { _history: history } };
  const before = [completed('2026-08-09'), completed('2026-08-12'), completed('2026-09-01'), completed('2026-09-12')];
  const poisoned = {
    ...db, prs: { a: { remo: { valor: 10, dist: 1000 }, ski: { valor: 10, dist: 1000 } } },
    hyrox: { _history: [...history, race('future', '2026-10-01', 200)], row: { tempo: 10 } },
    nextChallenge: { name: 'Belém', city: 'Belém', date: '2027-11-19' },
    fitness: { cal: { results: [{ id: 'future-cal', d: 10000, t: 7200, date: '2026-09-15' }] } }
  };
  const after = [...before, { ...completed('2026-09-15'), moving: 900 }, completed('2026-09-22')];
  const compare = (input, acts, opts) => model.estimateBacktest(input, acts, { ...opts, now: day('2026-09-17') });
  const a = compare(db, before);
  const b = compare(poisoned, after, { hrmax: 250, city: 'Belém' });
  assert.equal(a.n, 2);
  assert.equal(b.n, a.n);
  assert.equal(b.items[1].pred, a.items[1].pred);
  assert.equal(b.items[1].via, 'provas anteriores + treinos');
  const learn = acts => model.hxRunLearn(acts, db, { now: cutoff });
  const sameDayAsAnchor = { ...completed('2026-08-15'), start: '2026-08-15T09:00:00', moving: 900 };
  assert.equal(learn(before).n, 1);
  assert.equal(learn([...before, sameDayAsAnchor]).k, learn(before).k);
  assert.equal(db.hyrox._history.length, 2);
});

test('prospective inputs retain present registers, historical inputs strip undated values and coach aggregates', () => {
  const history = [race('old', '2026-06-20', 292), race('target', '2026-09-15', 275)];
  const db = { alunos: [{}], hyrox: { _history: history, row: { tempo: 230 } },
    prs: { a: { remo: { valor: 250, dist: 1000 } } }, nextChallenge: { name: 'Belém' },
    fitness: { pop: { factor: 1.2 }, cal: { results: [
      { date: '2026-09-02', t: 2490, d: 10000 }, { date: '2026-09-15', t: 3000, d: 10000 }
    ] } } };
  const live = model.estPreRaceInputs(db, [], cutoff);
  const historical = model.estPreRaceInputs(db, [], cutoff, true);
  assert.equal(live.db.prs.a.remo.valor, 250);
  assert.equal(live.db.hyrox.row.tempo, 230);
  assert.equal(live.db.fitness.pop.factor, 1.2);
  assert.equal(historical.db.hyrox.row, undefined);
  assert.equal(historical.db.fitness.pop, undefined);
  assert.equal(historical.db.nextChallenge, null);
  assert.deepEqual(Object.keys(historical.db.prs), []);
  for (const bounded of [live, historical]) {
    assert.equal(bounded.db.hyrox._history.length, 1);
    assert.equal(bounded.db.fitness.cal.results.length, 1);
  }
});

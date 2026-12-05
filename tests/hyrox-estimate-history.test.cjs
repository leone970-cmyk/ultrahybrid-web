'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const fixedNow = Date.parse('2026-12-05T16:00:00Z');
const keys = ['ski', 'sled_push', 'sled_pull', 'burpee', 'row', 'farmers', 'lunge', 'wallball'];
const plain = value => JSON.parse(JSON.stringify(value));
function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(freeze);
  }
  return value;
}
function context() {
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [fixedNow])); }
    static now() { return fixedNow; }
  }
  const c = vm.createContext({Date: Clock, mtDay: () => '2026-12-05',
    React: {Fragment: 'fragment', createElement: (type, props, ...children) => ({type, props: props || {}, children})},
    raceClock: seconds => String(Math.round(seconds))});
  function declaration(prefix, delimiter) {
    const start = html.indexOf(prefix);
    assert.ok(start >= 0, prefix);
    for (let end = html.indexOf(delimiter, start); end >= 0; end = html.indexOf(delimiter, end + 1)) {
      let script;
      try { script = new vm.Script(html.slice(start, end + 1)); }
      catch (error) { if (error instanceof SyntaxError) continue; throw error; }
      script.runInContext(c);
      return;
    }
    throw new Error('Unable to load ' + prefix);
  }
  for (const name of ['ESTACOES', 'EST', 'HX_REF', 'FIT_DISTS', 'CLIMATE_CITIES', 'hxPop']) declaration('const ' + name + '=', ';');
  for (const name of ['localDay', 'estActivityFinished', 'estPreRaceInputs', 'estimateBacktest', 'estRecoverySummary',
    'estimateRace', 'estKind', 'estScaled', 'estDays', 'estWeight', 'estRunEF', 'estRunEF2', 'estVolume',
    'estIsSim', 'wmean', 'wsd', 'median', 'legTime', 'hxStations', 'hxRunPrior', 'hxRunLearn',
    'hyroxFromTraining', 'hxRoxShare', 'estEstimateKey', 'estCalibrationKey', 'estCacheHash', 'estHistoryKey',
    'estPopulationFresh', 'fitnessReport', 'fitnessRuns', 'fitnessCity', 'fitnessCalibration', 'fitnessCalResults',
    'allTrainings', 'planTrainings', 'trainLoad', 'trainKind', 'trainingSummary', 'riegel', 'heatFactor',
    'heatEF', 'climateByName', 'stripAccents', 'climateByLatLng', 'climateFeels', 'climateMonthTemp', 'climateLabel',
    'metaRegistros', 'registrarEstimativa', 'useRaceForecastInputs', 'useIndividualRaceForecast']) declaration('function ' + name + '(', '}');
  const start = html.indexOf('function hyroxEstimateStable('), end = html.indexOf('function RaceEstimate(', start);
  assert.ok(start >= 0 && end > start);
  vm.runInContext(html.slice(start, end), c);
  return c;
}
function prediction(overrides = {}) {
  return {schema: 1, prova: 'Prova sintética', dataProva: '2027-01-10', target: 'Individual Pro',
    T: 4200, R: 2100, S: 1800, Z: 300, source: 'Histórico HYROX', modelVersion: 'chronology-v2',
    inputKeys: {races: 'r1', training: 't1'}, ...overrides};
}
function race(id, date, pace) {
  const splits = {roxzone: {tempo: 300}};
  keys.forEach((key, index) => { splits[key] = {tempo: 210}; splits['run_' + (index + 1)] = {tempo: pace}; });
  return {id, date, name: id, category: 'Individual Pro', splits, total: 8 * pace + 8 * 210 + 300};
}
const run = (date, id) => ({id, start: date + 'T10:00:00Z', source: 'Arquivo do relógio',
  name: 'Teste sintético 5k', sport: 'Run', distance: 5000, moving: 1500, hr: 155});
function text(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (Array.isArray(node)) return node.map(text).join(' ');
  if (typeof node === 'object') return text(node.children);
  return String(node);
}

test('saves changes on the same day and deduplicates repeated equivalent calculations', () => {
  const c = context(), db = {hyrox: {_estimativas: []}}, save = change => change(db);
  assert.equal(c.registrarEstimativa(save, db, prediction()), true);
  assert.equal(c.registrarEstimativa(save, db, prediction({capturedAt: '2040-01-01T00:00:00Z', at: '2040-01-01'})), false);
  assert.equal(c.registrarEstimativa(save, db, prediction({T: 4800, R: 2500, S: 2000})), true);
  assert.equal(db.hyrox._estimativas.length, 2);
  assert.equal(db.hyrox._estimativas[0].T, 4200);
  assert.equal(db.hyrox._estimativas[1].T, 4800);
  assert.equal(db.hyrox._estimativas[1].capturedAt, '2026-12-05T16:00:00.000Z');
  assert.equal(db.hyrox._estimativas[1].at, '2026-12-05');
});

test('keeps revisions with unchanged total but changed components, source or input keys', () => {
  const c = context(), db = {hyrox: {}}, save = change => change(db);
  const versions = [prediction(), prediction({R: 2200, S: 1700}),
    prediction({R: 2200, S: 1700, source: 'Histórico HYROX e treinos'}),
    prediction({R: 2200, S: 1700, source: 'Histórico HYROX e treinos', inputKeys: {races: 'r1', training: 't2'}})];
  versions.forEach(value => assert.equal(c.registrarEstimativa(save, db, value), true));
  assert.equal(db.hyrox._estimativas.length, 4);
  const current = {...versions[3], inputKeys: {training: 't2', races: 'r1'}};
  assert.equal(c.registrarEstimativa(save, db, current), false, 'object key order cannot create a revision');
  assert.equal(c.registrarEstimativa(save, db, {...current, calibration: {hyroxRunFactor: 1.234001}}), false,
    'derived subsecond factor drift cannot create a revision when inputs and displayed times are unchanged');
  const comparison = c.hyroxEstimateComparison(db.hyrox._estimativas, current);
  assert.equal(comparison.delta, 0);
  assert.deepEqual(plain(comparison.changedInputs), ['treinos disponíveis']);
});

test('different race dates and categories form separate comparisons and never reuse another event instance', () => {
  const c = context(), db = {hyrox: {}}, save = change => change(db);
  const first = prediction(), later = prediction({dataProva: '2027-02-10'}), open = prediction({target: 'Individual Open'});
  [first, later, open].forEach(value => assert.equal(c.registrarEstimativa(save, db, value), true));
  assert.equal(c.hyroxEstimateComparison(db.hyrox._estimativas, later), null);
  assert.equal(c.hyroxEstimateComparison(db.hyrox._estimativas, prediction({dataProva: '2027-03-10', T: 4700})), null);
  const revised = prediction({dataProva: '2027-02-10', T: 4700, R: 2600});
  assert.equal(c.hyroxEstimateComparison(db.hyrox._estimativas, revised).previous.dataProva, '2027-02-10');
});

test('observed component deltas have the correct sign without inventing a cause', () => {
  const c = context(), old = {...prediction(), at: '2026-12-04', capturedAt: '2026-12-04T10:00:00Z'};
  const current = prediction({T: 4300, R: 2250, S: 1750});
  const compared = c.hyroxEstimateComparison([old], current);
  assert.equal(compared.comparable, true);
  assert.equal(compared.delta, 100);
  assert.deepEqual(plain(compared.components.map(row => row.delta)), [150, -50, 0]);
  assert.match(text(c.HyroxEstimateHistory({db: {hyrox: {_estimativas: [old]}}, current})), /100 mais lenta/);
  assert.match(text(c.HyroxEstimateHistory({db: {hyrox: {_estimativas: [old]}}, current})), /não demonstram, sozinhas, a causa/);
  assert.match(text(c.HyroxEstimateHistory({db: {hyrox: {_estimativas: [old]}}, current})), /contraprova.*não aplica correções/);
});

test('legacy captures retain their day without an invented time and never turn missing components into zero', () => {
  const c = context(), old = {prova: 'Prova sintética', dataProva: '2027-01-10', target: 'Individual Pro', T: 4000, at: '2026-12-01'};
  const db = freeze({hyrox: {_estimativas: [old]}}), current = prediction();
  const before = JSON.stringify(db), compared = c.hyroxEstimateComparison(db.hyrox._estimativas, current);
  assert.equal(compared.delta, 200);
  assert.equal(compared.comparable, false);
  assert.equal(compared.components.length, 0);
  const content = text(c.HyroxEstimateHistory({db, current}));
  assert.match(content, /2026-12-01 \(horário não registrado\)/);
  assert.match(content, /não contém parcelas completas e comparáveis/);
  assert.equal(JSON.stringify(db), before);
  assert.equal(c.hyroxEstimateComparison([{...old, R: 2000, S: 1500, Z: 100}], current).comparable, false,
    'inconsistent component sums cannot produce an explanation');
});

test('storage keeps the latest forty captures, copies the input and rechecks a concurrent equivalent write', () => {
  const c = context(), db = {hyrox: {}}, save = change => change(db);
  for (let index = 0; index < 45; index++) c.registrarEstimativa(save, db, prediction({T: 4200 + index, R: 2100 + index}));
  assert.equal(db.hyrox._estimativas.length, 40);
  assert.equal(db.hyrox._estimativas[0].T, 4205);
  const input = freeze(prediction({T: 5000, R: 2900, inputKeys: {races: 'new'}}));
  const before = JSON.stringify(input), stale = plain(db), pending = [];
  c.registrarEstimativa(change => pending.push(change), stale, input);
  c.registrarEstimativa(change => pending.push(change), stale, input);
  pending.forEach(change => change(db));
  assert.equal(db.hyrox._estimativas.filter(row => row.T === 5000).length, 1);
  assert.equal(JSON.stringify(input), before);
  assert.notEqual(db.hyrox._estimativas.at(-1).inputKeys, input.inputKeys);
});

test('snapshot keys are stable across reordered inputs and do not persist raw activity records', () => {
  const c = context(), a = race('A', '2026-09-10', 290), b = race('B', '2026-10-10', 280);
  const db = {alunos: [], hyrox: {_history: [a, b], row: {tempo: 200}}, fitness: {}};
  const estimate = {T: 4200, R: 2100, S: 1800, Z: 300, target: 'Individual Pro', runRefs: [{h: a, share: .4}, {h: b, share: .6}]};
  const activities = [run('2026-11-10', 'one'), run('2026-11-11', 'two')];
  const original = c.hyroxEstimateSnapshot(db, estimate, {activities});
  const reordered = c.hyroxEstimateSnapshot({...db, hyrox: {...db.hyrox, _history: [b, a]}},
    {...estimate, runRefs: [...estimate.runRefs].reverse()}, {activities: [...activities].reverse()});
  assert.equal(c.hyroxEstimateRevisionKey(original), c.hyroxEstimateRevisionKey(reordered));
  assert.doesNotMatch(JSON.stringify(original), /Teste sintético 5k|"activities"|"trainings"/);
  const dirty = c.hyroxEstimateSnapshot({...db, hyrox: {...db.hyrox, _history: [null, a, b]}},
    {...estimate, runRefs: [null, ...estimate.runRefs]}, {activities: [null, ...activities]});
  assert.equal(c.hyroxEstimateRevisionKey(original), c.hyroxEstimateRevisionKey(dirty));
});

test('audit captures never become calibration inputs and repeated backtests leave frozen data untouched', () => {
  const c = context(), history = [race('A', '2026-09-10', 290), race('B', '2026-10-10', 280)];
  const db = freeze({alunos: [], hyrox: {_history: history}, fitness: {}});
  const activities = freeze([run('2026-09-01', 'one'), run('2026-09-05', 'two'), run('2026-10-01', 'three')]);
  const before = JSON.stringify({db, activities}), key = c.estCalibrationKey(db);
  const first = c.estimateBacktest(db, activities, {now: fixedNow});
  const altered = freeze({...db, hyrox: {...db.hyrox, _estimativas: [prediction({T: 90000})]}});
  assert.equal(c.estCalibrationKey(altered), key);
  assert.equal(c.estEstimateKey(altered), c.estEstimateKey(db));
  assert.deepEqual(plain(c.estimateBacktest(altered, activities, {now: fixedNow})), plain(first));
  assert.deepEqual(plain(c.estimateBacktest(db, activities, {now: fixedNow})), plain(first));
  assert.equal(JSON.stringify({db, activities}), before);
});

test('the mounted race card records same-total component changes and guards a late effect after switching profiles', () => {
  const c = context(), db = {alunos: [], hyrox: {_history: [race('A', '2026-09-10', 290)]}};
  const base = c.estimateRace(db.hyrox._history, [], {}, 'Individual Pro', fixedNow);
  let current = base, slot = 0, dependencies = [], queued = [];
  Object.assign(c, {
    IS_PREVIEW: false, CURRENT_ROW: {id: 'first'}, LS_USER: {id: 'first'}, useActs: () => [],
    useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: (runEffect, next) => {
      const prior = dependencies[slot];
      if (!prior || prior.length !== next.length || next.some((value, index) => !Object.is(value, prior[index]))) queued.push(runEffect);
      dependencies[slot++] = next;
    },
    lsGet: () => null, fitnessReport: () => ({ok: false}), estimateRace: () => current,
    estimateBacktest: () => ({n: 0, items: [], mape: 0, bias: 0}),
    hyroxLegOrder: () => [], shortDay: value => value, prettyDay: value => value,
    fmtDelta: value => String(value), pctPt: value => String(value), tempoSec: () => 0,
    EstimateBar: () => null, window: {}
  });
  c.React.useMemo = make => make();
  const start = html.indexOf('function RaceEstimate('), end = html.indexOf('const HYROX_DEBUT_BENCHMARKS', start);
  vm.runInContext(html.slice(start, end), c);
  const save = change => change(db);
  const render = (owner = 'first') => { slot = 0; c.RaceEstimate({db, compact: true, record: save, athleteId: owner}); };
  const flush = () => { const work = queued; queued = []; work.forEach(effect => effect()); };
  render(); flush();
  assert.equal(db.hyrox._estimativas.length, 1);
  render(); flush();
  assert.equal(db.hyrox._estimativas.length, 1);
  current = {...base, R: base.R + 100, S: base.S - 100};
  render(); flush();
  assert.equal(db.hyrox._estimativas.length, 2, 'the effect must notice component changes even with the same total');
  assert.equal(db.hyrox._estimativas[0].T, db.hyrox._estimativas[1].T);
  current = {...base, R: base.R + 200, S: base.S - 200};
  render();
  c.CURRENT_ROW.id = 'second';
  flush();
  assert.equal(db.hyrox._estimativas.length, 2, 'an effect from the previous athlete must not write after navigation');
});

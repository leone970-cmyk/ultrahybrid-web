'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const strategy = require('../hyrox-strategy.js');

const raceAt = '2030-01-02T09:00:00-03:00';
const beforeRace = Date.parse('2030-01-01T18:00:00Z');
const raceStart = Date.parse(raceAt);
const afterRun2 = raceStart + 12 * 60_000;
const afterFinish = raceStart + 2 * 60 * 60_000;
const identity = { athleteId: 'athlete-a', raceId: 'race-a' };
const baselineRuns = [250, 260, 255, 265, 250, 270, 260, 275];
const sum = values => values.reduce((total, value) => total + value, 0);

function input() {
  return {
    ...identity,
    raceAt,
    estimate: { runs: [...baselineRuns], T: 4_000 },
    modelVersion: 'test-v1',
    source: 'historico'
  };
}

function newPlan() {
  return strategy.createPlan(input(), beforeRace);
}

function assertInvalid(operation) {
  assert.throws(operation, error => error instanceof TypeError || error instanceof RangeError);
}

function closeTo(value, expected) {
  assert.ok(
    Number.isFinite(value) && Math.abs(value - expected) < 1e-6,
    'Expected ' + value + ' to be within 1e-6 of ' + expected
  );
}

test('saves eight pre-race splits, their sum, the total, and the origin', () => {
  const source = input();
  const plan = strategy.createPlan(source, beforeRace);

  assert.equal(plan.kind, 'pre-race');
  assert.equal(plan.mode, 'prospective');
  assert.equal(plan.athleteId, identity.athleteId);
  assert.equal(plan.raceId, identity.raceId);
  assert.equal(plan.modelVersion, source.modelVersion);
  assert.equal(plan.source, source.source);
  assert.deepEqual(plan.runs, baselineRuns);
  assert.equal(plan.R, sum(baselineRuns));
  assert.equal(plan.T, 4_000);

  source.estimate.runs[0] = 500;
  assert.deepEqual(plan.runs, baselineRuns);
  assert.equal(Object.isFrozen(plan.runs), true);
  assert.equal(Object.isFrozen(plan), true);
});

test('accepts an estimate without a finish-time prediction', () => {
  const source = input();
  delete source.estimate.T;
  const plan = strategy.createPlan(source, beforeRace);
  assert.equal(plan.T, null);
  const result = strategy.compare(plan, { runs: baselineRuns }, identity, afterFinish);
  assert.equal(result.finishDelta, null);
  assert.equal(result.metrics.count, 8);
});

test('rejects incomplete splits, holes, non-finite values, and nonpositive durations', () => {
  const sparse = [...baselineRuns];
  delete sparse[4];
  const wrongRuns = [
    baselineRuns.slice(0, 7), [...baselineRuns, 260], sparse,
    ...[0, -1, NaN, Infinity].map(value => [value, ...baselineRuns.slice(1)])
  ];
  for (const runs of wrongRuns) {
    const source = input();
    source.estimate.runs = runs;
    assertInvalid(() => strategy.createPlan(source, beforeRace));
  }
});

test('validates identifiers and refuses dates without an explicit time zone', () => {
  for (const badInput of [
    { athleteId: '' }, { raceId: '' }, { raceAt: 'invalid' },
    { raceAt: '2030-01-02T09:00:00' }
  ]) {
    assertInvalid(() => strategy.createPlan({ ...input(), ...badInput }, beforeRace));
  }
});

test('requires a genuine pre-start cutoff and marks later reconstructions as retrospective', () => {
  assertInvalid(() => strategy.createPlan(input(), afterFinish));
  for (const cutoff of [raceStart, afterFinish]) {
    assertInvalid(() => strategy.createPlan({ ...input(), asOf: cutoff }, afterFinish));
  }
  assertInvalid(() => strategy.createPlan({ ...input(), asOf: beforeRace + 1_000 }, beforeRace));

  const replay = strategy.createPlan({ ...input(), asOf: beforeRace }, afterFinish);
  assert.equal(replay.mode, 'retrospective');
  assert.deepEqual(replay.runs, baselineRuns);
});

test('uses training references available at the cutoff in either stored item format', () => {
  const before = new Date(beforeRace - 1_000).toISOString();
  const after = new Date(beforeRace + 1_000).toISOString();
  const source = input();
  source.asOf = beforeRace;
  source.estimate.nowEF = { items: [{ a: { start: before }, ef: 1 }] };
  source.estimate.refEF = { items: [{ start: before }] };
  assert.deepEqual(strategy.createPlan(source, afterFinish).runs, baselineRuns);

  for (const group of ['nowEF', 'refEF']) {
    for (const future of [{ a: { start: after }, ef: 1 }, { start: after }]) {
      const later = structuredClone(source);
      later.estimate[group].items.push(future);
      assertInvalid(() => strategy.createPlan(later, afterFinish));
    }
  }
});

test('retains a zero Roxzone and detects changes to persisted race metadata and station times', () => {
  const source = input();
  source.estimate.target = 'PRO MEN';
  source.estimate.stations = [{ k: 'ski', v: 225 }];
  source.estimate.Z = 0;
  const plan = strategy.createPlan(source, beforeRace);
  const restore = () => JSON.parse(JSON.stringify(plan));
  const actual = { runs: baselineRuns, total: 4_000 };
  assert.equal(plan.Z, 0);
  assert.equal(strategy.compare(restore(), actual, identity, afterFinish).metrics.count, 8);
  const mutations = [
    saved => { saved.raceDate = '2030-01-03'; },
    saved => { saved.category = 'OPEN MEN'; },
    saved => { saved.stations[0].v += 1; },
    saved => { saved.Z += 1; }
  ];
  for (const mutate of mutations) {
    const changed = restore();
    mutate(changed);
    assertInvalid(() => strategy.compare(changed, actual, identity, afterFinish));
  }
});

test('preserves the saved plan and projects exactly six remaining splits from RUN1 and RUN2', () => {
  const plan = newPlan();
  const original = structuredClone(plan);
  // The first two pacing factors, 0.97 and 0.99, imply a 200-second base.
  const observed = [194, 198];
  const revision = strategy.revise(plan, { observedRuns: observed }, afterRun2);

  assert.equal(revision.kind, 'revision');
  assert.equal(revision.observedCount, 2);
  assert.deepEqual(revision.observedRuns, observed);
  assert.equal(revision.runs.length, 8);
  assert.deepEqual(revision.runs.slice(0, 2), observed);
  const projected = revision.runs.slice(2);
  assert.equal(projected.length, 6);
  const expected = [200, 202, 204, 206, 208, 212];
  projected.forEach((value, i) => closeTo(value, expected[i]));
  closeTo(revision.R, sum(revision.runs));
  closeTo(revision.T, plan.T - plan.R + revision.R);

  observed[0] = 900;
  assert.equal(revision.observedRuns[0], 194);
  assert.deepEqual(plan, original);
  assert.equal(Object.isFrozen(revision.runs), true);
  assert.equal(Object.isFrozen(revision.observedRuns), true);
});

test('accepts one completed run and rejects missing, excessive, or impossible observations', () => {
  const plan = newPlan();
  const one = strategy.revise(plan, { observedRuns: [235] }, afterRun2);
  assert.equal(one.observedCount, 1);
  assert.equal(one.runs.slice(1).length, 7);
  for (const observedRuns of [[], [240, 230, 220], [0], [NaN], [240, Infinity]]) {
    assertInvalid(() => strategy.revise(plan, { observedRuns }, afterRun2));
  }

  assertInvalid(() => strategy.revise(plan, { observedRuns: [235] }, beforeRace));
  assertInvalid(() => strategy.revise(plan, { observedRuns: [230, 236] }, raceStart + 465_000));
  assertInvalid(() => strategy.revise(plan, { observedRuns: [235], asOf: afterRun2 + 1_000 }, afterRun2));

  const replay = strategy.revise(plan, { observedRuns: [235], asOf: afterRun2 }, afterFinish);
  assert.equal(replay.mode, 'retrospective');
});

test('compares all eight official splits using forecast minus actual', () => {
  const plan = newPlan();
  const differences = [8, -20, 0, 7, 2, -4, 13, -2];
  const splits = Object.fromEntries(plan.runs.map((forecast, i) => [
    'run_' + (i + 1), { tempo: forecast - differences[i] }
  ]));
  const actual = { splits, total: plan.T - 17 };
  const score = strategy.compare(plan, actual, identity, afterFinish);

  assert.deepEqual(score.rows.map(row => row.run), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(score.rows.map(row => row.delta), differences);
  assert.deepEqual(score.rows.map(row => row.absoluteError), differences.map(Math.abs));
  assert.ok(score.rows.every(row => row.scored));
  assert.equal(score.metrics.count, 8);
  assert.equal(score.metrics.forecastSeconds, sum(plan.runs));
  assert.equal(score.metrics.actualSeconds, sum(plan.runs) - sum(differences));
  assert.equal(score.metrics.delta, sum(differences));
  closeTo(score.metrics.mae, sum(differences.map(Math.abs)) / 8);
  assert.equal(score.finishDelta, 17);
});

test('scores only the six splits that were still unknown at revision time', () => {
  const plan = newPlan();
  const revision = strategy.revise(plan, { observedRuns: [230, 236] }, afterRun2);
  const actualRuns = [...revision.runs];
  actualRuns[2] += 10;
  actualRuns[4] -= 4;
  const result = strategy.compare(
    plan, { runs: actualRuns, total: 3_900 }, { ...identity, revision }, afterFinish
  );
  assert.deepEqual(result.rows.map(row => row.scored), [false, false, true, true, true, true, true, true]);
  assert.equal(result.metrics.count, 6);
  closeTo(result.metrics.forecastSeconds, sum(revision.runs.slice(2)));
  closeTo(result.metrics.actualSeconds, sum(actualRuns.slice(2)));
  closeTo(result.metrics.delta, -6);
  closeTo(result.metrics.mae, 14 / 6);
});

test('rejects mismatched event or athlete, unfinished races, and invalid official splits', () => {
  const plan = newPlan();
  const actual = { runs: [...baselineRuns], total: 4_000 };
  assertInvalid(() => strategy.compare(plan, actual, { ...identity, athleteId: 'athlete-b' }, afterFinish));
  assertInvalid(() => strategy.compare(plan, actual, { ...identity, raceId: 'race-b' }, afterFinish));
  assertInvalid(() => strategy.compare(plan, actual, identity, raceStart + 3_999_000));
  assertInvalid(() => strategy.compare(plan, { ...actual, runs: baselineRuns.slice(1) }, identity, afterFinish));
  assertInvalid(() => strategy.compare(plan, { ...actual, runs: [NaN, ...baselineRuns.slice(1)] }, identity, afterFinish));
});

test('keeps late observations and revisions from a different race out of the score', () => {
  const plan = newPlan();
  const actual = { runs: [...baselineRuns], total: 3_800 };
  const otherPlan = strategy.createPlan({ ...input(), raceId: 'race-b' }, beforeRace);
  const foreignRevision = strategy.revise(otherPlan, { observedRuns: [230] }, afterRun2);
  assertInvalid(() => strategy.compare(
    plan, actual, { ...identity, revision: foreignRevision }, afterFinish
  ));

  const recordedAfterFinish = strategy.revise(plan, { observedRuns: [230] }, raceStart + 3_900_000);
  assertInvalid(() => strategy.compare(
    plan, actual, { ...identity, revision: recordedAfterFinish }, afterFinish
  ));
});

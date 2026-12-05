'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const model = require('../hyrox-team-strategy.js');

function team(format = 'relay', division = 'mixed', pace = 300) {
  return {format, division, comparabilityConfirmed:true,
    members:Array.from({length:format === 'relay' ? 4 : 2}, (_,i) => ({
      userId:'member-'+i,
      performance:{basis:'manual', runPaceSec:pace, stationSeconds:{}}
    }))};
}
const after = {asOf:'2026-12-05', preset:'balanced'};

test('mixed relay uses observed split medians without scaling station times or Roxzone by personal pace or target', () => {
  const slow = model.forecast(team(), after);
  const fast = model.forecast(team('relay','mixed',210), {...after,goalSec:3599});
  assert.equal(slow.ok, true);
  assert.deepEqual(slow.rows.map(r=>r.stationSec), fast.rows.map(r=>r.stationSec));
  assert.equal(slow.totals.roxzoneSec, fast.totals.roxzoneSec);
  assert.equal(slow.totals.finishSec-fast.totals.finishSec, 8*(300-210));
  const noGoal = model.forecast(team('relay','mixed',210), after);
  assert.deepEqual(fast.totals, noGoal.totals);
  assert.ok(slow.rows.every(r=>!r.comparable && r.stationDetails[0].population));
  assert.match(slow.warnings.join(' '), /83 quartetos mistos.+HYROX, Rio de Janeiro, 22\/11\/2026/);
  assert.deepEqual(slow.rows.map(r=>r.stationSec), [283,166,248,251,276,121,247,257]);
  assert.equal(slow.totals.stationSec,1849);
  assert.equal(slow.totals.roxzoneSec,323);
});

test('relay reference works per missing station and never supplies personal running paces or overrides known Roxzone', () => {
  const q = team();
  q.members[0].performance.stationSeconds.ski = 170;
  const some = model.forecast(q, {...after,roxzoneSec:0,transitionSec:12});
  assert.equal(some.rows[0].stationSec,170);
  assert.equal(some.rows[0].stationDetails[0].population,false);
  assert.equal(some.totals.populationStations,7);
  assert.equal(some.totals.roxzoneSec,0);
  assert.equal(some.totals.transitionSec,12);
  assert.equal(some.totals.finishSec, some.totals.runSec + some.totals.stationSec + 12);
  q.members[0].performance.runPaceSec = null;
  const partial = model.forecast(q, {...after,goalSec:3500});
  assert.equal(partial.ok,false);
  assert.equal(partial.totals.finishSec,null);
  assert.equal(partial.goal.budget,null);
  assert.ok(partial.rows.every(r=>Number.isFinite(r.stationSec)));
});

test('relay reference requires mixed relay, enabled population estimates and data available on the forecast date', () => {
  for (const [format, division, options] of [
    ['relay','',{...after}], ['relay','women',after], ['relay','men',after], ['doubles','mixed',after],
    ['relay','mixed',{...after,asOf:'2026-11-22'}]
  ]) {
    const rec = model.forecast(team(format, division), options);
    const quicker = model.forecast(team(format, division, 190), options);
    assert.ok(rec.ok);
    assert.ok(rec.rows[0].stationSec > quicker.rows[0].stationSec);
    assert.doesNotMatch(rec.warnings.join(' '), /medianas de .*quartetos mistos/i);
  }
  const none = model.forecast(team(), {...after,allowPopulation:false});
  assert.equal(none.totals.finishSec,null);
  assert.equal(none.totals.roxzoneSec,null);
  assert.equal(none.totals.populationStations,0);
});

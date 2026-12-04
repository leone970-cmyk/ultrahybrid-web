const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, '../components/hyrox-team-model.js'), 'utf8'), context);
const suggest = team => JSON.parse(JSON.stringify(context.hyroxTeamSuggestions(team)));
const keys = ['ski', 'sled_push', 'sled_pull', 'burpee', 'row', 'farmers', 'lunge', 'wallball'];
const ids = [1, 2, 3, 4].map(n => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`);
function team(format = 'doubles') {
  return { format, comparabilityConfirmed: true, members: ids.slice(0, format === 'relay' ? 4 : 2).map((userId, index) => ({
    userId, displayName: `Pessoa ${index + 1}`,
    performance: { basis: 'individual', runPaceSec: 300 + 10 * index, source: { kind: 'race', category: 'Individual Open Men' }, stationSeconds: Object.fromEntries(keys.map(key => [key, 240 + 120 * index])) }
  })) };
}

test('suggestions require all members and explicit compatibility confirmation', () => {
  const input = team(); delete input.comparabilityConfirmed;
  assert.equal(suggest(input).plans.length, 0);
  assert.match(suggest(input).warnings[0], /categoria, cargas e distâncias/);
  input.comparabilityConfirmed = true; input.members.pop();
  assert.equal(suggest(input).plans.length, 0);
});

test('collective results and incomplete or invalid splits never become personal estimates', () => {
  for (const change of [
    p => { p.basis = 'team'; },
    p => { p.stationSeconds.row = null; },
    p => { delete p.stationSeconds.row; },
    p => { p.stationSeconds.row = 0; },
    p => { p.stationSeconds.row = Infinity; },
    p => { p.stationSeconds.row = '240'; },
    p => { p.runPaceSec = null; },
    p => { p.runPaceSec = 0; }
  ]) { const input = team(); change(input.members[1].performance); assert.equal(suggest(input).plans.length, 0); }
});

test('explicit Open/Pro or division mismatches stay blocked even after confirmation', () => {
  const openPro = team(); openPro.members[1].performance.source.category = 'IndividualPro Men';
  assert.equal(suggest(openPro).plans.length, 0);
  assert.match(suggest(openPro).warnings[0], /Open e Pro/);
  const divisions = team(); divisions.members[1].performance.source.category = 'Open Women';
  assert.equal(suggest(divisions).plans.length, 0);
  assert.match(suggest(divisions).warnings[0], /divisões diferentes/);
});

test('manual or missing categories can use explicit confirmation and retain a warning', () => {
  const input = team();
  for (const member of input.members) { member.performance.basis = 'manual'; member.performance.source = { kind: 'manual', category: '' }; }
  assert.equal(suggest(input).plans.length, 2);
  assert.ok(suggest(input).warnings.some(w => /confirmação manual/.test(w)));
  input.comparabilityConfirmed = false;
  assert.equal(suggest(input).plans.length, 0);
});

test('doubles equal split uses the slower pace for all eight shared kilometres', () => {
  const input = team(), result = suggest(input), equal = result.plans[0];
  assert.equal(equal.strategy.runPaceSec, 310);
  assert.equal(equal.subtotalSec, 8 * 310 + 8 * 300);
  assert.ok(equal.strategy.stations.every(row => row.allocations.every(allocation => allocation.share === 50)));
  assert.equal(equal.strategy.status, 'draft');
  assert.equal(equal.strategy.targetSec, null);
  assert.equal(equal.strategy.roxzoneSec, null);
  assert.equal(equal.strategy.transitionSec, null);
  assert.match(equal.strategy.notes, /Simulação heurística/);
  assert.ok(result.warnings.some(w => /não é uma previsão/.test(w)));
});

test('doubles affinities use inverse full-station times and clamp effort to 25–75%', () => {
  const input = team(), optimized = suggest(input).plans[1];
  assert.deepEqual(optimized.strategy.stations[0].allocations.map(a => a.share), [60, 40]);
  assert.equal(optimized.strategy.stations[0].targetSec, 288);
  assert.equal(optimized.subtotalSec, 8 * 310 + 8 * 288);
  input.members[0].performance.stationSeconds.ski = 30;
  input.members[1].performance.stationSeconds.ski = 600;
  assert.deepEqual(suggest(input).plans[1].strategy.stations[0].allocations.map(a => a.share), [75, 25]);
  input.members[0].performance.stationSeconds.row = 600;
  input.members[1].performance.stationSeconds.row = 30;
  assert.deepEqual(suggest(input).plans[1].strategy.stations[4].allocations.map(a => a.share), [25, 75]);
});

test('relay round-robin assigns two complete blocks to every participant', () => {
  const result = suggest(team('relay'));
  assert.equal(result.plans.length, 2);
  for (const plan of result.plans) {
    const counts = Object.fromEntries(ids.map(id => [id, 0]));
    for (const row of plan.strategy.stations) {
      assert.equal(row.allocations.length, 1);
      assert.equal(row.allocations[0].share, 100);
      counts[row.allocations[0].userId]++;
    }
    assert.deepEqual(Object.values(counts), [2, 2, 2, 2]);
    assert.equal(plan.strategy.runPaceSec, 315);
    assert.equal(plan.strategy.targetSec, null);
    assert.equal(plan.strategy.roxzoneSec, null);
    assert.equal(plan.strategy.transitionSec, null);
  }
  assert.deepEqual(result.plans[0].strategy.stations.map(row => row.allocations[0].userId), [...ids, ...ids]);
});

test('relay optimizer reaches the known optimal balanced assignment and includes each runner twice', () => {
  const input = team('relay');
  const preferred = [0, 2, 1, 3, 0, 2, 3, 1];
  input.members.forEach((member, memberIndex) => { keys.forEach((key, index) => { member.performance.stationSeconds[key] = preferred[index] === memberIndex ? 120 : 600; }); });
  const [roundRobin, optimized] = suggest(input).plans;
  assert.deepEqual(optimized.strategy.stations.map(row => row.allocations[0].userId), preferred.map(i => ids[i]));
  assert.equal(optimized.subtotalSec, 2 * (300 + 310 + 320 + 330) + 8 * 120);
  assert.ok(optimized.subtotalSec < roundRobin.subtotalSec);
});

test('suggestions preserve caller data and do not subtract official penalties or invent fatigue adjustments', () => {
  const input = team(), original = JSON.stringify(input), expected = suggest(input).plans;
  suggest(input);
  assert.equal(JSON.stringify(input), original);
  input.members[0].performance.context = 'Ultramaratona anterior';
  input.members[0].performance.officialTotalSec = 8000;
  input.members[0].performance.penaltySec = 120;
  input.members[0].performance.adjustedTotalSec = 7880;
  assert.deepEqual(suggest(input).plans, expected);
});

test('every generated strategy passes the backend format and current-member validator', async () => {
  const { normalizeStrategy } = await import('../supabase/functions/hyrox-teams/validation.mjs');
  for (const format of ['doubles', 'relay']) {
    const input = team(format);
    for (const plan of suggest(input).plans) {
      const checked = normalizeStrategy(plan.strategy, { format, memberIds: input.members.map(member => member.userId) });
      assert.equal(checked.stations.length, 8);
    }
  }
});

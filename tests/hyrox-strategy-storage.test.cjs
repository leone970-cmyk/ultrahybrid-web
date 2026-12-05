const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const strategy = require("../hyrox-strategy.js");

const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
const start = html.indexOf("function appendRaceStrategy(");
const end = html.indexOf("function RaceEstimate(", start);
assert.ok(start >= 0 && end > start);
const save = vm.runInNewContext("(" + html.slice(start, end).trim() + ")");
const raceAt = "2026-11-21T12:00:00Z";
function sample(id, athleteId) {
  const plan = strategy.createPlan({
    id, raceId: id, athleteId, raceAt, source: "Histórico HYROX", modelVersion: "teste",
    estimate: {runs: Array(8).fill(300), T: 5400, target: "Individual Open"}
  }, Date.parse(raceAt) - 86400000);
  return {id, plan, raceName: "Prova de teste", division: plan.category, revisions: []};
}
test("estratégia preserva o plano, o histórico e os registros antigos da ficha", () => {
  const row = sample("rio", "aluno-a");
  const draft = {hyrox: {_estimativas: [{T: 5100}], _history: [{id: "hist"}]}};
  save(draft, row, "outra-ficha", "plan");
  assert.equal(draft.hyrox._raceStrategies, undefined);
  save(draft, row, "aluno-a", "plan");
  save(draft, structuredClone(row), "aluno-a", "plan");
  assert.equal(draft.hyrox._raceStrategies.length, 1);
  assert.equal(draft.hyrox._estimativas[0].T, 5100);
  assert.equal(draft.hyrox._history[0].id, "hist");
  const other = sample("rio", "aluno-b");
  save(draft, other, "aluno-b", "plan");
  assert.equal(draft.hyrox._raceStrategies[0].plan.athleteId, "aluno-a");
});
test("duas revisões independentes se acumulam, inclusive após um vínculo corrigido", () => {
  const row = sample("sp", "aluno");
  const persisted = structuredClone(row);
  const draft = {hyrox: {_raceStrategies: [persisted]}};
  const review = runs => strategy.revise(row.plan, {observedRuns: runs}, Date.parse(raceAt) + 900000);
  const r1 = review([290]), r2 = review([290, 295]);
  const before = JSON.stringify(persisted.plan);
  save(draft, {...row, resultId: "resultado-a"}, "aluno", "link");
  save(draft, {...row, revisions: [r2]}, "aluno", "revision");
  save(draft, {...row, resultId: "resultado-b"}, "aluno", "link");
  const stale = {...row, revisions: [r1], resultId: "resultado-a"};
  save(draft, stale, "aluno", "revision");
  save(draft, stale, "aluno", "revision");
  assert.equal(persisted.resultId, "resultado-b");
  assert.deepEqual(Array.from(persisted.revisions, r => r.id), [r2.id, r1.id]);
  assert.equal(JSON.stringify(persisted.plan), before);
});

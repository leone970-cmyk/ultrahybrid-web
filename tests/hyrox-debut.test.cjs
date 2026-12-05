'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(process.env.HYROX_DEBUT_HTML || path.join(__dirname, '..', 'index.html'), 'utf8');
const at = Date.parse('2030-06-12T17:00:00Z');
const category = 'Individual Open';
const db = () => ({ alunos: [{ id: 'profile-b' }], hyrox: {}, fitness: {} });
const clone = value => JSON.parse(JSON.stringify(value));
const day = d => new Date(d).toISOString().slice(0, 10);
const stations = ['ski', 'sled_push', 'sled_pull', 'burpee', 'row', 'farmers', 'lunge', 'wallball'];

function section(begin, end) {
  const start = source.indexOf(begin);
  const finish = source.indexOf(end, start + begin.length);
  assert.ok(start >= 0 && finish > start, begin);
  return source.slice(start, finish);
}
function context(extra = {}) {
  class Clock extends Date { static now() { return at; } }
  const c = vm.createContext({
    Date: Clock, localDay: (date = at) => day(date), raceClock: sec => String(Math.round(sec)),
    tempoSec: text => String(text || '').split(':').reduce((n, part) => n * 60 + Number(part), 0),
    trainKind: (_, name) => /corrida/i.test(name) ? 'run' : 'other',
    ESTACOES: stations.map(id => ({ id, nome: id })),
    hyroxLegOrder: () => stations.map(id => ({ id, label: id })),
    IS_PREVIEW: false, CURRENT_ROW: { id: 'profile-b' }, LS_USER: { id: 'viewer-a' }, ...extra
  });
  for (const [start, end] of [
    ['function legTime(', 'function legPlace('],
    ['function planTrainings(', 'function allTrainings('],
    ['function riegel(', 'function fitnessRuns('],
    ['function estActivityFinished(', 'function fitnessReport('],
    ['const HX_REF=', 'function fitnessSame('],
    ['const EST=', 'function RaceEstimate('],
    ['function RaceEstimate(', 'async function bpAdmin(']
  ]) vm.runInContext(section(start, end), c);
  return c;
}
function checkPlan(plan) {
  assert.equal(plan.ok, true);
  assert.equal(plan.target, category);
  assert.equal(plan.conf, 'baixa');
  assert.ok(Number.isFinite(plan.sigma) && plan.sigma > 0);
  assert.equal(plan.runs.length, 8);
  assert.equal(plan.stations.length, 8);
  assert.deepEqual(Array.from(plan.stations, station => station.k), stations);
  assert.ok(plan.runs.every(sec => sec > 0 && Number.isFinite(sec)));
  assert.ok(Math.abs(plan.runs.reduce((a, b) => a + b, 0) - plan.R) < 1e-7);
  assert.ok(Math.abs(plan.stations.reduce((a, b) => a + b.v, 0) - plan.S) < 1e-7);
  assert.ok(Math.abs(plan.R + plan.S + plan.Z - plan.T) < 1e-7);
}
function mark(c) { return c.debutRunMark('5,0', '25:00', '2030-06-11', at); }
function mirror(c, profile, atDay, computedAt) {
  profile.fitness = { ...profile.fitness, modelVersion: vm.runInContext('EST.modelVersion', c),
    at: atDay, computedAt, sourceKey: c.estCalibrationKey(profile), pred: { '10k': 3100 } };
}

test('builds an individual debut strategy from a real run, keeping assumed stations separate from recorded ones', () => {
  const c = context(), profile = db();
  profile.hyrox._debutRun = mark(c);
  profile.hyrox.row = { tempo: 219 };
  const before = clone(profile);
  const plan = c.hyroxDebutReference(profile, null, category, at);
  checkPlan(plan);
  assert.match(plan.source, /Marca de corrida informada.*5 km/);
  const row = plan.stations.find(s => s.k === 'row');
  assert.deepEqual(clone(row), { k: 'row', v: 219, src: 'seu registro' });
  assert.ok(plan.stations.filter(s => s.k !== 'row').every(s => s.src === 'referência'));
  assert.deepEqual(clone(profile), before);
  assert.deepEqual(profile.hyrox._history, undefined);
  assert.equal(c.hyroxDebutReference(profile, null, 'Duplas Open', at), null);
});

test('accepts eligible local training before the profile fallback, rejects invalid, old and future run marks', () => {
  const c = context(), profile = db();
  profile.hyrox._debutRun = mark(c);
  const local = c.hyroxFromTraining({ ok: true, pred: { '10k': { t: 2980 } }, conf: 'média' }, profile, category);
  const plan = c.hyroxDebutReference(profile, local, category, at);
  checkPlan(plan);
  assert.match(plan.source, /Treinos de corrida/);
  assert.equal(plan.T, local.T);
  for (const [km, time, date] of [[0,'25:00','2030-06-01'],[5,'25:60','2030-06-11'],[5,'00:00','2030-06-11'],
    [5,'25:00','2030-02-30'],[5,'25:00','2030-01-01'],[5,'25:00','2030-06-13']]) {
    assert.equal(c.debutRunMark(km, time, date, at), null);
  }
  profile.hyrox._debutRun = c.debutRunMark(5, '25:00', '2030-06-12', at);
  assert.equal(c.hyroxDebutReference(profile, null, category, at - 1000), null);
  checkPlan(c.hyroxDebutReference(profile, null, category, at));
  assert.equal(c.hyroxDebutReference(db(), null, category, at), null);
});

test('uses only a fresh profile snapshot known at the cutoff, including timestamped same-day snapshots', () => {
  const c = context(), profile = db();
  mirror(c, profile, '2030-06-11');
  const plan = c.hyroxDebutReference(profile, null, category, at);
  checkPlan(plan);
  assert.match(plan.source, /sincronizada na ficha/);
  for (const invalid of [
    { at: '2030-06-12' }, { at: '2030-06-13' }, { at: '2029-12-30' },
    { sourceKey: 'outdated' }, { populationKey: 'old-population' }, { modelVersion: 'old' }, { pred: { '10k': 0 } },
    { at: '2030-06-12', computedAt: new Date(at + 1).toISOString() }
  ]) {
    assert.equal(c.hyroxDebutReference({ ...profile, fitness: { ...profile.fitness, ...invalid } }, null, category, at), null);
  }
  mirror(c, profile, '2030-06-12', new Date(at - 1).toISOString());
  checkPlan(c.hyroxDebutReference(profile, null, category, at));
});

test('uses a completed profile running session without heart rate; excludes incomplete sessions, same-day dates and excluded calibration', () => {
  const c = context(), profile = db();
  Object.assign(profile, { semanas: { 'profile-b': [{id:'w'}] }, dias: { w: [{ id: 'd' }] },
    sessoes: { d: [{ id: 's', nome: 'Corrida' }] }, done: { ss_done_s: true },
    notes: { ss_reg_s: JSON.stringify({ at: '2030-06-11', tempo: '24:00', distancia: '5' }) } });
  const trained = c.hyroxDebutReference(profile, null, category, at);
  checkPlan(trained);
  assert.match(trained.source, /Corrida concluída/);
  profile.done.ss_done_s = false;
  assert.equal(c.hyroxDebutReference(profile, null, category, at), null);
  profile.fitness.cal = { results: [{ d: 5000, t: 1400, date: '2030-06-12' }, { d: 5000, t: 1300, date: '2030-06-10', excludeFromEstimate: true }] };
  assert.equal(c.hyroxDebutReference(profile, null, category, at), null);
  profile.fitness.cal.results.push({ d: 10000, t: 3000, date: '2030-06-08' });
  const calibrated = c.hyroxDebutReference(profile, null, category, at);
  checkPlan(calibrated);
  assert.match(calibrated.source, /registrada na ficha/);
});

function screen(c, firstProps) {
  const states = [];
  let cursor = 0, raw = [], saved = [];
  c.React = { Fragment: 'fragment', createElement: (type, props, ...children) => {
    const node = { type, props: props || {}, children: children.flat(Infinity) }; raw.push(node); return node;
  } };
  c.useState = initial => { const i = cursor++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial;
    return [states[i], value => { states[i] = value; }]; };
  c.useEffect = fn => fn();
  c.registrarEstimativa = (_, __, snapshot) => saved.push(snapshot);
  let props = firstProps;
  function render(change) { if (change) props = { ...props, ...change }; cursor = 0; raw = []; c.HyroxDebutEstimate(props); return raw; }
  return { render, saved, text: () => raw.flatMap(node => node.children.filter(value => typeof value === 'string')).join(' ') };
}

test('full and compact cards show debut estimates and a first action; manual marks save to the chosen profile, and splits stay predictions', () => {
  const c = context(), profile = db(), panels = [];
  const update = change => change(profile);
  const ui = screen(c, { db: profile, category, categories: [category], owner:'profile-b', record:update, autoRecord:update,
    onMore: () => {}, renderPanels: (estimate, label) => panels.push([estimate, label]) });
  let nodes = ui.render({ compact: true });
  assert.match(ui.text(), /Informar uma marca de corrida/);
  assert.doesNotMatch(ui.text(), /16 etapas/);
  nodes = ui.render({ compact: false });
  assert.match(ui.text(), /Calcular com esta marca/);
  nodes.find(n => n.type === 'input' && n.props.placeholder === '25:00').props.onChange({ target: { value: '25:00' } });
  ui.render().find(n => n.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.equal(profile.hyrox._debutRun.t, 1500);
  ui.render();
  assert.match(ui.text(), /RUN 8/);
  assert.match(ui.text(), /confiança baixa/);
  assert.equal(panels.length, 1);
  assert.match(panels[0][1], /Marca de corrida informada/);
  assert.equal(ui.saved.at(-1).runs.length, 8);
  assert.equal(profile.hyrox._history, undefined);
  ui.render({ compact: true });
  assert.match(ui.text(), /Corridas.*Estações.*Roxzone/);
  assert.equal(panels.length, 1);
  c.CURRENT_ROW.id = 'other';
  const other = db();
  ui.render({ db: other, owner: 'other', compact: false, record: change => change(other), autoRecord:null });
  assert.equal(other.hyrox._debutRun, undefined);
  assert.doesNotMatch(ui.text(), /RUN 8/);
});

function raceCard(c, profile, division, compact, extras = {}) {
  const captures = { training: [], history: [], log: [], nodes: [] };
  c.React = {
    Fragment: 'fragment', useMemo: fn => fn(),
    createElement(type, props, ...children) {
      const node = { type, props: props || {}, children: children.flat(Infinity) };
      captures.nodes.push(node);
      return node;
    }
  };
  c.useState = value => [typeof value === 'function' ? value() : value, () => {}];
  c.useEffect = fn => fn();
  c.useActs = () => [{ id:'viewer-training', sport:'Run', start:'2030-06-09T12:00:00Z', moving:1800, distance:5000 }];
  c.lsGet = () => { throw new Error('Coach preferences were read'); };
  c.fitnessReport = activities => { captures.training.push(...activities); return {ok:false}; };
  c.estimateBacktest = () => ({ n:0 });
  c.estimateRace = (rows, acts) => { captures.history.push({rows,acts}); return { ok:false }; };
  c.registrarEstimativa = (...args) => captures.log.push(args);
  c.estMapDivision = () => division;
  profile.nextChallenge = { name:'Próxima prova', type:'HYROX', division };
  const view = c.RaceEstimate({ db:profile, athleteId:'profile-b', compact, record:() => {},
    saveStrategy: () => {}, ...extras });
  return { ...captures, view };
}

test('the individual race card excludes other viewers’ runs and collective results, and passes the personal estimate to both panels', () => {
  const c = context(), profile = db();
  profile.hyrox._history = [{ id:'team-only', category:'Duplas Open', date:'2030-06-01', total:4200 }];
  mirror(c, profile, '2030-06-11');
  c.window = { HYROXStrategy:{}, HyroxStrategyPanel:'snapshot-panel', HyroxGoalPanel:'goal-panel' };
  const rendered = raceCard(c, profile, category, false);
  assert.equal(rendered.training.length, 0);
  assert.equal(rendered.history.length, 1);
  assert.equal(rendered.history[0].rows.length, 0);
  assert.equal(rendered.history[0].acts.length, 0);
  assert.equal(rendered.view.type, c.HyroxDebutEstimate);
  const props = rendered.view.props;
  const estimates = [];
  const ui = screen(c, { ...props, renderPanels(estimate, label) { estimates.push(estimate); return props.renderPanels(estimate, label); } });
  const nodes = ui.render();
  checkPlan(estimates[0]);
  assert.match(estimates[0].source, /sincronizada/);
  for (const type of ['goal-panel','snapshot-panel']) {
    assert.equal(nodes.find(node => node.type === type).props.estimate, estimates[0]);
  }
});

test('team categories open the selected planner and never record an individual time, including navigation from the compact card', () => {
  for (const [division, format, label, compact] of [
    ['Duplas Pro','doubles','Simular a dupla',false], ['Revezamento','relay','Simular o quarteto',true]
  ]) {
    const c = context(), events = [], ready = new Set();
    c.CustomEvent = class { constructor(type, options) { this.type = type; this.detail = options.detail; } };
    c.window = { setTimeout: () => 1, clearTimeout: () => {}, addEventListener: (name, fn) => ready.add(fn),
      removeEventListener: (name, fn) => ready.delete(fn), dispatchEvent: ev => events.push([ev.type, ev.detail.format]) };
    let opened = 0;
    const rendered = raceCard(c, db(), division, compact, { onMore() { opened++; } });
    assert.equal(rendered.log.length, 0);
    assert.equal(rendered.history.length, 0);
    assert.ok(rendered.nodes.some(node => node.type === 'select' && node.props.value === division));
    const button = rendered.nodes.find(node => node.type === 'button' && node.children.includes(label));
    assert.ok(button);
    button.props.onClick();
    assert.equal(opened, compact ? 1 : 0);
    if (compact) {
      assert.equal(events.length, 0);
      assert.equal(ready.size, 1);
      for (const fn of ready) fn();
      assert.equal(ready.size, 0);
    }
    assert.deepEqual(events, [['uh:open-hyrox-planner',format]]);
  }
});

test('debut distinguishes own runs from a missing or stale coach summary', () => {
  const c=context(), profile=db();
  const ui=screen(c,{db:profile,category,categories:[category],compact:false,owner:'profile-b',renderPanels:()=>null});
  ui.render();
  assert.match(ui.text(), /Ainda falta uma referência/);
  assert.match(ui.text(), /calculado na conta do atleta/);
  assert.match(ui.text(), /Calcular com esta marca/);
  profile.fitness={pred:{'10k':2800}};
  ui.render();
  assert.match(ui.text(), /salva precisa ser atualizada/);
  c.LS_USER.id='profile-b';
  ui.render();
  assert.match(ui.text(), /Sincronize suas corridas/);
  assert.doesNotMatch(ui.text(), /calculado na conta do atleta/);
});

test('a missing personal prediction shows contextual Rio medians without recording a predicted time', () => {
  for (const compact of [true,false]) {
    for (const viewer of ['profile-b','coach']) {
      const c=context(), profile=db();
      c.LS_USER.id=viewer;
      const original=clone(profile);
      const ui=screen(c,{db:profile,category,categories:[category],compact,owner:'profile-b',
        onMore:()=>{},autoRecord:()=>{throw Error('Benchmarks must never be written to the profile');},renderPanels:()=>null});
      const nodes=ui.render();
      assert.match(ui.text(),/Referência da categoria · Open/);
      for(const value of ['Feminino','Masculino','1:37:17','1:28:03']) assert.ok(ui.text().includes(value));
      assert.ok(ui.text().includes(compact?'Informar uma marca':'Calcular com esta marca'));
      assert.equal(nodes.filter(n=>n.type==='a' && new URL(n.props.href).hostname==='results.hyrox.com').length,2);
      assert.deepEqual(ui.saved,[]);
      assert.deepEqual(clone(profile),original);
      assert.equal(c.debutCategoryContext('Revezamento',null),null);
    }
  }
});

test('division benchmarks follow an explicitly declared race class and give way to a personal debut prediction', () => {
  const c=context(), profile=db();
  const ui=screen(c,{db:profile,category:'Individual Pro',categories:['Individual Pro'],compact:false,owner:'profile-b',
    challenge:{type:'HYROX',division:'Individual Pro Women'},renderPanels:()=>null});
  ui.render();
  assert.match(ui.text(),/Referência da categoria · Pro/);
  assert.match(ui.text(),/1:31:47/);
  assert.doesNotMatch(ui.text(),/1:25:33|1:37:17/);
  ui.render({challenge:{type:'HYROX',division:'Individual Pro'}});
  assert.match(ui.text(),/1:31:47/);
  assert.match(ui.text(),/1:25:33/);
  profile.hyrox._debutRun=mark(c);
  ui.render();
  assert.match(ui.text(),/RUN 8/);
  assert.doesNotMatch(ui.text(),/Referência da categoria/);
});

test('a dated prior 10 km forecast supports a separate debut simulation without adding an athlete or team prediction', () => {
  for (const compact of [true,false]) {
    for (const viewer of ['profile-b','coach']) {
      const c=context(), profile=db();
      c.LS_USER.id=viewer;
      profile.fitness={at:'2030-06-10',pred:{'10k':3255}};
      const before=clone(profile);
      const prior=c.debutPreviousSummary(profile,category,at);
      assert.equal(prior.day,'2030-06-10');
      assert.equal(prior.ten,3255);
      assert.ok(prior.model.T>0);
      assert.equal(c.hyroxDebutReference(profile,null,category,at),null);
      assert.equal(c.debutPreviousSummary(profile,'Revezamento',at),null);
      const ui=screen(c,{db:profile,category,categories:[category],compact,owner:'profile-b',
        onMore:()=>{},autoRecord:()=>{throw Error('Archived scenarios must not be saved');},renderPanels:()=>null});
      ui.render();
      assert.match(ui.text(),/Simulação com o último resumo disponível/);
      assert.match(ui.text(),/10\/06\/2030/);
      assert.match(ui.text(),/3255/); // The shared test clock formatter displays seconds.
      assert.match(ui.text(),new RegExp(c.raceClock(prior.model.T)));
      assert.match(ui.text(),/Referência da categoria/);
      assert.deepEqual(ui.saved,[]);
      assert.deepEqual(clone(profile),before);
      profile.hyrox._debutRun=mark(c);
      ui.render();
      assert.doesNotMatch(ui.text(),/último resumo disponível/);
    }
  }
});

test('archived simulation validates provenance, dates, pace and exclusions before offering a personal time', () => {
  const c=context(), profile=db();
  const f={at:'2030-06-10',pred:{'10k':3255}};
  const fallback=overrides=>c.debutPreviousSummary({...profile,fitness:{...f,...overrides}},category,at);
  for(const change of [{at:null},{at:'2030-02-31'},{at:'2030-06-13'},
    {at:'2028-01-01'},{computedAt:'bad'},{computedAt:'2030-06-13T01:00:00Z'},
    {computedAt:'2030-06-01T01:00:00Z'},{pred:{'10k':-1}},{pred:{'10k':'3000'}},
    {excludeFromEstimate:true},{cal:{excludeFromEstimate:true}}]) {
    const result=fallback(change);
    assert.ok(result.reason,JSON.stringify(change));
    assert.equal(result.model,undefined);
  }
  assert.ok(fallback({at:'2030-06-12',computedAt:'2030-06-12T15:00:00Z'}).model);
  for(const change of [{at:'2030-06-12'},{sourceKey:'different-inputs'},
    {cal:{sourceKey:'different-inputs'}},{populationKey:'obsolete'}]) {
    const simulated=fallback(change);
    assert.ok(simulated.model && simulated.note,JSON.stringify(change));
  }
  const sourceKey=c.estCalibrationKey(profile);
  assert.ok(fallback({at:'2030-01-10',sourceKey}).model);
  assert.equal(fallback({sourceKey:'outdated'}).ten,3255);
  profile.hyrox._history=[{id:'excluded',category,date:'2030-05-01',excludeFromEstimate:true}];
  assert.match(fallback({}).reason,/excluídos/);
  assert.match(fallback({sourceKey}).reason,/mudaram/);
  assert.equal(fallback({sourceKey}).ten,undefined);
  profile.hyrox._history=[];
  assert.match(fallback({cal:{results:[{id:'drop',excludeFromEstimate:true}]}}).reason,/excluídos/);
});

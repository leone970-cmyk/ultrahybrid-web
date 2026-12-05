'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const here = path.join(__dirname, '..');
const indexPath = process.env.ULTRAHYBRID_TEST_INDEX ||
  [path.join(here, 'index.html'), path.join(here, '..', 'strategy-patch', 'base-index.html')].find(p => fs.existsSync(p));
let html = fs.readFileSync(indexPath, 'utf8');
const from = html.indexOf('function UltraRacePace('), to = html.indexOf('function HyroxTab(', from);
assert.ok(from >= 0 && to > from);

function renderScenario(category, history = []) {
  let hookIndex = 0;
  const eventFormats = [], estimates = [], state = [];
  const db = { alunos: [{ nome: 'Ana' }], hyrox: { _history: history, _plan: { category, shares: { ski: 65 }, partner: 'Bia' } } };
  const ctx = vm.createContext({
    React: { createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat(Infinity) }), useMemo:fn=>fn() },
    useState(initial) {
      const index = hookIndex++;
      if (!(index in state)) state[index] = initial;
      return [state[index], next => { state[index] = typeof next === 'function' ? next(state[index]) : next; }];
    },
    useActs: () => [], IS_PREVIEW: true,
    lsGet:()=>null, localDay: date=>date.toISOString().slice(0,10),
    estPreRaceInputs:(db,activities)=>({db,activities}),fitnessReport:()=>({ok:false}),
    RaceEstimate: function RaceEstimate() {},
    estKind: label => /^Individual /.test(label) ? 'solo' : 'team',
    ESTACOES: [{ id: 'ski', nome: 'SkiErg' }], DUO_AMOUNT: { ski: [1000, 'm'] },
    estimateRace: (races, acts, data, selected) => { estimates.push(selected); assert.ok(races.every(row => /^Individual /.test(row.category))); return { ok: false, reason: 'Sem referência.' }; }
  });
  const helpersFrom=html.indexOf('function useRaceForecastInputs('), helpersTo=html.indexOf('function RaceEstimate(', helpersFrom);
  assert.ok(helpersFrom>=0 && helpersTo>helpersFrom);
  vm.runInContext(html.slice(helpersFrom,helpersTo),ctx);
  vm.runInContext(html.slice(from, to), ctx);
  const mount = () => {
    hookIndex = 0;
    return ctx.UltraRacePace({
      db, update: fn => fn(db), onTeamPlan: format => eventFormats.push(format), athleteId: 'athlete-b', coach: true
    });
  };
  return { mount, db, eventFormats, estimates };
}
function nodes(root) {
  if (!root || typeof root !== 'object') return [];
  return [root, ...root.children.flatMap(nodes)];
}
function text(root) {
  if (typeof root === 'string') return root;
  if (!root || !root.children) return '';
  return root.children.map(text).join(' ');
}

test('Revezamento routes to four profiles without running the individual estimator or showing doubles shares', () => {
  const ui = renderScenario('Revezamento');
  const tree = ui.mount();
  const list = nodes(tree);
  list.find(el => el.tag === 'button' && text(el).includes('quatro perfis')).props.onClick();
  assert.deepEqual(ui.eventFormats, ['relay']);
  assert.deepEqual(ui.estimates, []);
  assert.ok(list.some(el => el.tag === 'select'));
  assert.ok(!list.some(el => el.props.type === 'range'));
  assert.doesNotMatch(text(tree), /Parceiro\(a\)|Divisão na dupla|ESTIMATIVA HOJE/);
});

test('Duplas keep manual allocation and route to the two-profile planner', () => {
  for (const category of ['Duplas Open', 'Duplas Pro']) {
    const ui = renderScenario(category);
    const tree = ui.mount(), list = nodes(tree);
    list.find(el => el.tag === 'button' && text(el).includes('dois perfis')).props.onClick();
    assert.deepEqual(ui.eventFormats, ['doubles']);
    assert.deepEqual(ui.estimates, []);
    const slider = list.find(el => el.props.type === 'range');
    assert.equal(slider.props.value, 65);
    slider.props.onChange({ target: { value: '40' } });
    nodes(ui.mount()).find(el => el.tag === 'button' && text(el).includes('Guardar divisão')).props.onClick();
    assert.equal(ui.db.hyrox._plan.shares.ski, 40);
    assert.equal(ui.db.hyrox._plan.partner, 'Bia');
    assert.equal(ui.db.hyrox._plan.category, category);
  }
});

test('Pace routes debutants to the same athlete estimate as Meu Hyrox and can switch back to a team plan', () => {
  const ui = renderScenario('Individual Open', [{category:'Duplas Open',total:3900}]);
  const first = ui.mount();
  assert.deepEqual(ui.estimates, ['Individual Open']);
  const debut = nodes(first).find(node => node.tag.name === 'RaceEstimate');
  assert.equal(debut.props.selectedCategory,'Individual Open');
  assert.equal(debut.props.athleteId,'athlete-b');
  assert.equal(debut.props.db,ui.db);
  assert.equal(debut.props.coach,true);
  assert.equal(typeof debut.props.saveStrategy,'function');
  assert.doesNotMatch(text(first),/16 etapas|Importe um resultado/);
  debut.props.onCategoryChange('Revezamento');
  const relay = ui.mount();
  assert.match(text(relay), /quatro perfis/);
  assert.deepEqual(ui.estimates, ['Individual Open']);
  nodes(relay).find(el => el.tag === 'select').props.onChange({ target: { value: 'Individual Pro' } });
  const newDebut = nodes(ui.mount()).find(node => node.tag.name === 'RaceEstimate');
  assert.equal(newDebut.props.selectedCategory,'Individual Pro');
  assert.deepEqual(ui.estimates, ['Individual Open', 'Individual Pro']);
  assert.match(html, /React\.createElement\(UltraRacePace,\{db:m,update:I,athleteId:i\|\|\(s\?"preview":null\),coach:C,onTeamPlan:format=>window\.dispatchEvent\(new CustomEvent\("uh:open-hyrox-planner",\{detail:\{format\}\}\)\)\}\)/);
});

test('Pace mounts the actual shared card with Strava runs, or the category reference and manual form without them', () => {
  for (const hasRuns of [true,false]) {
    const stage = renderScenario('Individual Pro');
    const props = nodes(stage.mount()).find(node => node.tag.name === 'RaceEstimate').props;
    const activities = hasRuns ? [{ distance: 5000, moving: 1300 }] : [];
    const stationIds = ['ski','sled_push','sled_pull','burpee','row','farmers','lunge','wallball'];
    const model = {target:'Individual Pro',T:4000,R:2100,S:1600,Z:300,sigma:650,
      runs: Array(8).fill(262.5),stations:stationIds.map(k=>({k,v:200}))};
    const ctx = vm.createContext({
      React: { createElement:(tag,props,...children)=>({tag,props:props||{},children:children.flat(Infinity)}), Fragment:Symbol('Fragment'), useMemo:fn=>fn() },
      useState:arg=>[typeof arg==='function'?arg():arg,()=>{}],useEffect:()=>{},
      IS_PREVIEW:false,CURRENT_ROW:{id:'athlete-b'},LS_USER:{id:'athlete-b'},window:{},
      useActs:()=>activities,estPreRaceInputs:(db,acts)=>({db,activities:acts}), estKind:s=>/^Individual /.test(s)?'solo':'team',
      localDay:()=> '2030-06-12', lsGet:()=> null, estEstimateKey:()=>1,
      fitnessReport:(acts)=>({ok:!!acts.length,runs:acts.length,stravaRuns:acts.length}),
      hxRunLearn:()=>({n:0}),hyroxFromTraining:()=>model,estimateRace:()=>({ok:false}),estimateBacktest:()=>null,
      estFitnessFresh:()=>false, planTrainings:()=>[],raceClock:t=>String(Math.round(t)),
      hyroxLegOrder:()=>stationIds.map(id=>({id,label:id})), EST:{modelVersion:'test'},
      ESTACOES:stationIds.map(id=>({id})), HX_RUNS:Array.from({length:8},(_,index)=>'run_'+(index+1))
    });
    // The debut card also checks eligible archived runs when no current forecast is available.
    vm.runInContext(html.slice(html.indexOf('function fitnessRuns('),html.indexOf('function fitnessCity(')),ctx);
    vm.runInContext(html.slice(html.indexOf('function estActivityFinished('),html.indexOf('function estPreRaceInputs(')),ctx);
    // The shared card captures its audit snapshot; load the same pure helpers as the application.
    vm.runInContext(html.slice(html.indexOf('function hxStations('),html.indexOf('function estKind(')),ctx);
    vm.runInContext(html.slice(html.indexOf('function estCacheHash('),html.indexOf('function estCalibrationKey(')),ctx);
    vm.runInContext(html.slice(html.indexOf('function hyroxDebutReference('),html.indexOf('async function bpAdmin(')),ctx);
    const route = ctx.RaceEstimate(props);
    assert.equal(route.tag,ctx.HyroxDebutEstimate);
    assert.equal(route.props.category,'Individual Pro');
    const tree = ctx.HyroxDebutEstimate(route.props);
    const content = text(tree);
    assert.doesNotMatch(content,/16 etapas|Importe um resultado/);
    if (hasRuns) {
      assert.match(content,/1 corrida do Strava/);
      assert.match(content,/RUN 8/);
    } else {
      assert.match(content,/Referência da categoria/);
      assert.match(content,/Calcular com esta marca/);
    }
  }
});

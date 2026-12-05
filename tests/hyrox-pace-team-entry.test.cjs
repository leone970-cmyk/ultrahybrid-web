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
if (!html.includes('function UltraRacePace({db:e,update:a,onTeamPlan})')) html = require('../apply-pace.cjs').applyPace(html);
const from = html.indexOf('function UltraRacePace('), to = html.indexOf('function HyroxTab(', from);
assert.ok(from >= 0 && to > from);

function renderScenario(category) {
  let hookIndex = 0;
  const eventFormats = [], estimates = [], state = [];
  const db = { alunos: [{ nome: 'Ana' }], hyrox: { _history: [], _plan: { category, shares: { ski: 65 }, partner: 'Bia' } } };
  const ctx = vm.createContext({
    React: { createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat(Infinity) }) },
    useState(initial) {
      const index = hookIndex++;
      if (!(index in state)) state[index] = initial;
      return [state[index], next => { state[index] = typeof next === 'function' ? next(state[index]) : next; }];
    },
    useActs: () => [], IS_PREVIEW: true,
    ESTACOES: [{ id: 'ski', nome: 'SkiErg' }], DUO_AMOUNT: { ski: [1000, 'm'] },
    estimateRace: (races, acts, data, selected) => { estimates.push(selected); return { ok: false, reason: 'Sem referência.' }; }
  });
  vm.runInContext(html.slice(from, to), ctx);
  const mount = () => {
    hookIndex = 0;
    return ctx.UltraRacePace({
      db, update: fn => fn(db), onTeamPlan: format => eventFormats.push(format)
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

test('Even with no race history, a user can switch between the classic individual calculator and a team plan', () => {
  const ui = renderScenario('Individual Open');
  const first = ui.mount();
  assert.deepEqual(ui.estimates, ['Individual Open']);
  assert.match(text(first), /Sem referência/);
  const choose = (tree, value) => nodes(tree).find(el => el.tag === 'select').props.onChange({ target: { value } });
  choose(first, 'Revezamento');
  const relay = ui.mount();
  assert.match(text(relay), /quatro perfis/);
  assert.deepEqual(ui.estimates, ['Individual Open']);
  choose(relay, 'Individual Pro');
  assert.match(text(ui.mount()), /Sem referência/);
  assert.deepEqual(ui.estimates, ['Individual Open', 'Individual Pro']);
  assert.match(html, /React\.createElement\(UltraRacePace,\{db:m,update:I,onTeamPlan:format=>window\.dispatchEvent\(new CustomEvent\("uh:open-hyrox-planner",\{detail:\{format\}\}\)\)\}\)/);
});

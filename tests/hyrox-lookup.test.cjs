const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const start = html.indexOf('// UltraHybrid HYROX integration:');
const end = html.indexOf('// End UltraHybrid HYROX integration.', start);
assert.ok(start > 0 && end > start, 'HYROX integration block must be present');
const source = html.slice(start, end);
const ORDER = [
  ['run_1', 'Run 1'], ['ski', 'SkiErg'], ['run_2', 'Run 2'], ['sled_push', 'Sled Push'],
  ['run_3', 'Run 3'], ['sled_pull', 'Sled Pull'], ['run_4', 'Run 4'], ['burpee', 'Burpee Broad Jump'],
  ['run_5', 'Run 5'], ['row', 'Row'], ['run_6', 'Run 6'], ['farmers', 'Farmers Carry'],
  ['run_7', 'Run 7'], ['lunge', 'Sandbag Lunges'], ['run_8', 'Run 8'], ['wallball', 'Wall Balls']
];
const officialURL = 'https://results.hyrox.com/season-9/?content=detail&event=H_TEST&idp=OTHER_ATHLETE';
const status = { providers: [{ id: 'hyresult', label: 'HYRESULT', configured: true, supports: ['name', 'url'] }] };
const flush = () => new Promise(resolve => setImmediate(resolve));
function raceClock(seconds) {
  const value = Math.round(Math.abs(seconds));
  const hours = Math.floor(value / 3600), minutes = Math.floor(value % 3600 / 60), remainder = value % 60;
  return (hours ? hours + ':' + String(minutes).padStart(2, '0') : String(minutes).padStart(2, '0')) + ':' + String(remainder).padStart(2, '0');
}
function context(overrides = {}) {
  const scope = vm.createContext({
    URL, Date, HX_ORDER: ORDER, IS_PREVIEW: false,
    localDay: () => '2026-12-05', prettyDay: value => value, shortDay: value => value,
    clockSec: value => String(value).replace(/[.,]\d+$/, '').split(':').map(Number).reduce((sum, part) => sum * 60 + part, 0),
    raceClock, secClock: raceClock, fmtDelta: seconds => (seconds < 0 ? '−' : seconds > 0 ? '+' : '') + raceClock(seconds),
    setTimeout, clearTimeout, ...overrides
  });
  vm.runInContext(source, scope);
  return scope;
}
function sample(extra = {}) {
  return {
    legs: Object.fromEntries([...ORDER.map(([key]) => [key, '04:00']), ['roxzone', '06:00']]),
    total: '1:11:00', event: 'HYROX Test Event', date: '2026-10-17', category: 'Individual Pro',
    athlete: 'Other Public Athlete', rank: 37, agRank: 8, ageGroup: '30-34',
    sourceId: 'hyrox:9:H_TEST:OTHER_ATHLETE', sourceUrl: officialURL, provider: 'hyresult',
    dataSourceUrl: 'https://www.hyresult.com/result/OTHER_ATHLETE', notes: [], ...extra
  };
}
function match(extra = {}) {
  return { id: 'hyresult:OTHER_ATHLETE', name: 'Other Public Athlete', event: 'HYROX Test Event',
    category: 'Individual Pro', date: '2026-10-17', reference: 'signed-other-athlete', eligible: true,
    sourceId: 'hyrox:9:H_TEST:OTHER_ATHLETE', sourceUrl: officialURL, resultId: 'OTHER_ATHLETE', sourceSeason: 9, ...extra };
}
function ownRecord(extra = {}) {
  return { id: 'my-race', name: 'My saved race', date: '2026-10-16', category: 'Individual Pro', total: 4200,
    splits: Object.fromEntries([...ORDER.map(([key]) => [key, { tempo: 240 }]), ['roxzone', { tempo: 360 }]]), ...extra };
}
function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value); Object.values(value).forEach(freeze);
  }
  return value;
}
function nodes(node) {
  return node && typeof node === 'object' ? [node, ...(node.children || []).flatMap(nodes)] : [];
}
function textOf(node) {
  if (node == null || node === false) return '';
  if (typeof node !== 'object') return String(node);
  return (node.children || []).map(textOf).join(' ');
}
function renderHarness(respond, options = {}) {
  let index = 0, slots = [], effects = [], tree, generation = 1, contextKey = 'my-profile', mounted = true;
  let history = options.history || [];
  const calls = [];
  const useState = initial => { const slot = index++; if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial; return [slots[slot], value => { slots[slot] = typeof value === 'function' ? value(slots[slot]) : value; }]; };
  const useRef = initial => { const slot = index++; if (!(slot in slots)) slots[slot] = { current: initial }; return slots[slot]; };
  const useEffect = (callback, dependencies) => {
    const slot = index++, previous = slots[slot];
    if (!previous || !dependencies || dependencies.some((value, i) => value !== previous.dependencies[i])) effects.push(() => {
      previous?.cleanup?.(); slots[slot] = { dependencies, cleanup: callback() };
    });
  };
  const useMemo = (factory, dependencies) => {
    const slot = index++, previous = slots[slot];
    if (!previous || !dependencies || dependencies.some((value, i) => value !== previous.dependencies[i])) slots[slot] = { dependencies, value: factory() };
    return slots[slot].value;
  };
  const scope = context({
    ctxNow: () => ({ gen: generation, uid: 'account-' + generation }), ctxOk: session => session.gen === generation,
    useState, useRef, useEffect, useMemo,
    React: { Fragment: 'fragment', useState, useRef, useEffect, useMemo,
      createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(value => value !== null && value !== false && value !== undefined) }) },
    client: { functions: { invoke: async (name, input) => {
      assert.equal(name, 'hyrox-results');
      calls.push(input.body);
      const response = await respond(input.body, calls);
      return response?.error ? response : { data: response || {} };
    } } }
  });
  assert.equal(typeof scope.HyroxAthleteLookup, 'function', 'standalone athlete lookup must exist');
  const render = () => {
    index = 0;
    tree = scope.HyroxAthleteLookup({ history, contextKey,
      onSave: () => { throw new Error('Public lookup must never save a result'); },
      onOpenSaved: () => { throw new Error('Public lookup must not navigate to saved results'); } });
    const pending = effects; effects = []; pending.forEach(run => run());
    return tree;
  };
  return {
    scope, calls, render, all: () => nodes(tree), text: () => textOf(tree),
    invalidateAccount: () => { generation++; },
    switchProfile: (key, nextHistory = history) => { contextKey = key; history = nextHistory; },
    unmount: () => { if (mounted) { mounted = false; slots.forEach(value => value?.cleanup?.()); } }
  };
}
async function settle(harness, rounds = 3) {
  for (let i = 0; i < rounds; i++) { harness.render(); await flush(); }
  harness.render();
}
async function open(harness) {
  const tree = harness.render(); harness.render();
  assert.equal(tree.type, 'details');
  const target = { open: true }; tree.props.onToggle({ target, currentTarget: target });
  await settle(harness);
}
function input(harness) {
  const result = harness.all().find(node => node.type === 'input' && node.props.placeholder === 'Nome de qualquer atleta ou link oficial');
  assert.ok(result, 'lookup name/link input must be visible');
  return result;
}
function setQuery(harness, value) { input(harness).props.onChange({ target: { value } }); harness.render(); }
function submit(harness) {
  const form = harness.all().find(node => node.type === 'form');
  assert.ok(form, 'lookup search form must be visible');
  return form.props.onSubmit({ preventDefault() {} });
}
function viewTimes(harness) {
  const button = harness.all().find(node => node.type === 'button' && textOf(node) === 'Ver tempos');
  assert.ok(button, 'matching public result must have a Ver tempos button');
  return button;
}
function panel(harness) { return harness.all().find(node => node.props['aria-label'] === 'Resultado público do atleta'); }
function comparisonSelect(harness) {
  return harness.all().find(node => node.type === 'select' && node.props['aria-label'] === 'Comparar com resultado do meu histórico');
}
async function searchAndView(harness, query = 'Other Public Athlete') {
  setQuery(harness, query); submit(harness); await settle(harness);
  const pending = viewTimes(harness).props.onClick();
  await pending; await settle(harness);
  assert.ok(panel(harness), 'public result panel must open');
}
function responder(result = sample(), matches = [match()]) {
  return body => body.action === 'status' ? status : body.action === 'search' ? { provider: 'hyresult', items: matches } : { result };
}

test('public lookup opens lazily, searches another athlete and shows remote detail without saving', async () => {
  const history = freeze([ownRecord()]), before = JSON.stringify(history);
  const harness = renderHarness(responder(), { history });
  harness.render(); harness.render();
  assert.equal(harness.calls.length, 0);
  assert.match(harness.text(), /Consultar atletas HYROX/);
  await open(harness);
  assert.deepEqual(harness.calls.map(call => call.action), ['status']);
  assert.equal(input(harness).props.value, '');
  await searchAndView(harness);
  assert.deepEqual(harness.calls.map(call => call.action), ['status', 'search', 'detail']);
  assert.equal(harness.calls[1].name, 'Other Public Athlete');
  assert.equal(harness.calls[1].provider, 'auto');
  assert.equal(harness.calls[2].provider, 'hyresult');
  assert.equal(harness.calls[2].reference, 'signed-other-athlete');
  const resultPanel = panel(harness);
  assert.match(textOf(resultPanel), /Other Public Athlete/);
  assert.match(textOf(resultPanel), /1:11:00/);
  assert.match(textOf(resultPanel), /\b37\b/);
  assert.match(textOf(resultPanel), /Individual Pro/);
  for (const [, label] of [...ORDER, ['roxzone', 'Roxzone']]) assert.ok(textOf(resultPanel).includes(label), 'published split label ' + label);
  assert.ok(nodes(resultPanel).filter(node => node.type === 'input' || node.type === 'textarea').every(node => node.props.readOnly || node.props.disabled), 'public times must not be editable');
  assert.ok(!harness.all().some(node => node.type === 'button' && /salvar|importar|abrir no histórico/i.test(textOf(node))));
  assert.equal(JSON.stringify(history), before);
  harness.unmount();
});

test('a matching saved result still opens remote detail in public lookup', async () => {
  const history = freeze([ownRecord({ sourceId: sample().sourceId, sourceUrl: officialURL,
    dataSourceUrl: sample().dataSourceUrl, total: 9999 })]);
  const harness = renderHarness(responder(sample({ total: '1:11:00' })), { history });
  await open(harness); await searchAndView(harness);
  assert.equal(harness.calls.filter(call => call.action === 'detail').length, 1);
  assert.match(textOf(panel(harness)), /1:11:00/);
  assert.ok(!harness.all().some(node => node.type === 'button' && textOf(node) === 'Abrir no histórico'));
  assert.equal(history[0].total, 9999);
  harness.unmount();
});

test('comparison uses consulted minus own time and preserves valid zero', () => {
  const c = context();
  assert.equal(typeof c.hyroxLookupComparison, 'function');
  const remote = c.hyroxImportDraft(sample({ total: '1:10:00', legs: { ...sample().legs, run_1: '05:00', ski: '03:00', roxzone: '00:00' } }), true);
  const own = freeze(ownRecord({ splits: { ...ownRecord().splits, roxzone: { tempo: 0 } } }));
  const comparison = c.hyroxLookupComparison(remote, own);
  assert.equal(comparison.comparable, true);
  assert.equal(comparison.rows.length, 18);
  const row = key => comparison.rows.find(item => item.key === key);
  assert.equal(row('total').label, 'Tempo total oficial');
  assert.equal(row('total').delta, 0);
  assert.equal(row('run_1').athleteSeconds, 300); assert.equal(row('run_1').ownSeconds, 240); assert.equal(row('run_1').delta, 60);
  assert.equal(row('ski').delta, -60);
  assert.equal(row('roxzone').athleteSeconds, 0); assert.equal(row('roxzone').ownSeconds, 0); assert.equal(row('roxzone').delta, 0);
});

test('missing published rank, total and splits stay unknown in the public view', async () => {
  const missing = sample({ rank: null, agRank: null, field: null, total: '', legs: { run_1: '00:00' } });
  const c = context(), draft = c.hyroxImportDraft(missing, true);
  const compared = c.hyroxLookupComparison(draft, ownRecord());
  assert.equal(draft.rank, ''); assert.equal(draft.agRank, ''); assert.equal(draft.total, '');
  for (const key of ['total', 'ski', 'roxzone']) {
    const row = compared.rows.find(item => item.key === key);
    assert.equal(row.athleteSeconds, null); assert.equal(row.delta, null);
  }
  assert.equal(compared.rows.find(item => item.key === 'run_1').athleteSeconds, 0);
  const harness = renderHarness(responder(missing));
  await open(harness); await searchAndView(harness);
  const shown = textOf(panel(harness));
  assert.match(shown, /Não informado/);
  assert.match(shown, /00:00/);
  assert.doesNotMatch(shown, /(?:#|posição|colocação)\s*0\b/i);
  assert.ok(!harness.all().some(node => node.type === 'button' && /preencher|salvar|importar/i.test(textOf(node))), 'partial public result remains read-only');
  harness.unmount();
});

test('comparison requires a known matching category and offers only compatible history records', async () => {
  const c = context(), remote = c.hyroxImportDraft(sample(), true);
  for (const record of [ownRecord({ category: 'Duplas Open' }), ownRecord({ category: '' }), null]) {
    const compared = c.hyroxLookupComparison(remote, record);
    assert.equal(compared.comparable, false);
    assert.ok(compared.rows.every(row => row.ownSeconds === null && row.delta === null));
  }
  const noCategory = c.hyroxImportDraft(sample({ category: '' }), true);
  assert.equal(c.hyroxLookupComparison(noCategory, ownRecord({ category: '' })).comparable, false);
  const history = freeze([ownRecord(), ownRecord({ id: 'duo', name: 'Incompatible doubles race', category: 'Duplas Open' })]);
  const harness = renderHarness(responder(), { history });
  await open(harness); await searchAndView(harness);
  const select = comparisonSelect(harness);
  assert.ok(select);
  assert.match(textOf(select), /My saved race/);
  assert.doesNotMatch(textOf(select), /Incompatible doubles race/);
  harness.unmount();
});

test('selected comparison renders positive, negative and zero differences', async () => {
  const remote = sample({ total: '1:10:00', legs: { ...sample().legs, run_1: '05:00', ski: '03:00', roxzone: '00:00' } });
  const history = freeze([ownRecord({ splits: { ...ownRecord().splits, roxzone: { tempo: 0 } } })]);
  const harness = renderHarness(responder(remote), { history });
  await open(harness); await searchAndView(harness);
  let select = comparisonSelect(harness);
  const option = nodes(select).find(node => node.type === 'option' && textOf(node).includes('My saved race'));
  assert.ok(option);
  select.props.onChange({ target: { value: option.props.value } }); await settle(harness);
  const shown = textOf(panel(harness));
  assert.match(shown, /\+01:00/);
  assert.match(shown, /−01:00/);
  assert.match(shown, /00:00/);
  assert.equal(history[0].total, 4200);
  harness.unmount();
});

test('duplicate search clicks issue one request and account change discards a late response', async () => {
  let finish, searches = 0;
  const harness = renderHarness(body => {
    if (body.action === 'status') return status;
    searches++;
    return new Promise(resolve => { finish = resolve; });
  });
  await open(harness); setQuery(harness, 'Another Athlete');
  submit(harness); submit(harness);
  assert.equal(searches, 1);
  harness.invalidateAccount(); harness.render(); harness.render();
  finish({ provider: 'hyresult', items: [match({ name: 'STALE PUBLIC SEARCH' })] });
  await settle(harness);
  assert.doesNotMatch(harness.text(), /STALE PUBLIC SEARCH/);
  assert.equal(panel(harness), undefined);
  harness.unmount();
});

test('duplicate detail clicks issue one request and a changed profile cannot receive its late result', async () => {
  let finish, details = 0;
  const harness = renderHarness(body => {
    if (body.action === 'status') return status;
    if (body.action === 'search') return { provider: 'hyresult', items: [match()] };
    details++;
    return new Promise(resolve => { finish = resolve; });
  });
  await open(harness); setQuery(harness, 'Other Public Athlete'); submit(harness); await settle(harness);
  const button = viewTimes(harness);
  button.props.onClick(); button.props.onClick();
  assert.equal(details, 1);
  harness.switchProfile('new-profile'); await settle(harness);
  finish({ result: sample({ athlete: 'STALE PUBLIC DETAIL' }) }); await settle(harness);
  assert.equal(panel(harness), undefined);
  assert.doesNotMatch(harness.text(), /STALE PUBLIC DETAIL/);
  assert.equal(input(harness).props.value, '');
  assert.ok(!harness.all().some(node => node.type === 'button' && textOf(node) === 'Ver tempos'));
  harness.unmount();
});

test('profile change clears an already opened result and optional comparison selection', async () => {
  const history = freeze([ownRecord()]);
  const harness = renderHarness(responder(), { history });
  await open(harness); await searchAndView(harness);
  const select = comparisonSelect(harness), option = nodes(select).find(node => node.type === 'option' && textOf(node).includes('My saved race'));
  select.props.onChange({ target: { value: option.props.value } }); harness.render();
  harness.switchProfile('next-profile', history); await settle(harness);
  assert.equal(input(harness).props.value, '');
  assert.equal(panel(harness), undefined);
  assert.ok(!harness.all().some(node => node.type === 'button' && textOf(node) === 'Ver tempos'));
  await searchAndView(harness);
  assert.equal(comparisonSelect(harness).props.value, '');
  harness.unmount();
});

test('official result URLs route to HYRESULT and unsupported URLs never trigger a search', async () => {
  const harness = renderHarness(responder());
  await open(harness); await searchAndView(harness, officialURL);
  const search = harness.calls.find(call => call.action === 'search');
  assert.equal(search.provider, 'hyresult'); assert.equal(search.url, officialURL); assert.equal(search.name, undefined);
  for (const value of ['https://example.org/result', 'https://user@results.hyrox.com/season-9/', 'https://results.hyrox.com.evil.test/']) {
    setQuery(harness, value); submit(harness); await settle(harness);
  }
  assert.equal(harness.calls.filter(call => call.action === 'search').length, 1);
  assert.ok(harness.calls.every(call => call.provider !== 'apify'));
  harness.unmount();
});

test('a direct-source error stays visible and does not fall back to Apify', async () => {
  const harness = renderHarness(body => body.action === 'status' ? { providers: [...status.providers, { id: 'apify', label: 'Apify', configured: true }] } :
    { error: { context: { json: async () => ({ error: 'Fonte pública indisponível neste momento.' }) } } });
  await open(harness); setQuery(harness, 'Other Public Athlete'); submit(harness); await settle(harness);
  assert.equal(harness.calls.filter(call => call.action === 'search').length, 1);
  assert.equal(harness.calls.find(call => call.action === 'search').provider, 'auto');
  assert.ok(harness.calls.every(call => call.provider !== 'apify'));
  assert.match(harness.text(), /Fonte pública indisponível neste momento/);
  assert.equal(panel(harness), undefined);
  harness.unmount();
});

test('account change clears an already viewed result and comparison even when the profile key is unchanged', async () => {
  const history = freeze([ownRecord()]);
  const harness = renderHarness(responder(), { history });
  await open(harness); await searchAndView(harness);
  const select = comparisonSelect(harness), option = nodes(select).find(node => node.type === 'option' && textOf(node).includes('My saved race'));
  select.props.onChange({ target: { value: option.props.value } }); harness.render();
  harness.invalidateAccount(); await settle(harness);
  assert.equal(input(harness).props.value, '');
  assert.equal(panel(harness), undefined);
  assert.ok(!harness.all().some(node => node.type === 'button' && textOf(node) === 'Ver tempos'));
  await searchAndView(harness);
  assert.equal(comparisonSelect(harness).props.value, '');
  harness.unmount();
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const start = html.indexOf('// UltraHybrid HYROX integration:');
const end = html.indexOf('// End UltraHybrid HYROX integration.', start);
assert.ok(start > 0 && end > start);
const source = html.slice(start, end);
const ORDER = [
  ['run_1', 'Run 1'], ['ski', 'SkiErg'], ['run_2', 'Run 2'], ['sled_push', 'Sled Push'],
  ['run_3', 'Run 3'], ['sled_pull', 'Sled Pull'], ['run_4', 'Run 4'], ['burpee', 'Burpee Broad Jump'],
  ['run_5', 'Run 5'], ['row', 'Row'], ['run_6', 'Run 6'], ['farmers', 'Farmers Carry'],
  ['run_7', 'Run 7'], ['lunge', 'Sandbag Lunges'], ['run_8', 'Run 8'], ['wallball', 'Wall Balls']
];
function context(overrides = {}) {
  const scope = vm.createContext({
    URL, Date, HX_ORDER: ORDER, IS_PREVIEW: false,
    localDay: () => '2026-12-04',
    clockSec: value => String(value).replace(/[.,]\d+$/, '').split(':').map(Number).reduce((sum, part) => sum * 60 + part, 0),
    ...overrides
  });
  vm.runInContext(source, scope);
  return scope;
}
const officialURL = 'https://results.hyrox.com/season-9/?content=detail&event=H_TEST&idp=ATHLETE1';
function sample(extra = {}) {
  return {
    legs: Object.fromEntries([...ORDER.map(([key]) => [key, '04:00']), ['roxzone', '06:00']]),
    total: '1:11:00', event: 'HYROX São Paulo', date: '2026-10-17', category: 'Individual Pro',
    ageGroup: '30-34', rank: 5, agRank: 2, sourceId: 'hyrox:9:H_TEST:ATHLETE1',
    sourceUrl: officialURL, provider: 'apify', athlete: 'Leone William', division: 'HYROX PRO',
    penalties: '+01:00', bonuses: '', notes: [], ...extra
  };
}

test('routes official links as URLs and names as names; rejects foreign or credential-bearing URLs', () => {
  const c = context();
  assert.equal(c.hyroxSearchQuery('Leone William').name, 'Leone William');
  assert.equal(c.hyroxSearchQuery(officialURL).url, officialURL);
  assert.match(c.hyroxSearchQuery('results.hyrox.com/season-9/?event=R&idp=P').url, /^https:\/\//);
  for (const value of ['http://results.hyrox.com/season-9/', 'https://results.hyrox.com.evil.test/', 'https://user@results.hyrox.com/', 'https://example.org/']) {
    assert.throws(() => c.hyroxSearchQuery(value), /link HTTPS/);
  }
});

test('preserves absent source fields and station aliases without inventing Roxzone, date, or total', () => {
  const c = context(), row = sample({ date: '', total: '' });
  delete row.legs.roxzone;
  row.legs.lunges = row.legs.lunge; delete row.legs.lunge;
  row.legs.wallballs = row.legs.wallball; delete row.legs.wallball;
  const draft = c.hyroxImportDraft(row, true);
  assert.equal(draft.date, ''); assert.equal(draft.total, ''); assert.equal(draft.legs.roxzone, '');
  assert.equal(draft.legs.lunge, '04:00'); assert.equal(draft.legs.wallball, '04:00');
});

test('requires the published final time for an API import and preserves penalties separately', () => {
  const c = context();
  assert.throws(() => c.hyroxImportRecord(c.hyroxImportDraft(sample({ total: '' }), true), []), /tempo final publicado/);
  const record = c.hyroxImportRecord(c.hyroxImportDraft(sample(), true), []);
  assert.equal(record.total, 4260); // Official total, rather than the 4200-second sum of the splits.
  assert.equal(record.penalties, '+01:00'); assert.equal(record.sourceTotal, '1:11:00');
  assert.equal(record.sourceId, 'hyrox:9:H_TEST:ATHLETE1'); assert.equal(record.athlete, 'Leone William');
});

test('official links choose the direct source even when the name-search provider was Apify', () => {
  const c = context();
  assert.equal(c.hyroxQueryProvider('apify', c.hyroxSearchQuery(officialURL)), 'hyresult');
  assert.equal(c.hyroxQueryProvider('auto', c.hyroxSearchQuery(officialURL)), 'hyresult');
  assert.equal(c.hyroxQueryProvider('hyresult', { name: 'Leone William' }), 'auto');
  assert.equal(c.hyroxQueryProvider('apify', { name: 'Leone William' }), 'apify');
});

test('direct imports preserve verified penalty analysis and provenance without subtracting from splits', () => {
  const c = context();
  const draft = c.hyroxImportDraft(sample({ total: '1:10:47', officialTotalSeconds: 4247, penaltySeconds: 180,
    analysisTotalSeconds: 9999, provider: 'hyresult', dataSourceUrl: 'https://www.hyresult.com/result/LR3MS4JI420A62',
    raceContext: 'Ultramaratona na semana anterior; relato do atleta.' }), true);
  const record = c.hyroxImportRecord(draft, []);
  assert.equal(record.total, 4247);
  assert.equal(record.officialTotalSeconds, 4247);
  assert.equal(record.penaltySeconds, 180);
  assert.equal(record.analysisTotalSeconds, 4067);
  assert.equal(record.splits.run_4.tempo, 240);
  assert.equal(record.penaltyOrigin, 'source');
  assert.match(record.source, /HYRESULT/);
  assert.equal(record.dataSourceUrl, 'https://www.hyresult.com/result/LR3MS4JI420A62');
  assert.match(record.raceContext, /Ultramaratona/);
});

test('unknown or malformed penalties do not become zero or create an analytical time', () => {
  const c = context();
  for (const penaltySeconds of [undefined, null, '180', -1, 5000]) {
    const draft = c.hyroxImportDraft(sample({ penaltySeconds, dataSourceUrl: 'https://www.hyresult.com.evil.test/result/ATHLETE' }), true);
    const record = c.hyroxImportRecord(draft, []);
    assert.equal(record.analysisTotalSeconds, undefined);
    assert.equal(record.dataSourceUrl, undefined);
  }
  assert.equal(c.hyroxPenaltySummary({ total: 4247, penaltySeconds: 0 }).analysis, 4247);
});

test('keeps legacy pasted-text total calculation and optional missing Roxzone', () => {
  const c = context(), row = sample({ total: '' }); delete row.legs.roxzone;
  const record = c.hyroxImportRecord(c.hyroxImportDraft(row, false), []);
  assert.equal(record.total, 3840); assert.equal(record.splits.roxzone, undefined);
  assert.equal(record.sourceId, undefined);
});

test('deduplicates official identity across providers and navigation URL variants', () => {
  const c = context(), row = sample(), draft = c.hyroxImportDraft(row, true);
  const history = [{ sourceId: 'another-provider-id', sourceUrl: officialURL + '&lang=FR&pid=list' }];
  assert.throws(() => c.hyroxImportRecord(draft, history), /já está no seu histórico/);
  assert.equal(c.hyroxSameResult(history[0], { sourceUrl: officialURL.replace('H_TEST', 'H_OTHER') }), false);
  assert.equal(c.hyroxSameResult({ sourceUrl: officialURL.replace('/?', '/index.php?') }, { sourceUrl: officialURL }), true, 'index.php navigation alias does not duplicate a legacy import');
});

test('requires all 16 stages and a real past calendar date; invalid clock values cannot silently become times', () => {
  const c = context(), missing = sample(); delete missing.legs.ski;
  assert.throws(() => c.hyroxImportRecord(c.hyroxImportDraft(missing, true), []), /SkiErg/);
  assert.throws(() => c.hyroxImportRecord(c.hyroxImportDraft(sample({ date: '2026-02-31' }), true), []), /data da prova/);
  assert.throws(() => c.hyroxImportRecord(c.hyroxImportDraft(sample({ date: '2027-01-01' }), true), []), /data da prova/);
  const malformed = sample(); malformed.legs.run_1 = '03:99';
  assert.throws(() => c.hyroxImportRecord(c.hyroxImportDraft(malformed, true), []), /Run 1/);
});

test('sends only the supported action and search inputs to the authenticated Edge Function', async () => {
  const calls = [];
  const c = context({ client: { functions: { invoke: async (...args) => { calls.push(args); return { data: { items: [] }, error: null }; } } } });
  await c.hyroxResultsRequest('search', { provider: 'auto', name: 'Leone William' });
  assert.equal(calls.length, 1); assert.equal(calls[0][0], 'hyrox-results');
  assert.equal(calls[0][1].body.action, 'search'); assert.equal(calls[0][1].body.name, 'Leone William');
  assert.equal(calls[0][1].body.token, undefined);
});

test('shows backend configuration errors and prevents network calls in preview mode', async () => {
  const c = context({ client: { functions: { invoke: async () => ({ error: { context: { json: async () => ({ error: 'Apify ainda não configurado.' }) } } }) } } });
  await assert.rejects(c.hyroxResultsRequest('search', { name: 'Leone William' }), /Apify ainda não configurado/);
  let calls = 0;
  const preview = context({ IS_PREVIEW: true, client: { functions: { invoke: async () => { calls++; return { data: {} }; } } } });
  await assert.rejects(preview.hyroxResultsRequest('search', { name: 'Leone William' }), /Entre na sua conta/);
  assert.equal(calls, 0);
});

function renderHarness(invoke, options = {}) {
  let slot = 0, slots = [], effects = [], tree, generation = 1, mounted = true;
  let profileName = options.athleteName || '', contextKey = 'owner1';
  const c = context({
    ctxNow: () => ({ gen: generation }), ctxOk: ctx => ctx.gen === generation,
    raceClock: seconds => String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0'),
    setTimeout, parseHyroxText: options.parseHyroxText,
    client: { functions: { invoke } },
    React: { createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity).filter(value => value !== null && value !== false && value !== undefined) }) },
    useState: initial => { const index = slot++; if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial; return [slots[index], value => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }]; },
    useRef: initial => { const index = slot++; if (!(index in slots)) slots[index] = { current: initial }; return slots[index]; },
    useEffect: (callback, deps) => { const index = slot++, previous = slots[index]; if (!previous || deps.some((value, i) => value !== previous.deps[i])) { effects.push(() => { previous?.cleanup?.(); slots[index] = { deps, cleanup: callback() }; }); } }
  });
  const render = () => { slot = 0; tree = c.HyroxImport({ onSave: options.onSave || (() => {}), onOpenSaved: options.onOpenSaved, athleteName: profileName, history: options.history || [], contextKey }); const pending = effects; effects = []; pending.forEach(fn => fn()); return tree; };
  const all = node => typeof node === 'object' && node ? [node, ...node.children.flatMap(all)] : [];
  return { render, all: () => all(tree), invalidate: () => { generation++; }, switchProfile: (name, key) => { generation++; profileName = name; contextKey = key; }, unmount: () => { if (mounted) { mounted = false; slots.forEach(value => value?.cleanup?.()); } } };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
test('opening import searches the profile name automatically once and leaves result saving explicit', async () => {
  const calls = []; let saves = 0;
  const harness = renderHarness(async (name, input) => {
    calls.push(input.body);
    return { data: input.body.action === 'status' ? { providers: [{ id: 'hyresult', label: 'HYRESULT', supports: ['name', 'url'], configured: true }] } : { provider: 'hyresult', items: [{ id: 'match', name: input.body.name, event: 'Example', reference: 'signed' }] } };
  }, { athleteName: 'Leone William', onSave: () => { saves++; } });
  let tree = harness.render(); harness.render(); assert.equal(calls.length, 0);
  const target = { open: true }; tree.props.onToggle({ target, currentTarget: target });
  harness.render(); await flush(); harness.render(); await flush(); harness.render();
  const searches = () => calls.filter(call => call.action === 'search');
  assert.equal(searches().length, 1); assert.equal(searches()[0].name, 'Leone William'); assert.equal(searches()[0].provider, 'auto');
  harness.render(); await flush(); harness.render(); assert.equal(searches().length, 1);
  assert.equal(saves, 0);
  const input = harness.all().find(node => node.type === 'input' && /Leone William/.test(node.props.placeholder || ''));
  input.props.onChange({ target: { value: 'Another Athlete' } }); harness.render();
  harness.all().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} }); await flush(); harness.render();
  assert.equal(searches().length, 2); assert.equal(searches()[1].name, 'Another Athlete');
  harness.unmount();
});

test('profile changes clear a pending search and start the new profile without showing old results', async () => {
  let finishOld; const searched = [];
  const harness = renderHarness(async (name, input) => {
    if (input.body.action === 'status') return { data: { providers: [{ id: 'hyresult', label: 'HYRESULT', supports: ['name', 'url'], configured: true }] } };
    searched.push(input.body.name);
    if (input.body.name === 'Old Athlete') return new Promise(resolve => { finishOld = resolve; });
    return { data: { provider: 'hyresult', items: [{ id: 'new', name: 'New Athlete', reference: 'new-signed' }] } };
  }, { athleteName: 'Old Athlete' });
  const tree = harness.render(), target = { open: true }; tree.props.onToggle({ target, currentTarget: target });
  harness.render(); await flush(); harness.render(); await flush(); harness.render();
  assert.deepEqual(searched, ['Old Athlete']);
  harness.switchProfile('New Athlete', 'owner2'); harness.render(); harness.render(); await flush(); harness.render(); await flush(); harness.render();
  finishOld({ data: { provider: 'hyresult', items: [{ id: 'old', name: 'OLD PRIVATE RESPONSE', reference: 'old-signed' }] } });
  await flush(); harness.render();
  assert.deepEqual(searched, ['Old Athlete', 'New Athlete']);
  assert.ok(!harness.all().some(node => node.children.includes('OLD PRIVATE RESPONSE')));
  harness.unmount();
});

test('a result already in history opens directly without importing or reading it again', async () => {
  const record = { id: 'local', name: 'Saved race', sourceId: 'hyrox:9:H_TEST:ATHLETE1', sourceUrl: officialURL, total: 4260, date: '2026-10-17', category: 'Individual Pro' };
  const opened = [], calls = [];
  const harness = renderHarness(async (name, input) => {
    calls.push(input.body.action);
    return { data: input.body.action === 'status' ? { providers: [{ id: 'hyresult', label: 'HYRESULT', supports: ['name', 'url'], configured: true }] } : { provider: 'hyresult', items: [{ id: 'hyresult:ATHLETE1', resultId: 'ATHLETE1', sourceSeason: 9, name: 'Leone William', event: 'Saved race', reference: 'signed' }] } };
  }, { athleteName: 'Leone William', history: [record], onOpenSaved: value => opened.push(value), onSave: () => { throw new Error('Must not reimport'); } });
  const tree = harness.render(), target = { open: true }; tree.props.onToggle({ target, currentTarget: target });
  harness.render(); await flush(); harness.render(); await flush(); harness.render();
  const found = harness.all().filter(node => node.type === 'button' && node.children.includes('Abrir no histórico')).at(-1);
  await found.props.onClick(); harness.render();
  assert.equal(opened.length, 1); assert.equal(opened[0], record); assert.equal(calls.includes('detail'), false);
  harness.unmount();
});
test('loads provider status only when opened, blocks duplicate search clicks, and discards results after account changes', async () => {
  let completeSearch, searches = 0, statuses = 0;
  const harness = renderHarness(async (name, input) => {
    if (input.body.action === 'status') { statuses++; return { data: { providers: [{ id: 'apify', label: 'Apify', configured: true }] } }; }
    searches++; return new Promise(resolve => { completeSearch = resolve; });
  });
  let tree = harness.render(); assert.equal(statuses, 0);
  const target = { open: true }; tree.props.onToggle({ target, currentTarget: target });
  harness.render(); await flush(); harness.render(); assert.equal(statuses, 1);
  const input = harness.all().find(node => node.type === 'input' && /Leone William/.test(node.props.placeholder || ''));
  input.props.onChange({ target: { value: 'Leone William' } }); harness.render();
  const form = harness.all().find(node => node.type === 'form');
  form.props.onSubmit({ preventDefault() {} }); form.props.onSubmit({ preventDefault() {} });
  assert.equal(searches, 1);
  harness.invalidate(); completeSearch({ data: { provider: 'apify', items: [{ id: 'wrong-session', name: 'STALE NAME', reference: {} }] } });
  await flush(); harness.render();
  assert.equal(harness.all().some(node => node.children.includes('STALE NAME')), false);
  harness.unmount();
});

function pastedResult(harness) {
  harness.render();
  harness.all().find(node => node.type === 'button' && node.children.includes('Colar texto')).props.onClick();
  harness.render();
  harness.all().find(node => node.type === 'textarea').props.onChange({ target: { value: 'Texto completo do resultado para conferência' } });
  harness.render();
  return harness.all().find(node => node.type === 'button' && node.children.includes('Ler resultado'));
}
const feedback = harness => harness.all().find(node => /\bhx-feedback\b/.test(node.props.className || ''));
const saveButton = harness => harness.all().find(node => node.type === 'button' && node.children.includes('Salvar no histórico e abrir'));

test('acknowledges reading and adds to history only after the save callback completes', async () => {
  let parses = 0, saves = 0, completeSave;
  const harness = renderHarness(async () => ({ data: {} }), {
    parseHyroxText: () => { parses++; return sample({ found: 18 }); },
    onSave: () => { saves++; return new Promise(resolve => { completeSave = resolve; }); }
  });
  const read = pastedResult(harness);
  const reading = read.props.onClick(); read.props.onClick();
  harness.render();
  assert.match(feedback(harness).props.className, /progress/);
  assert.equal(parses, 0);
  await reading; harness.render();
  assert.equal(parses, 1);
  assert.match(feedback(harness).props.className, /success/);
  const button = saveButton(harness), saving = button.props.onClick(); button.props.onClick();
  harness.render();
  assert.equal(saves, 1);
  assert.match(feedback(harness).props.className, /progress/);
  assert.equal(harness.all().some(node => node.props.className === 'hx-review'), true);
  completeSave(); await saving; harness.render();
  assert.match(feedback(harness).props.className, /success/);
  assert.equal(harness.all().some(node => node.props.className === 'hx-review'), false);
  harness.unmount();
});

test('a rejected save retains the draft and exposes an alert so the user can retry', async () => {
  const harness = renderHarness(async () => ({ data: {} }), {
    parseHyroxText: () => sample({ found: 18 }),
    onSave: async () => { throw new Error('Não foi possível adicionar agora.'); }
  });
  await pastedResult(harness).props.onClick(); harness.render();
  await saveButton(harness).props.onClick(); harness.render();
  assert.equal(feedback(harness).props.role, 'alert');
  assert.match(feedback(harness).props.className, /error/);
  assert.equal(harness.all().some(node => node.props.className === 'hx-review'), true);
  assert.equal(saveButton(harness).props.disabled, false);
  harness.unmount();
});

test('pending text reads cannot expose results after an account change and known duplicates cannot be added again', async () => {
  let parses = 0;
  const stale = renderHarness(async () => ({ data: {} }), { parseHyroxText: () => { parses++; return sample({ found: 18 }); } });
  const reading = pastedResult(stale).props.onClick();
  stale.invalidate(); await reading; stale.render();
  assert.equal(parses, 0);
  assert.equal(stale.all().some(node => node.props.className === 'hx-review'), false);
  stale.unmount();

  let saves = 0;
  const duplicate = renderHarness(async () => ({ data: {} }), {
    parseHyroxText: () => sample({ found: 18 }),
    history: [{ sourceId: 'hyrox:9:H_TEST:ATHLETE1' }], onSave: () => { saves++; }
  });
  await pastedResult(duplicate).props.onClick(); duplicate.render();
  const button = duplicate.all().find(node => node.type === 'button' && node.children.includes('Já está no histórico'));
  assert.equal(button.props.disabled, true);
  assert.match(feedback(duplicate).props.className, /warning/);
  await button.props.onClick(); duplicate.render();
  assert.equal(saves, 0);
  duplicate.unmount();
});

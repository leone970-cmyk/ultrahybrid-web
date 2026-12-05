const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const uiSource = fs.readFileSync(path.join(__dirname, '..', 'components', 'hyrox-teams-ui.js'), 'utf8');
const modelSource = fs.readFileSync(path.join(__dirname, '..', 'components', 'hyrox-team-model.js'), 'utf8');
const ids = [1, 2, 3].map(n => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`);
const teamId = '20000000-0000-4000-8000-000000000001';
const stationKeys = ['ski', 'sled_push', 'sled_pull', 'burpee', 'row', 'farmers', 'lunge', 'wallball'];
const clone = value => JSON.parse(JSON.stringify(value));
const flush = () => new Promise(resolve => setImmediate(resolve));
const event = () => ({ preventDefault() {} });
const performance = basis => ({ schema: 1, basis, runPaceSec: 300,
  stationSeconds: Object.fromEntries(stationKeys.map(key => [key, 240])),
  source: { kind: 'race', event: 'Example', date: '2026-04-25', category: basis === 'team' ? 'Duplas Pro' : 'Individual Open', sourceId: 'fixture' },
  officialTotalSec: 5000, penaltySec: null, adjustedTotalSec: null, context: '' });
const strategy = () => ({ schema: 1, status: 'draft', targetSec: null, runPaceSec: 300, roxzoneSec: null, transitionSec: null, notes: '',
  stations: stationKeys.map(key => ({ key, allocations: [{ userId: ids[0], share: 50 }, { userId: ids[1], share: 50 }], targetSec: 240 })) });
const teamFixture = () => ({ id: teamId, name: 'Shared test team', format: 'doubles', capacity: 2, ownerId: ids[0], dataVersion: 3,
  members: [{ userId: ids[0], displayName: 'Owner Example', performance: null }, { userId: ids[1], displayName: 'Partner Example', performance: null }], plans: [] });
const raceFixture = (id = 'race-one', category = 'Individual Open') => ({ id, name: 'Example race', category, date: '2026-04-25', total: 5000, penaltySeconds: null,
  splits: Object.fromEntries([...stationKeys.map(key => [key, { tempo: 240 }]), ...Array.from({ length: 8 }, (_, i) => [`run_${i + 1}`, { tempo: 300 }])]) });
const dbFixture = (name = 'Owner Example', history = []) => ({ alunos: [{ nome: name }], hyrox: { _history: history } });

function harness({ db = dbFixture(), team = teamFixture(), invoke, preview = false, component = 'HyroxTeams', componentProps = {} } = {}) {
  let slot = 0, slots = [], effects = [], dirty = false, tree, generation = 1, live = true;
  const calls = [];
  const props = { db, contextKey: ids[0] + ':own', ...componentProps };
  const scope = vm.createContext({
    Date, URL, IS_PREVIEW: preview, CURRENT_ROW: { id: ids[0] }, LS_USER: { id: ids[0] },
    navigator: { clipboard: { writeText: async () => {} } },
    prettyDay: value => value,
    raceClock: seconds => { const h = Math.floor(seconds / 3600), m = Math.floor(seconds % 3600 / 60); return `${h ? h + ':' : ''}${String(m).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`; },
    hyroxImportSeconds: value => { const parts = String(value).split(':'); return parts.length >= 2 && parts.length <= 3 && parts.every(part => /^\d+$/.test(part)) && Number(parts.at(-1)) < 60 ? parts.reduce((sum, part) => sum * 60 + Number(part), 0) : null; },
    hyroxPenaltySummary: record => ({ official: record.total || 0, penalty: typeof record.penaltySeconds === 'number' ? record.penaltySeconds : null }),
    ctxNow: () => ({ uid: scope.LS_USER.id, gen: generation }),
    ctxOk: context => context.uid === scope.LS_USER.id && context.gen === generation,
    client: { functions: { invoke: async (name, options) => {
      const call = { name, body: clone(options.body) }; calls.push(call);
      if (invoke) { const value = await invoke(call, calls.length); if (value !== undefined) return value; }
      if (options.body.action === 'list') return { data: { userId: scope.LS_USER.id, teams: [{ id: team.id, name: team.name, format: team.format, memberCount: team.members.length, capacity: team.capacity }] } };
      if (options.body.action === 'roster') return { data: { userId: scope.LS_USER.id, teamId: team.id, scope: 'none', candidates: [] } };
      return { data: { userId: scope.LS_USER.id, team: clone(team) } };
    } } },
    React: { Fragment: 'fragment', createElement: (type, attributes, ...children) => ({ type, props: attributes || {}, children: children.flat(Infinity).filter(child => child !== null && child !== false && child !== undefined) }) },
    useState: initial => { const index = slot++; if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial; return [slots[index], value => { const next = typeof value === 'function' ? value(slots[index]) : value; if (!Object.is(next, slots[index])) { slots[index] = next; dirty = true; } }]; },
    useRef: initial => { const index = slot++; if (!(index in slots)) slots[index] = { current: initial }; return slots[index]; },
    useEffect: (callback, deps) => { const index = slot++, previous = slots[index]; if (!previous || deps.some((value, i) => !Object.is(value, previous.deps[i]))) { effects.push(() => { previous?.cleanup?.(); slots[index] = { deps, cleanup: callback() }; }); } }
  });
  vm.runInContext(modelSource + '\n' + uiSource, scope);
  function render() {
    for (let pass = 0; pass < 20; pass++) {
      dirty = false; slot = 0; tree = scope[component](props);
      const pending = effects; effects = []; pending.forEach(callback => callback());
      if (!dirty) return tree;
    }
    throw new Error('Render did not settle');
  }
  function nodes(node = tree) { return typeof node === 'object' && node ? [node, ...(node.children || []).flatMap(nodes)] : []; }
  function content(node) { return (node?.children || []).map(child => typeof child === 'object' ? content(child) : String(child)).join(''); }
  function button(label) { const found = nodes().find(node => node.type === 'button' && content(node) === label); assert.ok(found, 'button: ' + label); return found; }
  function input(label, type) { const field = nodes().find(node => node.type === 'label' && node.children.some(child => typeof child === 'string' && child.startsWith(label))); assert.ok(field, 'label: ' + label); const found = nodes(field).find(node => type ? node.type === type : ['input', 'select', 'textarea'].includes(node.type)); assert.ok(found, 'input: ' + label); return found; }
  function form(label) { const found = nodes().find(node => node.type === 'form' && nodes(node).some(child => child.type === 'button' && content(child) === label)); assert.ok(found, 'form: ' + label); return found; }
  function change(label, value, type) { input(label, type).props.onChange({ target: { value } }); render(); }
  function check(label, checked = true) { input(label).props.onChange({ target: { checked } }); render(); }
  async function open() { render(); const element = { open: true }; tree.props.onToggle({ target: element, currentTarget: element }); render(); await flush(); render(); }
  async function openTeam() { await open(); await button('Abrir equipe').props.onClick(); render(); }
  return { scope, props, calls, render, nodes, content, button, input, form, change, check, open, openTeam,
    switchAccount(id, nextDb = dbFixture('Other Example')) { scope.LS_USER.id = id; scope.CURRENT_ROW.id = id; props.contextKey = id + ':own'; props.db = nextDb; generation++; },
    switchProfile(id) { scope.CURRENT_ROW.id = id; props.contextKey = scope.LS_USER.id + ':' + id; generation++; },
    unmount() { if (live) { live = false; slots.forEach(value => value?.cleanup?.()); } }
  };
}

test('team requests require the signed-in own profile and opening is lazy', async () => {
  const app = harness(); app.render(); assert.equal(app.calls.length, 0);
  await app.open(); assert.equal(app.calls.length, 1); assert.equal(app.calls[0].body.action, 'list');
  app.switchProfile(ids[1]); app.render();
  assert.match(app.content(app.render()), /próprio perfil/);
  await assert.rejects(app.scope.hyroxTeamRequest('list'), /próprio perfil/);
  assert.equal(app.calls.length, 1);
  const preview = harness({ preview: true });
  await assert.rejects(preview.scope.hyroxTeamRequest('list'), /próprio perfil/);
  assert.equal(preview.calls.length, 0);
});

test('duplicate operations are blocked and late results cannot expose another account team', async () => {
  let resolve;
  const app = harness({ invoke: call => call.body.action === 'detail' ? new Promise(done => { resolve = done; }) : undefined });
  await app.open(); const open = app.button('Abrir equipe');
  const first = open.props.onClick(); open.props.onClick();
  assert.equal(app.calls.filter(call => call.body.action === 'detail').length, 1);
  app.switchAccount(ids[2]); app.render(); await flush(); app.render();
  resolve({ data: { userId: ids[0], team: { ...teamFixture(), name: 'PRIVATE OLD TEAM' } } });
  await first; app.render();
  assert.ok(!app.content(app.render()).includes('PRIVATE OLD TEAM'));
  app.unmount();
});

test('sharing requires consent, any changed manual field resets it, and only an explicit snapshot is sent', async () => {
  const app = harness({ db: dbFixture('Owner Example', [raceFixture('collective', 'Duplas Pro')]) }); await app.openTeam();
  const before = app.calls.length; await app.form('Compartilhar resumo').props.onSubmit(event()); assert.equal(app.calls.length, before);
  app.check('Quero compartilhar'); app.change('Corrida por km', '05:00');
  assert.equal(app.button('Compartilhar resumo').props.disabled, true);
  app.check('Quero compartilhar'); app.change('Contexto que quero compartilhar', 'Context explicitly selected');
  assert.equal(app.button('Compartilhar resumo').props.disabled, true);
  app.check('Quero compartilhar');
  await app.form('Compartilhar resumo').props.onSubmit(event()); app.render();
  const shared = app.calls.find(call => call.body.action === 'share').body;
  assert.equal(shared.teamId, teamId); assert.equal(shared.consent, true);
  assert.equal(shared.performance.basis, 'manual'); assert.equal(shared.performance.runPaceSec, 300);
  assert.equal(shared.performance.context, 'Context explicitly selected');
  assert.equal(shared.performance.stationSeconds.ski, null);
  assert.equal(shared.userId, undefined); assert.equal(shared.db, undefined);
  assert.equal(app.button('Compartilhar resumo').props.disabled, true);
});

test('a collective source stays collective and cannot produce individual strategy suggestions', async () => {
  const team = teamFixture(); team.members[0].performance = performance('team'); team.members[1].performance = performance('individual');
  const app = harness({ db: dbFixture('Owner Example', [raceFixture('collective', 'Duplas Pro')]), team }); await app.openTeam();
  app.change('Resumo que quero compartilhar', 'collective');
  assert.match(app.content(app.render()), /Resultado coletivo/);
  app.check('Quero compartilhar'); await app.form('Compartilhar resumo').props.onSubmit(event()); app.render();
  assert.equal(app.calls.find(call => call.body.action === 'share').body.performance.basis, 'team');
  app.check('Conferi que categoria'); app.button('Montar alternativas').props.onClick(); app.render();
  const draft=app.nodes().find(n=>n.type===app.scope.HyroxTeamPlanEditor);
  assert.ok(draft);
  assert.equal(draft.props.initial.strategy.runPaceSec,null);
  assert.ok(draft.props.initial.strategy.stations.every(s=>s.targetSec==null && s.allocations.length===2));
  assert.equal(app.nodes().filter(node => node.props.className === 'hx-team-proposal').length, 0);
});

test('Montar alternativas renders an editable relay distribution for four shared names without performance, and saving requires review', async()=>{
  const team=teamFixture(),names=['Leone','Camila','Gabriel','Ana'];
  team.format='relay';team.capacity=4;team.members=names.map((displayName,i)=>({displayName,userId:ids[i] || '10000000-0000-4000-8000-000000000004',performance:null}));
  const app=harness({team});
  const planner=fs.readFileSync(path.join(__dirname,'..','hyrox-planner-ui.js'),'utf8');
  const panel=harness({component:'HyroxSharedAlternatives'});
  panel.scope.React.useState=panel.scope.useState;panel.scope.React.useMemo=fn=>fn();
  panel.scope.HYROXTeamStrategy=require('../hyrox-team-strategy.js');
  vm.runInContext(planner,panel.scope);
  app.scope.window={HyroxSharedAlternatives:panel.scope.HyroxSharedAlternatives};
  await app.openTeam();const before=app.calls.length;
  assert.equal(app.button('Montar alternativas').props.disabled,false);
  app.check('Conferi que categoria');app.button('Montar alternativas').props.onClick();app.render();
  const element=app.nodes().find(node=>node.type===panel.scope.HyroxSharedAlternatives);
  assert.ok(element);assert.equal(element.props.initialComparable,true);
  assert.equal(element.props.team.id,team.id);Object.assign(panel.props,element.props);panel.render();
  assert.match(panel.content(panel.render()),/tempo total em aberto/);
  let rows=panel.nodes().find(n=>n.props.caption==='Responsáveis e tempos por bloco').props.rows;
  assert.equal(rows.length,8);assert.deepEqual(Array.from(rows,r=>r[1]),names.concat(names));
  assert.ok(rows.every(r=>r[2]==='—'&&r[4]==='—'));
  const options=panel.nodes().filter(n=>n.type==='option').map(n=>panel.content(n));
  for(const name of ['Rodízio','Por afinidade','Divisão manual'])assert.ok(options.includes(name));
  for(const name of names)panel.change('Hipótese de ritmo de '+name,'05:00');
  assert.doesNotMatch(panel.content(panel.render()),/tempo total em aberto/);
  assert.equal(app.calls.length,before);
  panel.button('Revisar plano da equipe').props.onClick();app.render();
  const editor=app.nodes().find(n=>n.type===app.scope.HyroxTeamPlanEditor);
  assert.ok(editor);assert.equal(editor.props.initial.strategy.status,'draft');
  assert.match(editor.props.initial.strategy.notes,/Hipóteses de ritmo.*Camila 05:00/);
  assert.equal(app.calls.length,before);
  await editor.props.onSave({title:'Plano revisado',strategy:editor.props.initial.strategy});app.render();
  assert.equal(app.calls.length,before+1);assert.equal(app.calls.at(-1).body.action,'plan');
  assert.ok(team.members.every(m=>m.performance===null));
});

test('editor keeps the original CAS versions after refresh and does not auto-retry a conflict', async () => {
  const team = teamFixture(); team.plans = [{ id: '30000000-0000-4000-8000-000000000001', authorId: ids[0], title: 'Existing alternative', version: 2, dataVersion: 3, stale: false, strategy: strategy() }];
  let refreshed = false;
  const app = harness({ team, invoke: call => {
    if (call.body.action === 'detail' && refreshed) return { data: { userId: ids[0], team: { ...clone(team), dataVersion: 5 } } };
    if (call.body.action === 'plan') return { error: { context: { json: async () => ({ error: 'Os dados da equipe mudaram. Atualize e revise.' }) } } };
  } });
  await app.openTeam(); app.button('Editar minha estratégia').props.onClick(); app.render();
  const editor = () => app.nodes().find(node => node.type === app.scope.HyroxTeamPlanEditor);
  assert.equal(editor().props.initial.dataVersion, 3); assert.equal(editor().props.initial.version, 2);
  refreshed = true; await app.button('Atualizar').props.onClick(); app.render();
  await editor().props.onSave({ title: 'Edited alternative', strategy: strategy() }); app.render();
  const calls = app.calls.filter(call => call.body.action === 'plan');
  assert.equal(calls.length, 1); assert.equal(calls[0].body.dataVersion, 3); assert.equal(calls[0].body.version, 2);
  assert.ok(editor(), 'failed writes keep the draft open');
  assert.match(app.content(app.render()), /Os dados da equipe mudaram/);
});

test('switching accounts clears private unsent form data and invitation input', async () => {
  const app = harness(); await app.openTeam();
  app.change('Corrida por km', '04:37'); app.change('Contexto que quero compartilhar', 'PRIVATE OLD CONTEXT');
  app.button('Ver minhas equipes').props.onClick(); app.render();
  app.change('Código recebido', '0123456789abcdef0123456789abcdef');
  app.change('Nome da equipe', 'PRIVATE OLD DRAFT NAME');
  app.switchAccount(ids[2], dbFixture('Other Example')); app.render(); await flush(); app.render();
  assert.equal(app.input('Seu nome para a equipe').props.value, 'Other Example');
  assert.equal(app.input('Código recebido').props.value, '');
  assert.equal(app.input('Nome da equipe').props.value, '');
  await app.button('Abrir equipe').props.onClick(); app.render();
  assert.equal(app.input('Corrida por km').props.value, '');
  assert.equal(app.input('Contexto que quero compartilhar').props.value, '');
});

test('changing a selected history snapshot requires fresh sharing consent', async () => {
  const record = raceFixture();
  const app = harness({ db: dbFixture('Owner Example', [record]) }); await app.openTeam();
  app.check('Quero compartilhar'); assert.equal(app.button('Compartilhar resumo').props.disabled, false);
  const updated = clone(record); updated.splits.ski.tempo = 600;
  app.props.db = dbFixture('Owner Example', [updated]); app.render();
  assert.equal(app.button('Compartilhar resumo').props.disabled, true);
});

test('plan editor emits editable allocations and preserves unknown time fields as null', async () => {
  const writes = [];
  const app = harness({ component: 'HyroxTeamPlanEditor', componentProps: {
    initial: { title: 'Editable plan', strategy: strategy() }, team: teamFixture(), busy: false,
    onSave: async value => writes.push(clone(value)), onCancel() {}
  } });
  app.render(); app.change('Owner Example (%)', '60');
  app.change('Roxzone prevista', '00:00'); app.change('Observações', 'A proposed split');
  await app.form('Salvar estratégia para a equipe').props.onSubmit(event()); app.render();
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].strategy.stations[0].allocations, [{ userId: ids[0], share: 60 }, { userId: ids[1], share: 40 }]);
  assert.equal(writes[0].strategy.targetSec, null);
  assert.equal(writes[0].strategy.transitionSec, null);
  assert.equal(writes[0].strategy.roxzoneSec, 0);
  assert.equal(writes[0].strategy.notes, 'A proposed split');
  assert.equal(writes[0].strategy.stations.length, 8);
});

test('invalid clock input never reaches the plan save callback', async () => {
  let writes = 0;
  const app = harness({ component: 'HyroxTeamPlanEditor', componentProps: {
    initial: { title: 'Editable plan', strategy: strategy() }, team: teamFixture(), busy: false,
    onSave: async () => { writes++; }, onCancel() {}
  } });
  app.render(); app.change('Ritmo de corrida por km', '05:99');
  await app.form('Salvar estratégia para a equipe').props.onSubmit(event()); app.render();
  assert.equal(writes, 0);
  assert.ok(app.nodes().some(node => node.props.role === 'alert' && app.content(node).includes('Confira')));
});

test('owner loads linked athletes and adds a selected athlete directly without an invitation', async () => {
  const team = teamFixture(); team.members = team.members.slice(0, 1);
  const app = harness({ team, invoke: call => {
    if (call.body.action === 'roster') return { data: { userId: ids[0], teamId, scope: 'coach_roster', candidates: [{ userId: ids[1], displayName: 'Linked Athlete', alreadyMember: false, canSyncProfile: true }] } };
    if (call.body.action === 'addMember') {
      team.members.push({ userId: ids[1], displayName: 'Linked Athlete', performance: performance('individual'), sync: { mode: 'coach', status: 'shared', managedByName: 'Owner Example', sourceKind: 'history' } });
      return { data: { userId: ids[0], team: clone(team) } };
    }
  } });
  await app.openTeam(); await flush(); app.render();
  assert.equal(app.calls.filter(call => call.body.action === 'roster').length, 1);
  assert.equal(app.button('Adicionar à equipe').props.disabled, true);
  app.change('Atleta já cadastrado', ids[1]);
  assert.match(app.content(app.render()), /tempos esportivos do cadastro serão sincronizados/);
  await app.form('Adicionar à equipe').props.onSubmit(event()); app.render();
  const added = app.calls.find(call => call.body.action === 'addMember').body;
  assert.deepEqual(added, { action: 'addMember', teamId, userId: ids[1] });
  assert.equal(app.calls.some(call => ['invite', 'join', 'share'].includes(call.body.action)), false);
  assert.match(app.content(app.render()), /2\/2 participantes/);
  assert.match(app.content(app.render()), /Sincronização automática do cadastro/);
});

test('the roster renders more than five eligible athletes regardless of remaining team capacity', async () => {
  const team = teamFixture(); team.members = team.members.slice(0, 1);
  const eligible = Array.from({ length: 12 }, (_, index) => ({ userId: `40000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`, displayName: `Fixture Athlete ${index + 1}`, alreadyMember: false, canSyncProfile: false }));
  const candidates = [{ userId: ids[0], displayName: 'Current Member', alreadyMember: false }, { userId: ids[1], displayName: 'Already Joined', alreadyMember: true }, ...eligible];
  const app = harness({ team, invoke: call => call.body.action === 'roster' ? { data: { userId: ids[0], teamId, scope: 'coach_roster', candidates } } : undefined });
  await app.openTeam(); await flush(); app.render();
  const options = app.nodes(app.input('Atleta já cadastrado')).filter(node => node.type === 'option' && node.props.value);
  assert.equal(team.capacity - team.members.length, 1);
  assert.equal(options.length, 12);
  for (const candidate of eligible) assert.ok(options.some(option => option.props.value === candidate.userId));
  assert.ok(!options.some(option => [ids[0], ids[1]].includes(option.props.value)));
});

test('refresh reloads the roster after detail with the same member count and blocks duplicate clicks', async () => {
  const team = teamFixture(); team.members = team.members.slice(0, 1); let updated = false;
  const original = { userId: ids[1], displayName: 'Existing Candidate', alreadyMember: false, canSyncProfile: true };
  const added = { userId: ids[2], displayName: 'New Candidate', alreadyMember: false, canSyncProfile: true };
  const app = harness({ team, invoke: call => call.body.action === 'roster' ? { data: { userId: ids[0], teamId, scope: 'coach_roster', candidates: updated ? [original, added] : [original] } } : undefined });
  await app.openTeam(); await flush(); app.render();
  assert.ok(!app.content(app.render()).includes(added.displayName));
  updated = true;
  const before = app.calls.length, refresh = app.button('Atualizar');
  const first = refresh.props.onClick(), duplicate = refresh.props.onClick();
  await Promise.all([first, duplicate]); app.render(); await flush(); app.render();
  assert.deepEqual(app.calls.slice(before).map(call => call.body), [{ action: 'detail', teamId }, { action: 'roster', teamId }]);
  assert.match(app.content(app.render()), /New Candidate/);
  assert.equal(app.nodes(app.input('Atleta já cadastrado')).filter(node => node.type === 'option' && node.props.value).length, 2);
});

test('refresh stops before roster when the account changes during detail', async () => {
  const team = teamFixture(); team.members = team.members.slice(0, 1); let waiting = false, resolveDetail;
  const app = harness({ team, invoke: call => {
    if (call.body.action === 'detail' && waiting) return new Promise(resolve => { resolveDetail = resolve; });
    if (call.body.action === 'roster') return { data: { userId: ids[0], teamId, scope: 'coach_roster', candidates: [{ userId: ids[1], displayName: 'OLD CANDIDATE', alreadyMember: false }] } };
  } });
  await app.openTeam(); await flush(); app.render();
  const before = app.calls.length; waiting = true;
  const refreshing = app.button('Atualizar').props.onClick();
  assert.equal(typeof resolveDetail, 'function');
  app.switchAccount(ids[2]); app.render(); await flush(); app.render();
  resolveDetail({ data: { userId: ids[0], team: { ...clone(team), name: 'OLD REFRESHED TEAM' } } });
  await refreshing; app.render();
  assert.equal(app.calls.slice(before).filter(call => call.body.action === 'roster').length, 0);
  assert.ok(!app.content(app.render()).includes('OLD REFRESHED TEAM'));
  assert.ok(!app.content(app.render()).includes('OLD CANDIDATE'));
});

test('refresh ignores a late roster response after an account switch', async () => {
  const team = teamFixture(); team.members = team.members.slice(0, 1); let rosterLoads = 0, resolveRoster;
  const app = harness({ team, invoke: call => {
    if (call.body.action !== 'roster') return;
    if (++rosterLoads === 2) return new Promise(resolve => { resolveRoster = resolve; });
    return { data: { userId: ids[0], teamId, scope: 'coach_roster', candidates: [] } };
  } });
  await app.openTeam(); await flush(); app.render();
  const refreshing = app.button('Atualizar').props.onClick(); await flush(); app.render();
  assert.equal(typeof resolveRoster, 'function');
  app.switchAccount(ids[2]); app.render(); await flush(); app.render();
  resolveRoster({ data: { userId: ids[0], teamId, scope: 'coach_roster', candidates: [{ userId: ids[1], displayName: 'OLD REFRESHED CANDIDATE', alreadyMember: false }] } });
  await refreshing; app.render();
  assert.equal(rosterLoads, 2);
  assert.ok(!app.content(app.render()).includes('OLD REFRESHED CANDIDATE'));
  assert.ok(!app.nodes().some(node => node.type === 'option' && node.props.value === ids[1]));
});

test('refresh uses the returned ownership and capacity before requesting a roster', async () => {
  for (const change of [team => { team.ownerId = ids[1]; }, team => { team.members.push({ userId: ids[1], displayName: 'New Member', performance: null }); }]) {
    const team = teamFixture(); team.members = team.members.slice(0, 1); let refreshed = false;
    const next = clone(team); change(next);
    const app = harness({ team, invoke: call => call.body.action === 'detail' && refreshed ? { data: { userId: ids[0], team: clone(next) } } : undefined });
    await app.openTeam(); await flush(); app.render();
    const before = app.calls.length; refreshed = true;
    await app.button('Atualizar').props.onClick(); app.render(); await flush(); app.render();
    assert.deepEqual(app.calls.slice(before).map(call => call.body.action), ['detail']);
  }
});

test('a peer roster clearly distinguishes direct entry from permission to synchronize another profile', async () => {
  for (const scope of ['coach_group', 'coach_roster_peers']) {
    const team = teamFixture(); team.members = team.members.slice(0, 1);
    const app = harness({ team, invoke: call => call.body.action === 'roster' ? { data: { userId: ids[0], teamId, scope, candidates: [{ userId: ids[1], displayName: 'Peer Athlete', alreadyMember: false, canSyncProfile: false }] } } : undefined });
    await app.openTeam(); await flush(); app.render(); app.change('Atleta já cadastrado', ids[1]);
    assert.match(app.content(app.render()), /poderá ativar a sincronização dos próprios tempos/);
    assert.equal(app.calls.some(call => call.body.action === 'syncProfile'), false);
  }
});

test('a pending roster cannot reveal old-account candidate names after an account switch', async () => {
  const team = teamFixture(); team.members = team.members.slice(0, 1); let resolveRoster;
  const app = harness({ team, invoke: call => call.body.action === 'roster' ? new Promise(resolve => { resolveRoster = resolve; }) : undefined });
  await app.openTeam(); assert.equal(typeof resolveRoster, 'function');
  app.switchAccount(ids[2]); app.render(); await flush(); app.render();
  resolveRoster({ data: { userId: ids[0], teamId, scope: 'coach_roster', candidates: [{ userId: ids[1], displayName: 'PRIVATE ROSTER NAME', alreadyMember: false, canSyncProfile: true }] } });
  await flush(); app.render();
  assert.ok(!app.content(app.render()).includes('PRIVATE ROSTER NAME'));
  assert.ok(!app.nodes().some(node => node.type === 'select' && node.props.value === ids[1]));
});

test('self synchronization is enabled explicitly and can be withdrawn without selecting a race manually', async () => {
  const team = teamFixture(); team.members[0].sync = { mode: 'off', status: 'paused' };
  const app = harness({ team, invoke: call => {
    if (call.body.action === 'syncProfile') {
      team.members[0].sync = { mode: 'self', status: 'shared', sourceKind: 'history' };
      team.members[0].performance = performance('individual');
      return { data: { userId: ids[0], team: clone(team) } };
    }
    if (call.body.action === 'unshare') {
      team.members[0].sync = { mode: 'off', status: 'paused' }; team.members[0].performance = null;
      return { data: { userId: ids[0], team: clone(team) } };
    }
  } });
  await app.openTeam(); assert.equal(app.calls.some(call => call.body.action === 'syncProfile'), false);
  await app.button('Sincronizar meus tempos do app').props.onClick(); app.render();
  assert.deepEqual(app.calls.find(call => call.body.action === 'syncProfile').body, { action: 'syncProfile', teamId, enabled: true, consent: true });
  await app.button('Parar de compartilhar meu resumo').props.onClick(); app.render();
  assert.match(app.content(app.render()), /Compartilhamento pausado/);
  assert.equal(app.calls.filter(call => call.body.action === 'syncProfile').length, 1);
  assert.ok(app.button('Sincronizar meus tempos do app'));
});

test('ordinary participants never request the owner-only roster', async () => {
  const team = teamFixture(); team.ownerId = ids[1]; team.capacity = 4; team.format = 'relay';
  const app = harness({ team }); await app.openTeam(); await flush(); app.render();
  assert.equal(app.calls.some(call => call.body.action === 'roster'), false);
  assert.ok(!app.content(app.render()).includes('Adicionar da minha equipe no app'));
  assert.ok(app.button('Sincronizar meus tempos do app'));
});


test('o planejador privado recebe os nomes da equipe ao abrir e não exige clicar em Abrir equipe', async () => {
  const shared = teamFixture();
  const app = harness({team:shared, invoke:async call => {
    if (call.body.action==='list') return {data:{userId:ids[0],teams:[{id:teamId,ownerId:ids[0],memberCount:2,capacity:2}]}};
    if (call.body.action==='roster') return {data:{userId:ids[0],teamId,candidates:[{userId:ids[2],displayName:'Colega do clube'}]}};
  }});
  function Planner() {}
  app.scope.window = {HyroxTeamPlanner:Planner};
  app.props.planningRoster = [{userId:ids[0],displayName:'Conta atual',isCurrent:true}];
  await app.open(); await flush(); app.render();
  const el = app.nodes().find(n=>n.type===Planner);
  assert.ok(el); assert.equal(el.props.team,null);
  assert.deepEqual(Array.from(el.props.roster,p=>p.displayName),['Conta atual','Partner Example','Colega do clube']);
  assert.equal(el.props.roster[2].performance,null);
  assert.ok(!app.calls.some(c=>!['list','detail','roster'].includes(c.body.action)));
  app.unmount();
});

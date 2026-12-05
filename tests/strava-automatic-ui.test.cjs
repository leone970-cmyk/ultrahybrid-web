'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const start = html.indexOf('function stravaAutomaticRows(');
const end = html.indexOf('// End isolated automatic Strava display.', start);
assert.ok(start >= 0 && end > start, 'isolated display component exists');
const source = html.slice(start, end);
const now = Date.parse('2026-12-05T13:10:00Z');
const status = (extra = {}) => ({connected: true, automatic: true, registrationState: 'active',
  lastSyncAt: '2026-12-05T13:05:00Z', lastError: null, nextAttemptAt: null,
  source: 'strava_api', displayOnly: true, retentionDays: 7, ...extra});
const activity = (extra = {}) => ({id: '500', name: 'Corrida sintética', sport: 'Run',
  date: '2026-12-05T12:00:00Z', distance: 5000, duration: 1500, elapsed: 1510, hr: 150, elev: 10,
  source: 'strava_api', displayOnly: true, expiresAt: '2026-12-12T13:05:00Z', ...extra});
const cache = (activities = [activity()]) => ({activities, source: 'strava_api', displayOnly: true, retentionDays: 7});
const plain = value => JSON.parse(JSON.stringify(value));
const deferred = () => {let resolve; const promise = new Promise(done => {resolve = done;}); return {promise, resolve};};

function nodes(tree) {
  if (tree == null || typeof tree !== 'object') return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.children)];
}
function text(tree) {
  if (tree == null || typeof tree === 'boolean') return '';
  if (Array.isArray(tree)) return tree.map(text).join(' ');
  return typeof tree === 'object' ? text(tree.children) : String(tree);
}

function harness(options = {}) {
  let clock = now, cursor = 0, dirty = true, tree, props = {enabled: true, connected: true};
  let effects = [], mounted = true, timerId = 0;
  const hooks = [], calls = [], writes = [], timers = new Map();
  const domListeners = new Map(), windowListeners = new Map();
  class Clock extends Date {
    constructor(...args) {super(...(args.length ? args : [clock]));}
    static now() {return clock;}
  }
  const sink = name => (...args) => {writes.push({name, args}); throw new Error('Forbidden display sink: ' + name);};
  const context = vm.createContext({
    Date: Clock, IS_PREVIEW: !!options.preview, LS_USER: {id: options.viewer === undefined ? 'athlete-a' : options.viewer},
    CURRENT_ROW: {id: options.profile === undefined ? 'athlete-a' : options.profile}, epoch: 1,
    React: {createElement: (type, props, ...children) => ({type, props: props || {}, children})},
    useState(initial) {
      const index = cursor++;
      if (!hooks[index]) hooks[index] = {value: typeof initial === 'function' ? initial() : initial};
      return [hooks[index].value, next => {
        if (!mounted) throw new Error('State write after unmount');
        const value = typeof next === 'function' ? next(hooks[index].value) : next;
        if (value !== hooks[index].value) {hooks[index].value = value; dirty = true;}
      }];
    },
    useRef(initial) {const index = cursor++; return (hooks[index] ||= {current: initial});},
    useEffect(effect, deps) {
      const index = cursor++, previous = hooks[index];
      if (!previous || deps.some((value, i) => !Object.is(value, previous.deps[i]))) {
        const hook = {deps, cleanup: previous && previous.cleanup}; hooks[index] = hook;
        effects.push(() => {if (hook.cleanup) hook.cleanup(); hook.cleanup = effect();});
      }
    },
    document: {visibilityState: 'visible',
      addEventListener: (event, fn) => domListeners.set(event, fn),
      removeEventListener: (event, fn) => {if (domListeners.get(event) === fn) domListeners.delete(event);}},
    window: {addEventListener: (event, fn) => windowListeners.set(event, fn),
      removeEventListener: (event, fn) => {if (windowListeners.get(event) === fn) windowListeners.delete(event);}},
    setTimeout: (fn, delay) => {const id = ++timerId; timers.set(id, {fn, at: clock + delay}); return id;},
    clearTimeout: id => timers.delete(id),
    SPORT_LABEL: {Run: 'CORRIDA'}, fmtKm: metres => (metres / 1000) + ' km', fmtDuration: seconds => seconds + ' s',
    actsAll: sink('actsAll'), actsMerge: sink('actsMerge'), useActs: sink('useActs'),
    lsSet: sink('lsSet'), refreshFitness: sink('refreshFitness'), stravaSync: sink('stravaSync'),
    fitnessReport: sink('fitnessReport'), estimateRace: sink('estimateRace'),
    localStorage: {setItem: sink('localStorage'), getItem: sink('localStorage')},
  });
  context.ctxNow = () => ({uid: context.LS_USER.id, gen: context.epoch});
  context.ctxOk = value => value.uid === context.LS_USER.id && value.gen === context.epoch;
  context.bpIntegration = async action => {
    calls.push(action);
    if (options.request) return options.request(action, calls);
    if (action === 'status') return status();
    if (action === 'background-cache') return cache();
    throw new Error('Unexpected request: ' + action);
  };
  vm.runInContext(source, context);
  function render(nextProps) {
    if (nextProps) props = {...props, ...nextProps};
    cursor = 0; dirty = false; effects = [];
    tree = context.StravaAutomaticPanel(props);
    for (const effect of effects) effect();
    return tree;
  }
  async function settle() {
    for (let i = 0; i < 20; i++) {await Promise.resolve(); if (dirty) render();}
    return tree;
  }
  return {context, calls, writes, render, settle, get tree() {return tree;},
    async visible(value = 'visible') {context.document.visibilityState = value; domListeners.get('visibilitychange')?.(); return settle();},
    async advance(milliseconds) {
      clock += milliseconds;
      for (const [id, timer] of [...timers]) if (timer.at <= clock) {timers.delete(id); timer.fn();}
      return settle();
    },
    unmount() {for (const hook of hooks) if (hook && hook.cleanup) hook.cleanup(); mounted = false;},
    get listeners() {return domListeners.size + windowListeners.size;},
    get timers() {return timers.size;},
  };
}

test('only explicit display-only rows with valid unexpired ownership envelopes are rendered', () => {
  const h = harness(), valid = activity({unrelatedPrivateField: 'not copied'});
  const input = cache([valid, activity({id: '501', displayOnly: false}), activity({id: '502', source: 'other'}),
    activity({id: '503', expiresAt: new Date(now).toISOString()}), activity({id: 'javascript:alert(1)'}), null]);
  const before = JSON.stringify(input);
  const result = plain(h.context.stravaAutomaticRows(input));
  assert.equal(result.length, 1);
  assert.equal(result[0].id, '500');
  assert.equal(result[0].unrelatedPrivateField, undefined);
  assert.equal(JSON.stringify(input), before, 'cache payload remains unchanged');
  assert.equal(h.context.stravaAutomaticRows({...input, displayOnly: false}).length, 0);
  assert.equal(h.context.stravaAutomaticRows({...input, source: 'Strava'}).length, 0);
});

test('automatic status never overstates disconnected, unregistered or reauthorization states', () => {
  const h = harness(), label = extra => h.context.stravaAutomaticState(status(extra)).title;
  assert.equal(label({}), 'Recebimento automático ativo');
  assert.equal(label({connected: false}), 'Strava desconectado');
  assert.equal(label({automatic: false, registrationState: 'unconfigured'}), 'Recebimento automático ainda não ativo');
  assert.equal(label({automatic: false, registrationState: 'pending'}), 'Ativação em andamento');
  assert.equal(label({lastError: 'reauthorization_required'}), 'A conexão precisa de atenção');
  assert.equal(label({lastError: 'provider_unavailable'}), 'Recebimento automático com atraso');
});

test('opening the own-athlete panel reads only the isolated cache, with no calculation or storage calls', async () => {
  const h = harness(); h.render(); await h.settle();
  assert.deepEqual(h.calls, ['status', 'background-cache']);
  assert.deepEqual(h.writes, []);
  const content = text(h.tree);
  assert.match(content, /Recebimento automático ativo/);
  assert.match(content, /Corrida sintética/);
  assert.match(content, /5 km/);
  assert.doesNotMatch(content, /km km|Registrar no treino|ritmo médio|PACE/);
  assert.match(content, /não entram nas estimativas, na IA nem no painel do treinador/);
  assert.match(content, /não busca seu histórico completo/);
  assert.equal(nodes(h.tree).filter(node => node.type === 'button').length, 1);
  assert.equal(nodes(h.tree).find(node => node.type === 'a').props.href, 'https://www.strava.com/activities/500');
  h.unmount();
});

test('another athlete, preview, personal-token mode and anonymous sessions never request the cache', async () => {
  for (const [options, props] of [[{profile: 'athlete-b'}, {}], [{preview: true}, {}], [{}, {enabled: false}],
    [{viewer: null, profile: null}, {}], [{}, {demo: true}]]) {
    const h = harness(options); h.render(props); await h.settle();
    assert.equal(h.tree, null);
    assert.deepEqual(h.calls, []);
    h.unmount();
  }
});

test('late responses after an account change cannot display a previous athletes activities', async () => {
  const oldCache = deferred();
  let cacheRequests = 0;
  const h = harness({request: action => action === 'status' ? status() : ++cacheRequests === 1 ? oldCache.promise : cache([activity({id: '600', name: 'Atividade da nova conta'})])});
  h.render(); await h.settle();
  h.context.LS_USER.id = 'athlete-b'; h.context.CURRENT_ROW.id = 'athlete-b'; h.context.epoch++;
  h.render(); await h.settle();
  oldCache.resolve(cache([activity({name: 'Atividade privada da conta anterior'})]));
  await h.settle();
  assert.match(text(h.tree), /Atividade da nova conta/);
  assert.doesNotMatch(text(h.tree), /Atividade privada da conta anterior/);
  assert.deepEqual(h.writes, []);
  h.unmount();
});

test('visibility and manual refresh reread the cache; expiration and disconnect clear displayed rows', async () => {
  let disconnected = false;
  const h = harness({request: action => action === 'status' ? status({connected: !disconnected, automatic: !disconnected}) :
    cache([activity({expiresAt: new Date(now + 1000).toISOString()})])});
  h.render(); await h.settle();
  await h.visible('hidden');
  assert.equal(h.calls.length, 2);
  await h.visible();
  assert.equal(h.calls.length, 4);
  nodes(h.tree).find(node => node.type === 'button').props.onClick();
  await h.settle();
  assert.equal(h.calls.length, 6);
  await h.advance(1011);
  assert.doesNotMatch(text(h.tree), /Corrida sintética/);
  assert.equal(h.calls.length, 6, 'expiration only clears local memory, without requesting the provider');
  disconnected = true; h.render({connected: false}); await h.settle();
  assert.equal(h.calls.at(-1), 'status');
  assert.match(text(h.tree), /Strava desconectado/);
  assert.doesNotMatch(text(h.tree), /Corrida sintética/);
  h.unmount();
  assert.equal(h.listeners, 0);
  assert.equal(h.timers, 0);
});

test('old rollout contracts and temporary failures remain usable without exposing raw backend errors', async () => {
  const legacy = harness({request: () => ({connected: true})});
  legacy.render(); await legacy.settle();
  assert.deepEqual(legacy.calls, ['status']);
  assert.match(text(legacy.tree), /ainda não disponível/);
  assert.doesNotMatch(text(legacy.tree), /Recebimento automático ativo/);
  legacy.unmount();

  const error = harness({request: action => {
    if (action === 'status') return status();
    throw new Error('sensitive-internal-error');
  }});
  error.render(); await error.settle();
  assert.match(text(error.tree), /Não consegui atualizar esta lista/);
  assert.doesNotMatch(text(error.tree), /sensitive-internal-error/);
  assert.equal(nodes(error.tree).find(node => node.type === 'button').props.disabled, false);
  error.unmount();
});

test('unmount discards a late request and removes refresh listeners', async () => {
  const pending = deferred(), h = harness({request: () => pending.promise});
  h.render(); await h.settle(); h.unmount();
  pending.resolve(status()); await h.settle();
  assert.deepEqual(h.calls, ['status']);
  assert.equal(h.listeners, 0);
  assert.deepEqual(h.writes, []);
});

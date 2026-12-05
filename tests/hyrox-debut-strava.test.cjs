'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const html = fs.readFileSync(process.env.HYROX_DEBUT_HTML || path.join(__dirname, '..', 'index.html'), 'utf8');
const now = Date.parse('2030-06-12T17:00:00Z');
const course = ['ski','sled_push','sled_pull','burpee','row','farmers','lunge','wallball'];
const sample = [
  { id:1, name:'Rodagem A', date:'2030-06-08T10:00:00Z', sport:'Run', distance:5000, duration:1500 },
  { id:2, name:'Rodagem B', date:'2030-06-10T10:00:00Z', sport:'Run', distance:8000, duration:2520 }
];
const other = [
  { id:3, name:'Futura', date:'2030-06-13T10:00:00Z', sport:'Run', distance:5000, duration:900 },
  { id:4, name:'Antiga', date:'2029-05-13T10:00:00Z', sport:'Run', distance:5000, duration:900 },
  { id:5, name:'Bicicleta', date:'2030-06-10T10:00:00Z', sport:'Ride', distance:24000, duration:3600 }
];
function app(mode) {
  const storage = new Map();
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const api = sample.concat(other);
  const useState = initial => [typeof initial === 'function' ? initial() : initial, () => {}];
  const c = vm.createContext({
    Date: Clock, URLSearchParams, Event, window:{addEventListener(){},removeEventListener(){},dispatchEvent(){}},
    localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
    LS_USER:{id:'athlete'}, CURRENT_ROW:{id:'athlete'}, CTX:{gen:1}, LS_PERSONAL:['bp-acts-v1','bp-strava-last-sync-v1'],
    ESTACOES:course.map(id=>({id,nome:id})), IS_PREVIEW:false, useState, useEffect: fn => fn(),
    React:{Fragment:'fragment',useMemo:fn=>fn(),createElement:(type,props,...children)=>({type,props:props||{},children})},
    fmtMMSS:s=>[Math.floor(s/60),s%60].map(n=>String(n).padStart(2,'0')).join(':'),
    stravaMode:()=>mode, stravaToken:()=>({expires_at:now/1000+3600}),
    bpIntegration:async action=>{assert.equal(action,'sync');return {activities:api};},
    stravaGet:async (_,route)=>{
      assert.match(route,/^\/athlete\/activities\?/);
      return api.map(a=>({id:a.id,name:a.name,sport_type:a.sport,start_date:a.date,distance:a.distance,moving_time:a.duration}));
    }
  });
  function source(begin,end) {
    const start=html.indexOf(begin), stop=html.indexOf(end,start+begin.length);
    assert.ok(start>=0 && stop>start,begin);
    vm.runInContext(html.slice(start,stop),c);
  }
  source('function ctxNow(', 'async function lsMigrate(');
  source('function mapServerActivity(', 'async function stravaServerConnect(');
  source('function mapStravaActivity(', 'async function stravaDisconnect(');
  source('const ACT_KEY=', 'async function unzipEntries(');
  source('function raceClock(', 'function AddPersonalPR(');
  source('function localDay(', 'function prettyDay(');
  source('const CLIMATE_CITIES=', 'function fitnessSame(');
  source('function fitnessSame(', 'const AUTO_SYNC_INFLIGHT=');
  source('function hyroxLegOrder(', 'function legPlace(');
  source('const EST=', 'async function bpAdmin(');
  return c;
}
const profile = () => ({alunos:[{id:'athlete'}],hyrox:{_history:[]},fitness:{}});
function texts(node) {
  if (node==null || typeof node==='boolean') return [];
  if (typeof node!=='object') return [String(node)];
  if (Array.isArray(node)) return node.flatMap(texts);
  return texts(node.children);
}
function card(c,db) {
  const parent=c.RaceEstimate({db,athleteId:'athlete',coach:c.LS_USER.id!=='athlete'});
  assert.equal(parent.type, c.HyroxDebutEstimate);
  const view=parent.type(parent.props);
  const text=texts(view).join(' ');
  assert.match(text,/Quanto você faria hoje\?/);
  assert.match(text,/Estreia individual/);
  return {text,props:parent.props};
}
for (const mode of ['server','personal']) test('synced '+mode+' Strava runs flow through the debut card without HR, prior races or a stored 10 km estimate', async t => {
  const c=app(mode), db=profile();
  await c.stravaSync(db);
  assert.equal(c.actsAll().length,5);
  assert.ok(c.actsAll().every(a=>a.source==='Strava' && a.hr===0));
  assert.equal(db.fitness.pred,undefined);
  const own=card(c,db);
  assert.match(own.text,/2 corridas do Strava/);
  assert.match(own.text,/Última corrida elegível em 10\/06\/2030/);
  assert.match(own.text,/Última sincronização do Strava neste aparelho em 12\/06\/2030/);
  assert.match(own.text,/RUN 8/);
  assert.equal(own.props.trainingReport.estimators.A,null);
  assert.equal(own.props.trainingReport.estimators.B,null);
  const seconds=Math.round(own.props.training.T);
  t.diagnostic(['Total','Corridas','Estações','Roxzone'].map((name,i)=>name+' '+c.raceClock(own.props.training[['T','R','S','Z'][i]])).join(' · '));
  assert.match(own.text,new RegExp(c.raceClock(seconds)));
  assert.deepEqual(db.hyrox._history,[]);
  assert.ok(own.props.training.S>0 && own.props.training.Z>0);
  const snapshot=c.fitnessSnapshot(own.props.trainingReport,own.props.training);
  assert.ok(snapshot.pred['10k']>0);
  assert.ok(!('activities' in snapshot) && !('trainings' in snapshot) && !('stravaRuns' in snapshot) && !('latestEligibleRunDay' in snapshot));
  c.LS_USER.id='coach';
  c.actsMerge([{id:'private-coach',name:'Treino do coach',sport:'Run',start:sample[0].date,moving:1000,distance:5000,source:'Strava'}]);
  const blank=card(c,db);
  assert.equal(blank.props.trainingReport,null);
  assert.doesNotMatch(blank.text,/corridas do Strava|RUN 8/);
  assert.match(blank.text,/Calcular com esta marca/);
  db.fitness=snapshot;
  const coach=card(c,db);
  assert.match(coach.text,/Previsão de 10 km sincronizada na ficha/);
  assert.match(coach.text,/RUN 8/);
  assert.equal(coach.props.trainingReport,null);
  assert.doesNotMatch(coach.text,/Rodagem A|Rodagem B|Treino do coach|Última corrida elegível|Última sincronização do Strava/);
  assert.ok(Math.abs(c.hyroxDebutReference(db,null,'Individual Open',now).T-seconds)<2);
});

test('only a completed sync records a private timestamp, including an empty successful response',async()=>{
  const c=app('server'), profileDb=profile();
  assert.match(html,/LS_PERSONAL=\[[^\]]*"bp-strava-last-sync-v1"/);
  assert.equal(c.ownStravaSyncLine(),'');
  c.bpIntegration=async()=>({activities:[]});
  await c.stravaSync(profileDb);
  assert.equal(c.lsGet('bp-strava-last-sync-v1'),now);
  assert.equal(c.actsAll().length,0);
  assert.match(card(c,profileDb).text,/Última sincronização do Strava/);
  assert.doesNotMatch(card(c,profileDb).text,/Última corrida elegível/);
  c.lsSet('bp-strava-last-sync-v1',now-1000);
  c.bpIntegration=async()=>{throw Error('network')};
  await assert.rejects(c.stravaSync(profileDb));
  assert.equal(c.lsGet('bp-strava-last-sync-v1'),now-1000);
  c.bpIntegration=async()=>{c.LS_USER.id='other';c.CTX.gen++;return {activities:sample}};
  await assert.rejects(c.stravaSync(profileDb));
  assert.equal(c.lsGet('bp-strava-last-sync-v1'),null);
  c.CURRENT_ROW.id='other';
  assert.equal(c.ownStravaSyncLine(),'');
  assert.deepEqual(profileDb.fitness,{});
});

test('an open personal team planner recomputes on sync and never opens the viewer cache for a different profile',async()=>{
  const c=app('server'), records=[],effects=[],memos=[],listeners=new Set();
  let index=0,renders=0,reads=0;
  c.window={addEventListener:(e,cb)=>listeners.add(cb),removeEventListener:(e,cb)=>listeners.delete(cb),
    dispatchEvent:()=>{for(const cb of listeners)cb()}};
  c.useState=initial=>{
    const i=index++;if(!(i in records))records[i]=initial;
    return [records[i],fn=>{records[i]=fn(records[i])}];
  };
  c.useEffect=(fn,deps)=>{
    const i=index++,old=effects[i];
    if(!old||deps.some((x,j)=>x!==old.deps[j])){old?.clear?.();effects[i]={deps,clear:fn()}}
  };
  c.React.useMemo=(fn,deps)=>{
    const i=index++,old=memos[i];
    if(!old||deps.some((x,j)=>x!==old.deps[j]))memos[i]={deps,value:fn()};
    return memos[i].value;
  };
  const realActs=c.actsAll;c.actsAll=()=>{reads++;return realActs()};
  c.hyroxLocalPlanningRoster=(rows,current,viewer,coach,live)=>{renders++;return live};
  const start=html.indexOf('const activePersonalPlanner='),end=html.indexOf('const R=oe=>',start);
  assert.ok(start>=0&&end>start);
  vm.runInContext('function plannerHook(m,i) { const h="pace", n="name", C=false, planningRows=null, s=false; '+html.slice(start,end)+' return planningOptions; }',c);
  const db=profile(),render=(id='athlete')=>{index=0;return c.plannerHook(db,id)};
  assert.equal(render(),null);render();
  const previous=renders;
  await c.stravaSync(db);
  const result=render();assert.ok(renders>previous);
  assert.match(result.ownRunEvidence,/2 corridas do Strava/);
  assert.match(result.ownRunEvidence,/10\/06\/2030/);
  const readsBefore=reads;c.CURRENT_ROW.id='other';
  assert.equal(render('other'),null);assert.equal(reads,readsBefore);assert.equal(listeners.size,0);
});

function hyroxScreen(c,db,tool=false) {
  const training=html.indexOf('function TrainingApp(');
  const from=html.indexOf('h==="hyrox"&&',training)+'h==="hyrox"&&'.length;
  const to=html.indexOf(',h==="pace"&&',from);
  const toolsPage=html.indexOf('function ToolsTab(');
  const single=html.indexOf('n==="insights"&&',toolsPage)+'n==="insights"&&'.length;
  const next=html.indexOf(',n==="timer"&&',single);
  assert.ok(training>=0 && to>from && toolsPage>=0 && next>single);
  Object.assign(c,{useDeviceState:(_,value)=>[value,()=>{}],shortDay:v=>v,prettyDay:v=>v,tempoSec:()=>0,planningOptions:[],
    HyroxRecoverySync:'recovery',HyroxRacePanel:'races',HyroxTeams:'teams',HyroxTab:'times',
    PerformanceLine:'chart',HyroxAthleteLookup:'lookup',HyroxImport:'importer',HyroxResult:'result',
    ShareStudio:'share',EstimateBar:'bars',registrarEstimativa:()=>{},overallPlace:()=>null,
    e:db,m:db,i:'athlete',s:false,C:c.LS_USER.id!=='athlete',I:()=>{},a:()=>{}});
  vm.runInContext(html.slice(html.indexOf('function hyroxMetrics('),html.indexOf('function proportionalSplits(')),c);
  vm.runInContext(html.slice(html.indexOf('function FitnessPanel('),html.indexOf('function parseGoal(')),c);
  const tree=vm.runInContext(tool?html.slice(single,next):html.slice(from,to),c);
  function mount(node) {
    if (node==null || typeof node!=='object') return node;
    if (Array.isArray(node)) return node.flatMap(n=>[mount(n)]);
    if (typeof node.type==='function') return mount(node.type(node.props));
    return {...node,children:node.children.map(mount)};
  }
  return mount(tree);
}
function elements(node) {
  if (!node || typeof node!=='object') return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  return [node,...node.children.flatMap(elements)];
}

test('Meu Hyrox shows one race forecast alongside running fitness for own and coach views, with and without race history',async()=>{
  for(const history of [false,true]) for(const coach of [false,true]){
    const c=app('server'),db=profile();
    const splits=Object.fromEntries(course.flatMap((k,i)=>[['run_'+(i+1),{tempo:280}],[k,{tempo:235}]]));
    if(history) db.hyrox._history=[{id:'race',name:'Prova teste',category:'Individual Open',date:'2030-04-20',splits,total:4320}];
    await c.stravaSync(db);
    const report=c.fitnessReport(c.actsAll(),db,{hyroxCal:false});
    db.fitness=c.fitnessSnapshot(report,null);
    if(coach)c.LS_USER.id='coach';
    const screen=hyroxScreen(c,db), nodes=elements(screen);
    assert.equal(nodes.filter(n=>n.type==='h3' && texts(n).join('')==='Quanto você faria hoje?').length,1);
    assert.equal(nodes.filter(n=>n.props.className==='fitness-hyrox').length,0);
    assert.ok(nodes.some(n=>n.type==='h3' && texts(n).join('')==='Forma e evolução na corrida'));
    assert.match(texts(screen).join(' '),/Tempos estimados de corrida/);
    if(!coach){
      assert.match(texts(screen).join(' '),/Calibração/);
      assert.match(texts(screen).join(' '),/Como eu calculo/);
    }
    const toolsView=hyroxScreen(c,db,true);
    assert.equal(elements(toolsView).filter(n=>n.props.className==='fitness-hyrox').length, !history && !coach ? 1:0);
  }
});

test('a historical personal scenario initially hides population comparison and leaves empty profiles with visible context',()=>{
  const c=app('server'), db=profile(); c.LS_USER.id='coach';
  for(const historical of [true,false]){
    db.fitness=historical?{at:'2030-06-10',pred:{'10k':3255}}:{};
    const screen=hyroxScreen(c,db),nodes=elements(screen),body=texts(screen).join(' ');
    const comparison=nodes.find(n=>n.type==='details' && n.children.some(x=>x?.type==='summary' && texts(x).join('')==='Comparar com a categoria'));
    if(historical){
      assert.match(body,/Último resumo registrado em 10\/06\/2030/);
      assert.match(body,/origem das atividades, Strava ou arquivo do relógio, não está identificada/);
      assert.doesNotMatch(body,/ainda não mandou o resumo/);
      assert.ok(comparison && !comparison.props.open);
      assert.match(texts(comparison).join(' '),/1:37:17/);
      assert.ok(nodes.some(n=>n.props['aria-label']==='Simulação com o último resumo disponível'));
    }else{
      assert.match(body,/ainda não mandou o resumo/);
      assert.equal(comparison,undefined);
      assert.ok(nodes.some(n=>n.props.className==='debut-category-context'));
    }
  }
});

test('primeira sincronização com corrida antiga do Strava oferece cenário datado só ao titular, sem registrar uma previsão atual', () => {
  const c=app('server'), db=profile(), dbBefore=JSON.stringify(db);
  const days=86400000;
  const raw=(id,age,changes={})=>({id,name:'nome que contém localização particular',sport:'Run',distance:8000,duration:2400,
    date:new Date(now-age*days).toISOString(),latlng:[-10,-40],hr:160,...changes});
  const historic=raw(123,95); c.actsMerge([raw(124,105),historic,raw(125,88,{sport:'Ride'}),raw(126,86,{sport:'VirtualRun'}),raw(127,86,{duration:600}),raw(128,366),raw(129,-1)].map(c.mapServerActivity));
  c.actsMerge([{...c.mapServerActivity(raw(130,92)),excludeFromEstimate:true},{...c.mapServerActivity(raw(131,90)),demo:true}]);
  const s=card(c,db), date=historic.date.slice(0,10).split('-').reverse().join('/');
  assert.equal(s.props.training,null);
  assert.match(s.text,/Simular com a corrida do Strava de/);
  assert.ok(s.text.includes(date)); assert.match(s.text,/8 km em 40:00/);
  assert.match(s.text,/ritmo médio desse treino \(0?5:00\/km\)/);
  const tree=c.HyroxDebutEstimate(s.props);
  const findDetails=n=>!n || typeof n!=='object' ? null : Array.isArray(n) ? n.map(findDetails).find(Boolean) :
    n.type==='details' && texts(n.children[0]).join(' ').includes('corrida do Strava') ? n : findDetails(n.children);
  const toggle=findDetails(tree);assert.ok(toggle);assert.equal(toggle.props.open,undefined);
  assert.deepEqual(Object.keys(s.props.archivedRun).sort(),['day','distance','moving']);
  assert.doesNotMatch(s.text,/localização particular|treino.*160|RUN 8/);
  assert.equal(c.debutArchivedRunScenario(s.props.archivedRun,'Revezamento'),null);
  assert.equal(JSON.stringify(db),dbBefore);
  c.LS_USER.id='coach'; const theirs=card(c,db);
  assert.equal(theirs.props.archivedRun,null); assert.doesNotMatch(theirs.text,/Simular com a corrida do Strava/);
});

test('corrida atual ou resumo previamente preservado têm prioridade; arquivo local respeita os limites de idade e fonte', () => {
  const c=app('server'),db=profile(), day=86400000;
  const run=(age,extra={})=>({id:'strava-1002',source:'Strava',sport:'Run',start:new Date(now-age*day).toISOString(),distance:5000,moving:1500,...extra});
  assert.equal(c.debutArchivedRun([run(84),run(366),run(100,{source:'FIT'}),run(100,{moving:'1500'}),run(100,{demo:true}),run(100,{excludeFromEstimate:true})],now),null);
  assert.ok(c.debutArchivedRun([run(365)],now));
  c.actsMerge([run(100)]);
  db.fitness={at:'data inválida',pred:{'10k':3000}};
  const invalid=card(c,db);assert.match(invalid.text,/Simular com a corrida do Strava de/);
  db.fitness={at:new Date(now-90*day).toISOString().slice(0,10), pred:{'10k':3000}};
  const previous=card(c,db);assert.match(previous.text,/Simulação com o último resumo disponível/);assert.doesNotMatch(previous.text,/Simular com a corrida do Strava/);
  c.actsMerge([run(2,{id:'strava-1003'})]);const fresh=card(c,db);
  assert.ok(fresh.props.training);assert.match(fresh.text,/1 corrida do Strava/);assert.doesNotMatch(fresh.text,/Simular com a corrida do Strava/);
});

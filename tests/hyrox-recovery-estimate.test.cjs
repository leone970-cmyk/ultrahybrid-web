const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
let source = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
// Review-only mode applies the proposed substitutions in memory. Normal runs test index.html.
if (process.env.HYROX_RECOVERY_DELTA) {
  for (const {old, new: replacement} of JSON.parse(fs.readFileSync(process.env.HYROX_RECOVERY_DELTA, 'utf8'))) {
    assert.equal(source.split(old).length - 1, 1, `Ambiguous or stale delta: ${old.slice(0, 100)}`);
    source = source.replace(old, replacement);
  }
}
const stationKeys = ['ski', 'sled_push', 'sled_pull', 'burpee', 'row', 'farmers', 'lunge', 'wallball'];
const runKeys = Array.from({length:8}, (_, i) => `run_${i+1}`);
const now = Date.parse('2026-12-04T12:00:00Z');
const plain = value => JSON.parse(JSON.stringify(value));
const section = (start, end) => {
  const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a, `Missing source section ${start}`);
  return source.slice(a,b);
};
const singleFunction = name => {
  const a = source.indexOf(`function ${name}(`);
  assert.ok(a >= 0, `Missing ${name}`);
  const next = source.slice(a + 9).search(/(?:async )?function [A-Za-z_$][\w$]*\(/);
  return source.slice(a, a + 9 + next);
};
function context(extra = {}) {
  const c = vm.createContext({
    Date, console, ESTACOES:stationKeys.map(id=>({id,nome:id})),
    FIT_DISTS:[['5k',5000],['10k',10000],['21k',21097],['42k',42195]],
    localDay:()=> '2026-12-04',
    riegel:(seconds,distance,target,exponent=1.06)=> seconds * (target/distance)**exponent,
    median: values => values.length ? [...values].sort((a,b)=>a-b)[Math.floor(values.length/2)] : 0,
    fitnessReport:()=>({ok:true,pred:{'10k':{t:3000,t15:3000}},conf:'média',train:{},trainings:[]}),
    ...extra
  });
  vm.runInContext(section('function estActivityFinished(', 'function fitnessReport('), c);
  vm.runInContext(singleFunction('legTime'), c);
  vm.runInContext(section('const HX_REF=', 'function fitnessSame('), c);
  vm.runInContext(section('const EST=', 'function RaceEstimate('), c);
  vm.runInContext(singleFunction('fitnessSame'), c);
  vm.runInContext(singleFunction('tmPaceCtx'), c);
  return c;
}
function race(id='baseline', overrides={}) {
  const splits = Object.fromEntries([...runKeys.map((key,i)=>[key,{tempo:300+i*5}]), ...stationKeys.map((key,i)=>[key,{tempo:200+i*7}]), ['roxzone',{tempo:300}]]);
  return {id,name:`Prova ${id}`,date:'2026-10-01',category:'Individual Open',splits,total:Object.values(splits).reduce((sum,x)=>sum+x.tempo,0),...overrides};
}
const dbOf = history => ({alunos:[{id:'owner'}],prs:{},hyrox:{_history:history}});
const numericEstimate = result => plain({T:result.T,R:result.R,S:result.S,Z:result.Z,p0:result.p0,p:result.p,sigma:result.sigma,runs:result.runs,stations:result.stations,conf:result.conf});

test('recovery interval and athlete reports change qualitative confidence without changing seconds or uncertainty width', () => {
  const c=context(), base=race(), before=JSON.stringify(base), estimate=c.estimateRace([base],[],{},base.category,now);
  for (const recoveryMin of [30,60,179,180,1440,10080]) {
    const changed=race('baseline',{recoveryMin,recoveryReport:{status:'insufficient',source:'athlete_report',retrospective:true}});
    const actual=c.estimateRace([changed],[],{},changed.category,now,{fatigue:true});
    assert.deepEqual(numericEstimate(actual),numericEstimate(estimate));
    assert.equal(actual.confidenceRecovery.status,'insufficient');
    assert.match(actual.confidenceRecovery.notes.join(' '),/não mede a recuperação/);
    assert.deepEqual(numericEstimate(c.estimateRace([changed],[],{},changed.category,now,{fatigue:false})),numericEstimate(actual));
  }
  assert.equal(JSON.stringify(base),before);
});

test('training count and moving time never diagnose fatigue or produce a time credit', () => {
  const c=context(), baseline=race(), expected=c.estimateRace([baseline],[],{},baseline.category,now);
  for (const count of [0,1,40]) {
    const record=race('baseline',{trainingContext:{count,beforeDate:baseline.date,complete:false,observedAt:'2026-12-04T12:00:00Z',groups:[{sport:'WeightTraining',count7:count,count28:count,moving7:count*3600,moving28:count*3600}]}});
    const actual=c.estimateRace([record],[],{},record.category,now);
    assert.deepEqual(numericEstimate(actual),numericEstimate(expected));
    assert.equal(actual.confidenceRecovery.status,'uncertain');
    assert.match(actual.confidenceRecovery.notes.join(' '),/cobertura parcial/);
    assert.doesNotMatch(actual.confidenceRecovery.notes.join(' '),/descansou|precisa descansar|\d+%/);
  }
});

test('all calibration paths use unmodified splits even after a short recovery interval', () => {
  const c=context(), base=race(), short=race('baseline',{recoveryMin:60});
  const a=dbOf([base]),b=dbOf([short]);
  assert.deepEqual(plain(c.fitnessCalResults(a)),plain(c.fitnessCalResults(b)));
  const learnedA=c.hxRunLearn([],a,{now}),learnedB=c.hxRunLearn([],b,{now});
  assert.equal(learnedA.k,learnedB.k);
  assert.equal(learnedB.items[0].pace,runKeys.reduce((sum,key)=>sum+short.splits[key].tempo,0)/8);
  assert.deepEqual(plain(c.popStations([{id:'owner',payload:a}],now)),plain(c.popStations([{id:'owner',payload:b}],now)));
});

test('explicit exclusion removes a result from estimates, running calibration, learned HYROX factor, population and backtesting', () => {
  const c=context(), included=race('eligible',{date:'2026-06-01'}), excluded=race('excluded',{date:'2026-10-01',excludeFromEstimate:true,total:10000,recoveryReport:{status:'insufficient'}});
  const db=dbOf([included,excluded]), saved=JSON.stringify(db), only=c.estimateRace([included],[],{},included.category,now), combined=c.estimateRace(db.hyrox._history,[],{},included.category,now);
  assert.deepEqual(numericEstimate(combined),numericEstimate(only));
  for (const key of ['runRefs','stRefs','zRefs']) assert.deepEqual(plain(combined[key].map(x=>x.h.id)),['eligible']);
  assert.equal(combined.confidenceRecovery.status,'uncertain');
  assert.equal(c.estScaled(excluded).complete,false);
  assert.equal(c.estScaled(excluded).excluded,true);
  assert.deepEqual(plain(c.fitnessCalResults(db).map(x=>x.id)),['eligible']);
  assert.deepEqual(plain(c.hxRunLearn([],db,{now}).items.map(x=>x.h.id)),['eligible']);
  assert.deepEqual(plain(c.popStations([{id:'owner',payload:db}],now)),plain(c.popStations([{id:'owner',payload:dbOf([included])}],now)));
  assert.ok(c.estimateBacktest(db,[],{now}).items.every(x=>x.h.id!=='excluded'));
  assert.equal(c.tmPaceCtx(db).hx.id,'eligible');
  assert.equal(JSON.stringify(db),saved);
});

test('excluding every result leaves history intact and reports insufficient reference data', () => {
  const c=context(), record=race('excluded',{excludeFromEstimate:true}), db=dbOf([record]);
  const result=c.estimateRace(db.hyrox._history,[],{},record.category,now);
  assert.equal(result.ok,false);
  assert.match(result.reason,/excluídos continuam no histórico/);
  assert.equal(c.fitnessCalResults(db).length,0);
  assert.equal(c.hxRunLearn([],db,{now}).n,0);
  assert.equal(c.popStations([{id:'owner',payload:db}],now),null);
  assert.equal(db.hyrox._history.length,1);
  assert.equal(c.tmPaceCtx(db).hx,null);
});

test('generic training frequency and isolated station records no longer gain fixed fatigue percentages', () => {
  const c=context(), db=dbOf([]), report={ok:true,pred:{'10k':{t:3000,t15:3000}},conf:'média',train:{metconWeek:0},trainings:[]};
  const base=c.hyroxFromTraining(report,db,'Individual Open');
  for (const frequency of [1,2,3,7]) assert.equal(c.hyroxFromTraining({...report,train:{metconWeek:frequency}},db,'Individual Open').T,base.T);
  db.hyrox.row={tempo:240};
  assert.equal(c.hyroxFromTraining(report,db,'Individual Open').stations.find(x=>x.k==='row').v,240);
  delete db.hyrox.row;db.prs.owner={remo:{valor:480,dist:2000}};
  assert.equal(c.hyroxFromTraining(report,db,'Individual Open').stations.find(x=>x.k==='row').v,240);
  const baseline=race(), refOnly=c.estimateRace([baseline],[],{},baseline.category,now), withSame=c.estimateRace([baseline],[],{row:{tempo:baseline.splits.row.tempo}},baseline.category,now);
  assert.equal(withSame.stations.find(x=>x.k==='row').v,refOnly.stations.find(x=>x.k==='row').v);
});

test('confidence uses only actual references and distinguishes unknown information from athlete reports', () => {
  const c=context(), record=race('a',{recoveryReport:{status:'recovered',source:'athlete_report'}});
  assert.equal(c.estRecoverySummary([record]).status,'reported_recovered');
  assert.equal(c.estRecoverySummary([record,race('b')]).status,'uncertain');
  assert.equal(c.estRecoverySummary([record,race('b',{recoveryReport:{status:'partial'}})]).status,'partial');
  const report=c.estRecoverySummary([record,race('b',{recoveryReport:{status:'insufficient'}})]);
  assert.equal(report.status,'insufficient');
  assert.equal(report.method,'qualitative_context_v1');
  assert.match(report.notes.join(' '),/não é uma equação validada/);
});

test('history keys invalidate cached estimates after split, category, flag and recovery-context edits', () => {
  const c=context(), original=race(), key=c.estHistoryKey([original]);
  for (const change of [r=>{r.splits.run_4.tempo+=10;},r=>{r.category='Individual Pro';},r=>{r.excludeFromEstimate=true;},r=>{r.stationShare=70;},r=>{r.recoveryMin=60;},r=>{r.recoveryReport={status:'insufficient'};},r=>{r.trainingContext={count:1,beforeDate:r.date,complete:false};},r=>{r.penaltySeconds=60;}]) {
    const changed=plain(original);change(changed);assert.notEqual(c.estHistoryKey([changed]),key);
  }
});

test('legacy or stale population snapshots cannot reintroduce excluded results', () => {
  const c=context(), db=dbOf([race()]);
  db.fitness={pop:{n:1,nRaces:1,factor:1.1,st:{row:.7}}};
  assert.equal(c.estPopulationFresh(db),false);
  const aggregate=c.popCalibration([{id:'owner',payload:db}]);
  db.fitness.pop={...aggregate,ownerSourceKey:c.estCalibrationKey(db)};
  assert.equal(c.estPopulationFresh(db),true);
  const originalKey=db.fitness.pop.ownerSourceKey;
  db.hyrox._history[0].excludeFromEstimate=true;
  assert.notEqual(c.estCalibrationKey(db),originalKey);
  assert.equal(c.estPopulationFresh(db),false);
  assert.equal(c.popCalibration([{id:'owner',payload:db}]).nRaces,0);
});

test('population recalibration ignores legacy own factors and factors based on edited references', () => {
  const c=context(), db=dbOf([race()]);
  db.fitness={cal:{n:2,own:1.1,global:1.1,results:[]}};
  assert.equal(c.popCalibration([{id:'owner',payload:db}]).n,0);
  db.fitness.cal={...db.fitness.cal,modelVersion:vm.runInContext('EST.modelVersion', c),sourceKey:c.estCalibrationKey(db)};
  assert.equal(c.popCalibration([{id:'owner',payload:db}]).n,2);
  const a=c.popCalibration([{id:'owner',payload:db}]);
  db.hyrox._history[0].splits.run_1.tempo++;
  const b=c.popCalibration([{id:'owner',payload:db}]);
  assert.equal(b.n,0);
  assert.notEqual(a.sourceKey,b.sourceKey);
});

test('memo keys include manual calibration edits and population updates', () => {
  const c=context(), db=dbOf([race()]), original=c.estEstimateKey(db);
  db.fitness={cal:{results:[{id:'run-result',date:'2026-08-01',d:10000,t:3000}]}};
  const withResult=c.estEstimateKey(db);assert.notEqual(withResult,original);
  db.fitness.cal.results[0].excludeFromEstimate=true;
  assert.notEqual(c.estEstimateKey(db),withResult);
  const excluded=c.estEstimateKey(db);db.fitness.pop={sourceKey:'new-cohort'};
  assert.notEqual(c.estEstimateKey(db),excluded);
});

test('saved predictions become unusable after a source edit or a population replacement', () => {
  const c=context(), db=dbOf([race()]);
  db.fitness={pred:{'5k':1500},hyrox:{T:5000}};
  assert.equal(c.estFitnessFresh(db),false);
  assert.deepEqual(plain(c.tmPaceCtx(db).pred),{});
  db.fitness={...db.fitness,modelVersion:vm.runInContext('EST.modelVersion', c),sourceKey:c.estCalibrationKey(db),populationKey:null};
  assert.equal(c.estFitnessFresh(db),true);
  assert.equal(c.tmPaceCtx(db).pred['5k'],1500);
  db.fitness.pop={...c.popCalibration([{id:'owner',payload:db}]),ownerSourceKey:c.estCalibrationKey(db)};
  assert.equal(c.estFitnessFresh(db),false);
  db.fitness.populationKey=db.fitness.pop.sourceKey;
  assert.equal(c.estFitnessFresh(db),true);
  db.hyrox._history[0].excludeFromEstimate=true;
  assert.equal(c.estFitnessFresh(db),false);
  assert.deepEqual(plain(c.tmPaceCtx(db).pred),{});
});

test('weekly summaries and coach references omit stale predictions while keeping real historical results', () => {
  const c=context({deskAid:()=> 'owner',sessionIndex:()=>[],regOf:()=>null,dayBR:x=>x,fmtDuration:String,lesaoAtiva:()=>null,metasAtivas:()=>[],otherEvents:()=>[]});
  vm.runInContext(singleFunction('deskMarks'),c);
  vm.runInContext(singleFunction('weekSummaryText'),c);
  const db=dbOf([race('excluded',{excludeFromEstimate:true})]);
  db.fitness={pred:{'5k':1500,'10k':3000,'21k':6500},hyrox:{T:5000}};
  assert.equal(c.deskMarks(db).some(row=>row[0]==='5 km (previsão)'),false);
  assert.equal(c.deskMarks(db).some(row=>row[0]==='Melhor Hyrox'),true);
  assert.doesNotMatch(c.weekSummaryText({name:'Atleta',payload:db}),/Previsões:|HYROX 5000/);
});

test('a cancelled population effect cannot commit a late read or start writes for the remaining athletes', async () => {
  let release;const readGate=new Promise(resolve=>{release=resolve;}), effects=[], calls=[], commits=[];
  const rows=[{id:'one',payload:dbOf([race('one')])},{id:'two',payload:dbOf([race('two')])}];
  const c=context({a:rows,client:{},t:()=>{throw new Error('cancelled state update');},useEffect:fn=>effects.push(fn),saveAthleteRow:async(id,mutate)=>{
    calls.push(id);await readGate;const payload=mutate(plain(rows.find(row=>row.id===id).payload));commits.push(id);return{id,payload};
  }});
  const start=source.indexOf('useEffect(()=>{if(!client||!a.length)return;const H=popCalibration(a);');
  const end=source.indexOf(',COACH_NAME.name=',start);
  assert.ok(start>=0&&end>start);
  vm.runInContext(source.slice(start,end),c);
  const cleanup=effects[0]();assert.deepEqual(calls,['one']);
  cleanup();release();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(commits,[]);assert.deepEqual(calls,['one']);
});

function renderEstimate(compact=false) {
  const nodes=[];
  const c=context({
    React:{Fragment:'fragment',createElement:(type,props,...children)=>{const node={type,props:props||{},children:children.flat(Infinity).filter(x=>x!==null&&x!==false&&x!==undefined)};nodes.push(node);return node;},useMemo:fn=>fn()},
    useState:x=>[typeof x==='function'?x():x,()=>{}],useEffect:()=>{},
    IS_PREVIEW:false,CURRENT_ROW:{id:'owner'},LS_USER:{id:'owner'},useActs:()=>[],lsGet:()=>null,
    fitnessReport:()=>({ok:false}),registrarEstimativa:()=>{},
    raceClock:seconds=>String(seconds),shortDay:x=>x,prettyDay:x=>x,pctPt:x=>String(x*100),fmtDelta:x=>String(x),
    EstimateBar:()=>null,hyroxLegOrder:()=>[...runKeys.map(id=>({id,label:id,type:'run'})),...stationKeys.map(id=>({id,label:id,type:'station'}))]
  });
  vm.runInContext(section('function RaceEstimate(', 'async function bpAdmin('),c);
  const db=dbOf([race('baseline',{recoveryMin:60,recoveryReport:{status:'insufficient',source:'athlete_report'}})]);
  c.RaceEstimate({db,compact});
  return nodes;
}

test('full and compact estimate display recovery confidence without a fabricated rested-time toggle', () => {
  for (const compact of [false,true]) {
    const nodes=renderEstimate(compact), text=nodes.flatMap(node=>node.children.filter(x=>typeof x==='string')).join(' ');
    assert.match(text,/recuperação insuficiente relatada/);
    assert.match(text,/confiança do modelo/);
    assert.equal(nodes.some(node=>node.type==='input'&&node.props.type==='checkbox'),false);
    assert.doesNotMatch(text,/Prova descansado|Corrijo a fadiga|sem a correção seria|com a correção seria/);
  }
});

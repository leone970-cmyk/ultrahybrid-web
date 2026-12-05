'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const model = require('../hyrox-team-strategy.js');
const keys = model.stations;
const sum = a => a.reduce((total,n)=>total+n,0);
const eq = (a,b) => assert.ok(Math.abs(a-b)<0.002,JSON.stringify([a,b]));
const base = {asOf:'2026-12-05',roxzoneSec:235,transitionSec:7};
function member(i, seconds, pace=250) {
  return {userId:'p'+i,displayName:'P'+i,performance:{basis:'individual',runPaceSec:pace,
    stationSeconds:Object.fromEntries(keys.map((key,j)=>[key, typeof seconds === 'function' ? seconds(j) : seconds])),
    source:{category:'Individual Open',kind:'race',date:'2026-10-01'}}};
}
function team(members) {return {format:members.length===4?'relay':'doubles',members,comparabilityConfirmed:true};}

test('doubles run together, use the slower sustainable pace, station shares and exact summed finishing time',()=>{
  const entry = team([member(1,180,250),member(2,300,300)]), saved=JSON.stringify(entry);
  const f=model.forecast(entry,base), balanced=model.forecast(entry,{...base,preset:'balanced'});
  assert.equal(f.ok,true); assert.equal(f.rows.length,8);
  for(const r of f.rows) {
    assert.deepEqual(r.runUserIds,['p1','p2']); assert.deepEqual(r.allocations.map(a=>a.share),[62.5,37.5]);
    assert.equal(r.stationSec,r.key==='wallball' ? 224.4 : 225); assert.match(r.runSource,/prova individual/);
  }
  eq(f.totals.runSec,2400); eq(f.totals.finishSec,2400+1799.4+242);
  assert.deepEqual(f.rows[0].stationDetails.map(d=>d.workQuantity),[625,375]);
  assert.deepEqual(f.rows[7].stationDetails.map(d=>d.workQuantity),[63,37]);
  assert.ok(f.totals.finishSec < balanced.totals.finishSec);
  assert.equal(JSON.stringify(entry),saved);
  f.strategy.stations[0].allocations[0].share=0; assert.equal(f.rows[0].allocations[0].share,62.5);
});

test('relay searches all assignments, keeps two whole blocks per person, allows consecutive blocks and mixed categories',()=>{
  const members=Array.from({length:4},(_,i)=>member(i,j=>Math.floor(j/2)===i?100:1000,220+i*9));
  members.forEach((m,i)=>{m.sex=i%2?'men':'women';m.performance.source.category='Individual Open '+m.sex;});
  const q=team(members); q.division='mixed';
  const f=model.forecast(q,base), balanced=model.forecast(q,{...base,preset:'balanced'});
  assert.ok(f.ok); assert.deepEqual(f.rows.map(r=>r.runUserIds[0]),['p0','p0','p1','p1','p2','p2','p3','p3']);
  f.rows.forEach((r,i)=>{assert.equal(r.allocations[0].share,100);assert.equal(r.runSec,220+9*Math.floor(i/2));});
  assert.match(f.rows[1].recovery,/consecutivo/);eq(f.totals.stationSec,800);
  assert.ok(f.totals.finishSec<balanced.totals.finishSec);
  members[0].sex='men';assert.equal(model.forecast(q,base).ok,false);
});

test('nominal-only marks create no individual station advantage and no fabricated running paces',()=>{
  const members=Array.from({length:4},(_,i)=>member(i,null,230+i*20));
  const q=team(members); const f=model.forecast(q,{asOf:base.asOf,subHour:true});
  assert.equal(f.ok,true);assert.equal(f.totals.populationStations,8);
  assert.equal(f.totals.roxzoneSource,'referência populacional'); assert.equal(f.goal.targetSec,3599);
  assert.deepEqual(f.rows.map(r=>r.runUserIds[0]),['p0','p1','p2','p3','p0','p1','p2','p3']);
  assert.ok(f.rows.every(r=>r.stationDetails[0].population && !r.comparable));
  members[0].performance.runPaceSec=null;
  const missing=model.forecast(q,{...base,subHour:true});assert.equal(missing.ok,false);assert.equal(missing.totals.finishSec,null);
  assert.equal(missing.goal.budget,null);
  const assumed=model.forecast(q,{...base,assumedRunPaceByMemberId:{p0:230}});
  assert.equal(assumed.ok,true);assert.match(assumed.rows[0].runSource,/hipótese/);
});

test('target budget and pace gap are distinct from expected finish, and explicit extra transitions counted once',()=>{
  const q=team([member(1,120),member(2,130)]), f=model.forecast(q,{...base,subHour:true,goalSec:3600});
  const g=f.goal,b=g.budget; assert.equal(g.targetSec,3599); eq(g.gapSec,f.totals.finishSec-3599);
  eq(sum(b.rows.flatMap(r=>[r.runSec,r.stationSec]))+b.roxzoneSec+b.transitionSec,3599);
  assert.equal(b.transitionSec,7); assert.equal(f.strategy.targetSec,3599); assert.equal(f.strategy.status,'draft');
  assert.deepEqual(f.rows,model.forecast(q,base).rows);
  assert.equal(model.forecast(q,{...base,goalSec:200}).goal.budget,null);
});

test('manual scenarios are distinct, reject invalid totals and relay counts, and keep the original record untouched',()=>{
  const q=team([member(0,120),member(1,150)]);
  const allocations=keys.map(key=>({key,allocations:[{userId:'p1',share:100}]}));
  const f=model.forecast(q,{...base,preset:'manual',allocations}); assert.equal(f.rows[3].stationSec,150);
  allocations[0].allocations[0].share=75;assert.equal(f.rows[0].allocations[0].share,100);
  assert.equal(model.forecast(q,{...base,preset:'manual',allocations}).ok,false);
  allocations[0].allocations[0].share=100;
  const relay=team([...q.members,member(2,150),member(3,140)]);
  assert.equal(model.forecast(relay,{...base,preset:'manual',allocations}).ok,false);
});

test('uses only compatible, timely local training; generic station estimates and collective race results cannot establish aptitude',()=>{
  const a=member(1,null),b=member(2,200);
  a.performance.basis='estimate';a.performance.sources={run:{kind:'personal-estimate'}};
  a.performance.stationSeconds.ski=10;a.performance.sources.ski={kind:'population'};
  const refs={p1:[
    {key:'ski',kind:'training',seconds:60,date:'2026-12-06',compatible:true},
    {key:'ski',kind:'training',seconds:61,date:'2026-05-01',compatible:true},
    {key:'ski',kind:'training',seconds:62,date:'2026-12-01',compatible:false},
    {key:'ski',kind:'training',seconds:180,date:'2026-12-01',compatible:true}
  ]};
  const f=model.forecast(team([a,b]),{...base,referencesByMemberId:refs});
  assert.equal(f.rows[0].stationDetails[0].seconds,180);assert.equal(f.rows[0].comparable,true);
  assert.match(f.rows[0].stationSource,/treino compatível/);assert.equal(f.rows[1].comparable,false);
  b.performance.basis='team';assert.equal(model.forecast(team([a,b]),base).totals.finishSec,null);
});

test('unconfirmed comparisons calculate a reference scenario and never attribute superior strength to one member',()=>{
  const q=team([member(1,100),member(2,1000)]);q.comparabilityConfirmed=false;
  const f=model.forecast(q,base);assert.ok(f.ok);assert.equal(f.totals.populationStations,8);
  assert.ok(f.rows.every(r=>r.allocations[0].share===50 && !r.comparable));
  assert.equal(model.forecast(q,{...base,allowPopulation:false}).totals.finishSec,null);
});

test('relay uses only known 1000 m erg marks without a global load confirmation',()=>{
  const q=team([member(0,130),member(1,150),member(2,190),member(3,170)]);
  q.comparabilityConfirmed=false;
  q.members[0].performance.sources={ski:{kind:'race',distanceM:1000,date:'2026-10-01'}};
  q.members[2].performance.sources={ski:{kind:'race',distanceM:1000,date:'2026-12-06'}};
  q.members[3].performance.sources={ski:{kind:'race',distanceM:1000,date:'2026-10-01',compatible:false}};
  const refs={p0:[
    {key:'row',kind:'station-pr',seconds:230,compatible:true,distanceM:1000},
    {key:'sled_push',kind:'station-pr',seconds:50,compatible:true,distanceM:1000}
  ],p1:[{key:'ski',kind:'station-pr',seconds:170,compatible:true,distanceM:500}]};
  const f=model.forecast(q,{...base,referencesByMemberId:refs});
  assert.deepEqual(f.rows.map(r=>r.runUserIds[0]),['p0','p1','p2','p3','p0','p1','p2','p3']);
  assert.equal(f.rows[0].stationSec,130);
  assert.equal(f.rows[4].stationSec,230);
  assert.equal(f.totals.populationStations,6);
  assert.ok(f.rows.every(r=>!r.comparable));
  const duo=team(q.members.slice(1,3));duo.comparabilityConfirmed=false;
  assert.ok(model.forecast(duo,{...base,referencesByMemberId:refs}).rows[0].stationDetails.every(d=>d.population));
  const shared=member(0,123);shared.performance.source.sourceId='race-101';
  const sharedResult=model.forecast({...q,members:[shared,...q.members.slice(1)]},base);
  assert.equal(sharedResult.rows[0].stationSec,123);
  shared.performance.source.event='Simulado de estreia';
  assert.ok(model.forecast({...q,members:[shared,...q.members.slice(1)]},base).rows[0].stationDetails[0].population);
});

test('uses only station-specific personal marks from the existing local database',()=>{
  const db={alunos:[{id:'person'}],prs:{person:{ski:{valor:220,dist:1000,unidade:'seg'},remo:{valor:500,dist:2000,unidade:'seg'},deadlift:{valor:160,unidade:'kg'}}},
    hyrox:{burpee:{tempo:180},lunge:{tempo:170,at:'2026-12-06'}}};
  const refs=model.ownReferences(db,base.asOf);assert.deepEqual(refs.map(r=>r.key),['ski','burpee']);
});

test('checks the category of a specific station when it differs from the source of the running pace',()=>{
  const a=member(0,120), b=member(1,300);
  a.performance.sources={sled_push:{kind:'race',category:'Individual Pro',date:'2026-10-05'}};
  const q=team([a,b]); q.category='Duplas Open';
  const f=model.forecast(q,base);
  assert.equal(f.rows[1].comparable,false);
  assert.equal(f.rows[1].stationDetails[0].population,true);
  assert.equal(f.rows[0].comparable,true);
  a.performance.sources.sled_push.compatible=true;
  assert.equal(model.forecast(q,base).rows[1].comparable,true);
});

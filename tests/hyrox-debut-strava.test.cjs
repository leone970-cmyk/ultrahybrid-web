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
    LS_USER:{id:'athlete'}, CURRENT_ROW:{id:'athlete'}, CTX:{gen:1}, LS_PERSONAL:['bp-acts-v1'],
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
  assert.ok(!('activities' in snapshot) && !('trainings' in snapshot) && !('stravaRuns' in snapshot));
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
  assert.doesNotMatch(coach.text,/Rodagem A|Rodagem B|Treino do coach/);
  assert.ok(Math.abs(c.hyroxDebutReference(db,null,'Individual Open',now).T-seconds)<2);
});

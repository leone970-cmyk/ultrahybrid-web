const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const before = html.indexOf('function hyroxPlanningMember('), after = html.indexOf('function TrainingApp(',before);
assert.ok(after > before && before >= 0);
const run = vm.createContext({
  HYROXTeamStrategy:require('../hyrox-team-strategy.js'),
  localDay:d=>d.toISOString().slice(0,10), debutRecentDay:()=>true, HX_TEAM_STATIONS:[['ski'],['row']],
  hyroxDebutReference:(db,live)=> live || null, legTime:(race,key)=>race.splits?.[key]?.tempo || 0
});
vm.runInContext(html.slice(before,after),run);
const now=Date.parse('2026-12-05T12:00:00Z');
const training={R:2400, stations:[{k:'ski',v:285,src:'referência'}],source:'Estimativa de treino'};
const row=(id,coach_id)=>({id,coach_id,name:id,payload:{notes:{secret:'must not be included'}}});
const trainer=row('trainer','trainer'), a=row('a','trainer'), b=row('b','trainer'), outsider=row('x','other');
test('simulação do treinador inclui só fichas autorizadas, sem contatos, dados brutos ou treinos de outra sessão',()=>{
  const result=run.hyroxLocalPlanningRoster([trainer,a,b,outsider],a,'trainer',true,training,now);
  assert.deepEqual(Array.from(result,r=>r.userId),['trainer','a','b']);
  assert.ok(result.every(r=>r.performance===null));
  assert.ok(!JSON.stringify(result).includes('must not be included'));
  assert.equal(run.hyroxLocalPlanningRoster([a,b],outsider,'trainer',true,null,now).length,0);
});
test('simulação de aluno utiliza somente sua ficha e referências reais, sem transformar estação populacional em habilidade individual',()=>{
  const [own]=run.hyroxLocalPlanningRoster([trainer,a,b,outsider],a,'a',false,training,now);
  assert.equal(own.userId,'a');
  assert.equal(own.performance.runPaceSec,300);
  assert.deepEqual(Object.keys(own.performance.stationSeconds),[]);
  assert.equal(run.hyroxLocalPlanningRoster([trainer,a,b],a,'b',false,training,now).length,0);
});
test('parciais de corrida de dupla, registros excluídos e resultados futuros não viram marcas individuais',()=>{
  const race={date:'2026-10-01',category:'Individual Pro',splits:Object.fromEntries(Array.from({length:8},(_,i)=>['run_'+(i+1),{tempo:260+i}]))};
  race.splits.ski={tempo:275};
  const record={...a,payload:{hyrox:{_history:[
    {...race,category:'Duplas Pro',date:'2026-11-01',splits:{ski:{tempo:10}}},
    {...race,excludeFromEstimate:true,date:'2026-11-15',splits:{ski:{tempo:20}}},
    {...race,date:'2026-12-30',splits:{ski:{tempo:30}}},race]}}};
  const [own]=run.hyroxLocalPlanningRoster([],record,'a',false,null,now);
  assert.equal(own.performance.runPaceSec,263.5);
  assert.equal(own.performance.stationSeconds.ski,275);
  assert.equal(own.performance.sources.ski.distanceM,1000);
  assert.equal(own.performance.runSeconds.length,8);
  assert.ok(!Object.hasOwn(own.performance.stationSeconds,'row'));
});
test('um PR exato do ergômetro entra com procedência mesmo sem ritmo conhecido; marcas de distância diferente e futuras ficam de fora',()=>{
  const record={...a,payload:{alunos:[{id:'inner'}],prs:{inner:{
    ski:{valor:230,dist:1000,unidade:'seg'},remo:{valor:500,dist:2000,unidade:'seg'}}}}};
  let [entry]=run.hyroxLocalPlanningRoster([],record,'a',false,null,now);
  assert.equal(entry.performance,null);
  assert.equal(entry.references.length,1);
  assert.equal(entry.references[0].key,'ski');
  assert.equal(entry.references[0].seconds,230);
  assert.match(entry.references[0].label,/sem data/);
  record.payload.prs.inner.ski.at='2026-12-08';
  [entry]=run.hyroxLocalPlanningRoster([],record,'a',false,null,now);
  assert.equal(entry.references.length,0);
});

test('authorized personal roster retains both training and individual race paces and identifies which is current',()=>{
  const previous=run.debutRecentDay;
  try {
    run.debutRecentDay=()=>false;
    const race={date:'2026-04-25',category:'Individual Pro',splits:Object.fromEntries(
      [...Array.from({length:8},(_,i)=>['run_'+(i+1),{tempo:286}]),['ski',{tempo:232}],['row',{tempo:248}]])};
    const record={...a,payload:{hyrox:{_history:[race]}}};
    const currentTraining={R:8*469,stations:[],source:'Previsão de 10 km sincronizada na ficha · 2026-12-05'};
    const entry=run.hyroxPlanningMember(record,currentTraining,now);
    assert.equal(entry.performance.runPaceSec,469);
    assert.deepEqual(Array.from(entry.runOptions,o=>[o.id,o.pace,o.meta.date]),[
      ['training',469,'2026-12-05'],['race',286,'2026-04-25']]);
    assert.ok(entry.runOptions[1].runSeconds.every(n=>n===286));
    assert.equal(entry.runOptions[0].runSeconds,undefined);
    run.debutRecentDay=()=>true;
    assert.equal(run.hyroxPlanningMember(record,currentTraining,now).runOptions[0].id,'race');
    race.excludeFromEstimate=true;
    assert.equal(run.hyroxPlanningMember(record,currentTraining,now).runOptions.length,0);
    const outsiders=run.hyroxLocalPlanningRoster([trainer,record],record,'other-account',false,currentTraining,now);
    assert.equal(outsiders.length,0);
  } finally {run.debutRecentDay=previous;}
});

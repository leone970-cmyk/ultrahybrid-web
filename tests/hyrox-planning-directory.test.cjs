'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const app = fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const component = fs.readFileSync(path.join(__dirname,'../components/hyrox-teams-ui.js'),'utf8');
const ctx = vm.createContext({HX_TEAM_STATIONS:[['ski'],['row']]});
vm.runInContext(app.slice(app.indexOf('function hyroxLocalPlanningRoster('),app.indexOf('function TrainingApp(')),ctx);
vm.runInContext(component.slice(component.indexOf('async function hxPlanningContacts('),component.indexOf('function HyroxTeams(')),ctx);
const copy = obj=>JSON.parse(JSON.stringify(obj));
const ids = people => [...people].map(m=>m.userId);

test('as rotas Pace e Meu Hyrox mostram a carteira do coach no modo atleta da própria conta', () => {
  const coach={id:'coach',role:'coach'}, own={id:'coach',_as:'athlete',name:'Leone William'}, cam={id:'p2',coach_id:'coach',name:'Camila'}, stranger={id:'p3',coach_id:'other'};
  const rows=[own,cam,stranger];
  const authorized=ctx.hyroxCoachPlanningRows(coach,'coach',own,rows);
  const names=ctx.hyroxLocalPlanningRoster(authorized,own,'coach',Array.isArray(authorized),null);
  assert.deepEqual([...names].map(p=>p.displayName),['Leone William','Camila']);
  assert.equal(ctx.hyroxCoachPlanningRows(coach,'other',own,rows),null);
  assert.equal(ctx.hyroxCoachPlanningRows({id:'coach',role:'aluno'},'coach',own,rows),null);
  assert.equal(ctx.hyroxCoachPlanningRows(coach,'coach',{...cam,_as:'athlete'},rows),null);
  assert.equal(ctx.hyroxCoachPlanningRows(coach,'coach',cam,rows),rows);
  assert.deepEqual(ids(ctx.hyroxLocalPlanningRoster(null,own,'coach',false,null)),['coach']);
  assert.match(app,/planningRows:hyroxCoachPlanningRows\(n,e\.user\.id,i,r\)/);
  assert.match(app,/LS_USER\.id,Array\.isArray\(planningRows\),live/);
  assert.equal((app.match(/db:m,planningRoster:planningOptions/g)||[]).length,2);
  assert.ok(app.includes(component.trim()));
});

test('o cenário privado encontra parceiros e candidatos autorizados antes de abrir uma equipe, inclusive se ela estiver completa', async () => {
  const me='member'; const teams=[{id:'full',ownerId:me,memberCount:2,capacity:2},{id:'other',ownerId:'p2'}];
  const calls=[];
  const request=async(action,{teamId})=>{
    calls.push([action,teamId]);
    if(action==='roster')return {userId:me,teamId,candidates:[{userId:'p2',displayName:'Parceiro'}, {userId:'p3',displayName:'Nome do clube',performance:{basis:'manual',runPaceSec:111}}]};
    return {userId:me,team:{id:teamId,members:[{userId:me,displayName:'Eu'},teamId==='full' ? {userId:'p2',displayName:'Camila',performance:{basis:'individual',runPaceSec:252,stationSeconds:{ski:230,secret:'privado'},context:'privado',source:{date:'2026-12-01',private:'privado'}}} : {userId:'p4',displayName:'Integrante'}]}};
  };
  const directory=await ctx.hxPlanningContacts(teams,me,request,()=>true);
  assert.equal(directory.incomplete,false);
  assert.deepEqual(calls,[['detail','full'],['detail','other'],['roster','full']]);
  assert.deepEqual(ids(directory.people),['p2','p4','p3']);
  assert.equal(directory.people[0].performance.runPaceSec,252);
  assert.equal(directory.people[2].performance,null);
  assert.ok(!JSON.stringify(directory.people).includes('privado'));
  const local=[{userId:me,isCurrent:true},{userId:'p2',references:[{key:'ski'}],displayName:'Camila local',performance:{runPaceSec:260}}];
  const merged=copy(ctx.hxPlanningContactsWithLocal(local,directory.people));
  assert.equal(merged.length,4);assert.deepEqual(merged[1],local[1]);
});

test('aluno só obtém rostos das suas equipes e descarta respostas de vínculo revogado, time trocado ou sessão encerrada', async () => {
  const teams=[{id:'a',ownerId:'other'},{id:'b',ownerId:'other'},{id:'c',ownerId:'other'},{id:'d',ownerId:'other'}];
  const ask=async(action,{teamId})=>{
    assert.equal(action,'detail');
    if(teamId==='a')throw Error('revogado');
    return {userId:teamId==='b'?'other':'me',team:{id:teamId==='c'?'bad':'d',members:[{userId:'estranho',displayName:'Outro'}]}};
  };
  const result=await ctx.hxPlanningContacts(teams,'me',ask,()=>true);
  assert.ok(result.incomplete);assert.deepEqual(ids(result.people),[]);
  assert.deepEqual(ids((await ctx.hxPlanningContacts(teams,'me',ask,()=>false)).people),[]);
  let calls=0; const blank=await ctx.hxPlanningContacts([],'me',()=>{calls++;},()=>true);
  assert.equal(calls,0);assert.deepEqual(ids(blank.people),[]);
});

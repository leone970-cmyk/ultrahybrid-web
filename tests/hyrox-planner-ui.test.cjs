const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const model = require("../hyrox-team-strategy.js");
const h = (type, props, ...children) => ({type,props:props || {},children});

function mount(component, props) {
  const state = new Map();
  let current = "";
  let index = 0;
  function slot(initial) {
    const id = current + ":" + index++;
    if (!state.has(id)) state.set(id,typeof initial === "function" ? initial() : initial);
    return [state.get(id),v=>state.set(id,typeof v==="function" ? v(state.get(id)) : v)];
  }
  const context = vm.createContext({HYROXTeamStrategy:model,React:{createElement:h,useState:slot,useRef:v=>slot({current:v})[0],
    useEffect:()=>{},useMemo:fn=>fn(),Fragment:"test-fragment"}});
  vm.runInContext(fs.readFileSync(path.resolve(__dirname,"../hyrox-planner-ui.js"),"utf8"),context);
  function walk(node,id) {
    if (node == null || typeof node==="boolean") return "";
    if (Array.isArray(node)) return node.map((n,i)=>walk(n,id+"."+i));
    if (typeof node!=="object") return String(node);
    if (typeof node.type==="function") {
      current=id+"/"+node.type.name+":"+String(node.props.key || "");index=0;
      return walk(node.type(node.props),current);
    }
    return {...node,children:node.children.map((n,i)=>walk(n,id+"."+i))};
  }
  const render = ()=>walk(h(context[component],props),"root");
  function list(node) {
    return typeof node==="string" ? [] : Array.isArray(node) ? node.flatMap(list) : [node,...node.children.flatMap(list)];
  }
  function text(node) {
    return typeof node==="string" ? node : Array.isArray(node) ? node.map(text).join("") : node.children.map(text).join("");
  }
  function field(label,value,n=0) {
    const wrap = list(render()).filter(x=>x.type==="label" && text(x.children[0])===label)[n];
    assert.ok(wrap,label);
    const input = list(wrap).find(x=>x.type==="select" || x.type==="input");
    input.props.onChange({target:{value,checked:value}});
  }
  return {render,list,text,field,nodes:()=>list(render()),content:()=>text(render())};
}
test("private mixed doubles can combine a profile without a pace and an external 5 km test, without any share action",()=>{
  const roster = [{userId:"current",displayName:"Atleta local",isCurrent:true,performance:null}];
  const before=JSON.stringify(roster);
  const screen=mount("HyroxTeamPlanner",{roster,own:true,convertTest:(km,t)=>t/km+30,onReview:()=>assert.fail("private plan shared")});
  assert.equal(screen.nodes().filter(n=>n.type==="select" && n.props.value==="app").length,1);
  screen.field("Ritmo de corrida no HYROX (m:ss/km)","4:45",0);
  screen.field("Nome ou apelido","Visitante");
  screen.field("Referência de corrida","test",1);
  screen.field("Tempo no teste","25:00");
  const text=screen.content();
  assert.match(text,/Ritmo HYROX estimado 5:30\/km/);
  assert.match(text,/RUN 8 \+ Wall Balls/);
  assert.match(text,/Atleta local \+ Visitante/);
  assert.doesNotMatch(text,/Revisar plano da equipe/);
  assert.equal(JSON.stringify(roster),before);
});
test("personal time target and base stay distinct",()=>{
  const mark={T:4200,R:2400,S:1600,Z:200,runs:Array(8).fill(300),stations:[]};
  const screen=mount("HyroxGoalPanel",{estimate:mark,division:"Individual Open"});
  assert.match(screen.content(),/É preciso ganhar 10:01/);
  screen.field("Meta de prova","custom");
  screen.field("Tempo-alvo","1:12:00");
  assert.match(screen.content(),/2:00 de margem/);
  assert.equal(mark.T,4200);
  assert.deepEqual(mark.runs,Array(8).fill(300));
});
test("a prior doubles running total supplies a contextual pace in a private relay only when the profile lacks a pace",()=>{
  const roster=[{userId:"member",displayName:"Titular",isCurrent:true,performance:null},
    {userId:"known",displayName:"Atleta medido",performance:{basis:"individual",runPaceSec:265,source:{kind:"race",date:"2020-01-01"}}}];
  const original=JSON.stringify(roster);
  const screen=mount("HyroxTeamPlanner",{roster,own:true,convertTest:()=>assert.fail("Doubles time is already a race running time")});
  screen.field("Formato da prova","relay");
  screen.field("Referência de corrida","doubles",0);
  for(const value of ["0:00","7:59","4:00:01","38:60"]) {
    screen.field("Tempo total das 8 corridas",value);
    assert.match(screen.content(),/precisa da soma das oito corridas/);
  }
  for(const value of ["8:00","4:00:00","38:56"]) {
    screen.field("Tempo total das 8 corridas",value);
    assert.doesNotMatch(screen.content(),/precisa da soma das oito corridas/);
  }
  for(let i=0;i<3;i++) screen.field("Ritmo de corrida no HYROX (m:ss/km)","5:00",i);
  assert.match(screen.content(),/A dupla correu junta a 4:52\/km/);
  assert.match(screen.content(),/Titular: ritmo observado em dupla/);
  assert.match(screen.content(),/RUN 8 \+ Wall Balls/);
  assert.match(screen.content(),/8 estaç/);
  screen.field("Atleta disponível nesta ficha","known");
  assert.doesNotMatch(screen.content(),/Tempo total das 8 corridas/);
  assert.match(screen.content(),/4:25\/km/);
  assert.equal(JSON.stringify(roster),original);
});
test("doubles running evidence cannot set a station",()=>{
  const members=["a","b"].map(userId=>({userId,performance:{basis:"manual",runPaceSec:300,
    stationSeconds:{ski:80},sources:{run:{kind:"doubles-run"},ski:{kind:"doubles-run"}},source:{}}}));
  const plan=model.forecast({format:"doubles",comparabilityConfirmed:true,members},{roxzoneSec:245});
  assert.equal(plan.ok,true);
  assert.equal(plan.rows[0].comparable,false);
  assert.ok(plan.rows[0].stationDetails.every(d=>d.population));
});
test("official relay and doubles options change with format, without guessing a division",()=>{
  const screen=mount("HyroxTeamPlanner",{roster:[],own:false});
  assert.match(screen.content(),/Dupla mista/);
  assert.doesNotMatch(screen.content(),/Dupla mista Pro/);
  screen.field("Divisão da prova","mixed");
  assert.match(screen.content(),/1 mulher e 1 homem/);
  screen.field("Formato da prova","relay");
  assert.match(screen.content(),/2 mulheres e 2 homens/);
  const labels=screen.nodes().filter(n=>n.type==="option").map(screen.text);
  assert.ok(labels.includes("Quarteto masculino"));
  assert.ok(!labels.some(s=>s.includes("Quarteto") && s.includes("Pro")));
});
test("private mode uses only opened-team members and scoped candidate names, alongside an external athlete",()=>{
  const team={id:"visible",format:"doubles",name:"Equipe exemplo",members:[
    {userId:"self",displayName:"Atleta local",performance:null},
    {userId:"teammate",displayName:"Colega compartilhado",performance:{basis:"individual",runPaceSec:265,source:{}}}
  ]};
  const props={team,own:true,roster:[{userId:"self",displayName:"Atleta local",isCurrent:true}],
    clubRoster:{teamId:"visible",candidates:[{userId:"candidate",displayName:"Colega cadastrado",performance:{basis:"individual",runPaceSec:210}}]},
    onReview:()=>assert.fail("private simulation must not open shared editor")};
  const screen=mount("HyroxTeamPlanner",props);
  screen.field("Onde planejar","private");
  screen.field("Atleta disponível nesta ficha","teammate");
  screen.field("Nome ou apelido","Atleta externo");
  screen.field("Ritmo de corrida no HYROX (m:ss/km)","5:00");
  assert.match(screen.content(),/Colega compartilhado \+ Atleta externo/);
  screen.field("Atleta disponível nesta ficha","candidate");
  assert.match(screen.content(),/Informe um ritmo ou teste para simular com este atleta/);
  assert.doesNotMatch(screen.content(),/3:30\/km/);
  const stale=mount("HyroxTeamPlanner",{...props,clubRoster:{...props.clubRoster,teamId:"outra"}});
  stale.field("Onde planejar","private");
  assert.doesNotMatch(stale.content(),/Colega cadastrado/);
  assert.match(stale.content(),/Colega compartilhado/);
});

test('a private relay switches between dated training and race paces without changing the profile or shared team',()=>{
  const training={id:'training',pace:469,meta:{kind:'personal-estimate',date:'2026-12-05',label:'Resumo de 10 km'}};
  const race={id:'race',pace:286,meta:{kind:'race',date:'2026-04-25',label:'8 corridas da prova individual',category:'Individual Pro'},
    runSeconds:Array(8).fill(286)};
  const roster=[{userId:'self',isCurrent:true,displayName:'Atleta A',runOptions:[training,race],
    ownRunEvidence:'Duas corridas do Strava. Última corrida elegível em 03/12/2026.',
    performance:{basis:'estimate',runPaceSec:469,sources:{run:training.meta},stationSeconds:{},source:{}}}];
  const unchanged=JSON.stringify(roster);
  const screen=mount('HyroxTeamPlanner',{roster,own:true,onReview:()=>assert.fail('private scenario shared')});
  screen.field('Formato da prova','relay');
  screen.field('Divisão da prova','mixed');
  for(let i=0;i<3;i++) screen.field('Ritmo de corrida no HYROX (m:ss/km)','4:10',i);
  const select = () => screen.nodes().find(n=>n.type==='select' && n.children.flat(Infinity).some(o=>o?.props?.value==='race'));
  assert.equal(select().props.value,'training');
  assert.match(screen.content(),/Última corrida elegível em 03\/12\/2026/);
  assert.match(screen.content(),/05\/12\/2026 · 7:49\/km \(padrão\)/);
  assert.match(screen.content(),/25\/04\/2026 · 4:46\/km/);
  const total=()=>screen.content().match(/ · total ([\d:]+)/)[1];
  const slow=total();
  screen.field('Base de corrida','race');
  assert.equal(select().props.value,'race');
  assert.doesNotMatch(screen.content(),/Última corrida elegível/);
  const fast=total();
  const secs=t=>t.split(':').reduce((n,v)=>60*n+Number(v),0);
  assert.ok(secs(fast)<secs(slow),slow+' → '+fast);
  assert.match(screen.content(),/Atleta A: prova individual/);
  screen.field('Base de corrida','training');
  assert.equal(total(),slow);
  assert.match(screen.content(),/Última corrida elegível em 03\/12\/2026/);
  assert.equal(JSON.stringify(roster),unchanged);
});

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

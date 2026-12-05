/* Classic script for the Meu Hyrox planner. */
(function (root) {
  "use strict";

  const h = (...args) => root.React.createElement(...args);
  const stations = [
    ["ski", "SkiErg"], ["sled_push", "Sled Push"], ["sled_pull", "Sled Pull"],
    ["burpee", "Burpee Broad Jumps"], ["row", "Remo"], ["farmers", "Farmers Carry"],
    ["lunge", "Sandbag Lunges"], ["wallball", "Wall Balls"]
  ];
  const positive = n => Number.isFinite(n) && n > 0;
  const sum = values => values.reduce((a, b) => a + b, 0);
  const pad = n => String(n).padStart(2, "0");
  const divisions = {
    doubles:[["women-open","Dupla feminina","Open","women"],["men-open","Dupla masculina","Open","men"],["mixed","Dupla mista","Open","mixed"],
      ["women-pro","Dupla feminina Pro","Pro","women"],["men-pro","Dupla masculina Pro","Pro","men"]],
    relay:[["women","Quarteto feminino","Relay","women"],["men","Quarteto masculino","Relay","men"],["mixed","Quarteto misto","Relay","mixed"]]
  };
  function DivisionField({format,value,change}) {
    const options = divisions[format], selected = options.find(d=>d[0]===value);
    const sex = selected?.[3];
    const composition = format==="relay" ? {mixed:"2 mulheres e 2 homens",men:"4 homens",women:"4 mulheres"} : {mixed:"1 mulher e 1 homem",men:"2 homens",women:"2 mulheres"};
    return h("div",null,field("Divisão da prova",h("select",{value:selected?.[0] || "",onChange:e=>change(e.target.value)},
      h("option",{value:""},"Ainda não informada"),options.map(d=>h("option",{key:d[0],value:d[0]},d[1])))),
      sex && h("p",{className:"uh-plan-note"},"Composição prevista na divisão: " + composition[sex] + ". ",
        h("a",{href:"https://maintain.hyrox.com/rulebooks/HYROX_Rulebook"+(format === "relay"?"Relay":"Doubles")+"_EN.pdf#page=8",target:"_blank",rel:"noopener noreferrer"},"Regulamento 26/27")));
  }
  function declaredDivision(team) {
    const text = String(team.division || team.category || "").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
    const sex = /mixed|mist[ao]/.test(text) ? "mixed" : /women|feminin/.test(text) ? "women" : /\bmen\b|masculin/.test(text) ? "men" : "";
    const level = /\bpro\b/i.test(String(team.category || "")) ? "Pro" : "Open";
    return divisions[team.format].find(d => d[3]===sex && (team.format==="relay" || d[2]===level))?.[0] || "";
  }

  function clock(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "—";
    const t = Math.round(sec), min = Math.floor(t / 60), tail = pad(t % 60);
    return min >= 60 ? Math.floor(min / 60) + ":" + pad(min % 60) + ":" + tail : min + ":" + tail;
  }
  function seconds(value) {
    if (!value || !String(value).trim()) return null;
    const parts = String(value).trim().split(":");
    if (parts.length < 2 || parts.length > 3 || !/^\d{1,3}$/.test(parts[0]) ||
        !parts.slice(1).every(p => /^[0-5]\d$/.test(p))) return NaN;
    return parts.reduce((prev, p) => 60 * prev + Number(p), 0);
  }
  function field(label, control) {
    return h("label", {className:"tool-field"}, label, control);
  }
  function entry(label, value, update, placeholder = "m:ss") {
    return field(label, h("input", {value, placeholder, maxLength:12, onChange:e=>update(e.target.value)}));
  }
  function timingIssue(label, raw, allowZero = false) {
    if (raw == null || !String(raw).trim()) return null;
    const sec = seconds(raw);
    return (!Number.isFinite(sec) || (!allowZero && sec === 0)) ? label + " precisa de um tempo válido em m:ss ou h:mm:ss." : null;
  }
  function GoalInput({mode, setMode, value, setValue}) {
    return h("div", {className:"uh-goal-grid"},
      field("Meta de prova", h("select", {value:mode,onChange:e=>setMode(e.target.value)},
        h("option",{value:"sub"},"Sub-1h (59:59)"), h("option",{value:"custom"},"Outro tempo"),
        h("option",{value:"none"},"Sem meta"))),
      mode === "custom" && entry("Tempo-alvo",value,setValue,"1:05:00"));
  }
  function target(mode, raw) {
    return mode === "sub" ? 3599 : mode === "custom" && positive(seconds(raw)) ? seconds(raw) : null;
  }
  function gapText(secondsGap) {
    if (!Number.isFinite(secondsGap)) return "";
    const rounded = Math.round(secondsGap);
    return rounded === 0 ? "A previsão coincide com a meta." : rounded > 0 ?
      "É preciso ganhar " + clock(rounded) + " sobre a previsão." :
      "A previsão tem " + clock(-rounded) + " de margem para a meta.";
  }
  function Table({caption, columns, rows}) {
    return h("div", {className:"uh-plan-scroll"}, h("table",null,
      h("caption",null,caption),
      h("thead",null,h("tr",null,columns.map(s=>h("th",{scope:"col",key:s},s)))),
      h("tbody",null,rows.map((r,i)=>h("tr",{key:i},r.map((cell,j)=>
        j ? h("td",{key:j},cell) : h("th",{key:j,scope:"row"},cell)))))));
  }
  const css = ".uh-plan{margin:14px 0;min-width:0;color:inherit}.uh-plan *{box-sizing:border-box}.uh-plan label{min-width:0}.uh-plan select,.uh-plan input:not([type=checkbox]){width:100%;max-width:100%;min-width:0}.uh-plan details{margin:10px 0}.uh-plan summary{cursor:pointer;font-weight:650}.uh-plan p{margin:7px 0;line-height:1.45}.uh-plan h4,.uh-plan h5{margin:12px 0 6px}.uh-goal-grid,.uh-person-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(153px,100%),1fr));gap:9px;margin:10px 0}.uh-plan-scroll{overflow:auto}.uh-plan table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums;font-size:.9em}.uh-plan th,.uh-plan td{padding:5px;text-align:left;vertical-align:top}.uh-plan caption{text-align:left;font-weight:650;margin:8px 0}.uh-plan tbody tr:nth-child(odd){background:color-mix(in srgb,currentColor 6%,transparent)}.uh-plan .uh-plan-note{font-size:.9em}.uh-plan button{margin:5px 4px 5px 0}.uh-plan fieldset{min-width:0;margin:10px 0;padding:8px 10px;border:1px solid color-mix(in srgb,currentColor 25%,transparent);border-radius:8px}.uh-plan legend{padding:0 5px}.uh-plan-choice{display:flex;align-items:flex-start;gap:8px}.uh-plan-choice input{width:auto;flex:none;margin-top:4px}";

  function HyroxGoalPanel({estimate, division}) {
    const {useState} = root.React;
    const [mode,setMode] = useState("sub"), [goal,setGoal] = useState("");
    if (!/^Individual\b/i.test(String(division || "")) || !estimate || !positive(estimate.T) ||
        !Array.isArray(estimate.runs) || estimate.runs.length !== 8 || !estimate.runs.every(positive)) return null;
    const total = estimate.T, runs = estimate.runs, runSum = sum(runs), targetSec = target(mode,goal);
    const nonRun = total - runSum;
    const stationTimes = new Map((estimate.stations || []).map(s=>[s.k,s.v]));
    const possibleRun = targetSec === null ? null : targetSec - nonRun;
    const stationSum = Number.isFinite(estimate.S) ? estimate.S : null;
    return h("details",{className:"uh-plan"},
      h("summary",null,"Meta individual e estratégia por etapa"), h("style",null,css),
      h("p",null,"Previsão base " + clock(total) + " · corridas " + clock(runSum) +
        (positive(stationSum) ? " · estações " + clock(stationSum) : "") +
        (Number.isFinite(estimate.Z) ? " · Roxzone " + clock(estimate.Z) : "") + "."),
      h(GoalInput,{mode,setMode,value:goal,setValue:setGoal}),
      mode === "custom" && timingIssue("Meta",goal) && h("p",{role:"alert"},timingIssue("Meta",goal)),
      targetSec !== null && h("p",null,h("strong",null,gapText(total-targetSec))),
      positive(possibleRun) ? h("p",null,"Mantendo o tempo das estações e transições, sobram " + clock(possibleRun) +
        " para correr: " + clock(possibleRun/8) + " em média por trecho. As metas abaixo preservam a proporção de cada corrida na previsão.") :
        targetSec !== null && h("p",null,"As estações e transições já consomem o tempo-alvo. Para alcançá-lo, também seria preciso reduzir essa parte da prova."),
      h(Table,{caption:"Distribuição individual",columns:["Trecho","Corrida base",...(positive(possibleRun)?["Corrida para a meta"]:[]),"Estação seguinte","Estação base"],
        rows:stations.map(([key,label],i)=>["RUN " + (i+1),clock(runs[i]),...(positive(possibleRun)?[clock(runs[i]*possibleRun/runSum)]:[]),label,clock(stationTimes.get(key))])}));
  }

  function blankMember(index) {
    return {origin:"outside", profile:"", name:"", runMode:"pace", km:"5", testTime:"", pace:"", doublesRunTime:"", stationTimes:{}, slot:index};
  }

  function doublesPace(value) {
    const total = seconds(value);
    return Number.isFinite(total) && total >= 8*60 && total <= 8*1800 ? total/8 : null;
  }

  function chosenRun(profile,slot) {
    const options = profile?.runOptions;
    return Array.isArray(options) && options.length === 2 ?
      options.find(option=>option.id===slot.runBasis) || options[0] : null;
  }
  function runOptionLabel(option) {
    const date = option.meta.date.split("-").reverse().join("/");
    return option.meta.label + " · " + date + " · " + clock(option.pace) + "/km";
  }
  function memberData(slot, roster, division, convertTest) {
    const profile = slot.origin==="app" && roster.find(r=>r.userId === slot.profile);
    const test = slot.runMode==="test";
    let pace = seconds(slot.pace);
    let runSource = {kind:"hypothetical",label:"ritmo informado para este cenário"};
    if (test) {
      pace = typeof convertTest==="function" && positive(seconds(slot.testTime)) ? convertTest(Number(slot.km),seconds(slot.testTime),division) : null;
      runSource = {kind:"personal-estimate",label:"estimativa a partir de " + slot.km + " km em " + slot.testTime};
    } else if (slot.runMode==="doubles") {
      pace = doublesPace(slot.doublesRunTime);
      runSource = {kind:"doubles-run",label:"oito corridas em " + slot.doublesRunTime};
    }
    if (profile) {
      const usable = ["estimate","individual","manual"].includes(profile.performance?.basis);
      let performance = usable ? profile.performance : {basis:"manual",stationSeconds:{},source:{kind:"manual"}};
      const choice = chosenRun(profile,slot);
      if (choice) {
        performance = {...performance, basis:choice.id==="race" ? "individual" : "estimate",
          runPaceSec:choice.pace,runSeconds:choice.runSeconds,
          sources:{...performance.sources,run:choice.meta},
          source:{...performance.source,kind:choice.id==="race" ? "race" : "estimate",
            category:choice.meta.category || "",date:choice.meta.date,event:choice.meta.label}};
      }
      if (!positive(performance.runPaceSec) && positive(pace)) {
        performance = {...performance,runPaceSec:pace,sources:{...performance.sources,run:runSource}};
      }
      return {userId:profile.userId,displayName:profile.displayName,performance};
    }
    return {userId:"manual-slot-" + slot.slot,displayName:slot.name.trim() || "Atleta " + (slot.slot+1),
      performance:{schema:1,basis:"manual",runPaceSec:pace,sources:{run:runSource},
        stationSeconds:Object.fromEntries(stations.map(([key])=>[key,seconds(slot.stationTimes[key])])),
        source:{kind:"manual",category:division,event:"Simulação privada",date:"",sourceId:""}}};
  }

  function MemberForm({slot, roster, used, onChange, pace}) {
    const selected = slot.origin==="app" && roster.find(p=>p.userId === slot.profile);
    const standalone = slot.origin==="outside";
    const measured = selected && ["estimate","individual","manual"].includes(selected.performance?.basis) && positive(selected.performance.runPaceSec);
    const choice = chosenRun(selected,slot);
    const update = patch => onChange({...slot,...patch});
    return h("fieldset",null,h("legend",null,"Atleta " + (slot.slot + 1)),
      field("Origem do atleta " + (slot.slot+1),h("select",{value:slot.origin,onChange:e=>onChange({...blankMember(slot.slot),origin:e.target.value})},
        h("option",{value:"outside"},"Pessoa de fora / sem cadastro"),h("option",{value:"app",disabled:!roster.length},"Atleta do app"))),
      slot.origin==="app" && field("Atleta disponível nesta ficha",h("select",{value:slot.profile,onChange:e=>onChange({...blankMember(slot.slot),origin:"app",profile:e.target.value})},
        h("option",{value:""},"Escolher atleta do app"),
        roster.map(person=>h("option",{key:person.userId,value:person.userId,disabled:used.includes(person.userId) && person.userId!==slot.profile},person.displayName)))),
      choice && field("Base de corrida",h("select",{value:choice.id,onChange:e=>update({runBasis:e.target.value})},
        selected.runOptions.map((option,index)=>h("option",{key:option.id,value:option.id},
          runOptionLabel(option) + (index===0 ? " (padrão)" : ""))))),
      selected && !choice && h("p",{className:"uh-plan-note"},(selected.sourceLabel || "Referência da ficha disponível.") +
        (measured ? " · Corrida de referência " + clock(selected.performance.runPaceSec) + "/km." : " · Informe um ritmo ou teste para simular com este atleta.")),
      selected?.ownRunEvidence && (choice ? choice.id==="training" : selected.performance?.sources?.run?.kind==="personal-estimate") &&
        h("p",{className:"uh-plan-note"},selected.ownRunEvidence),
      (standalone || selected && !measured) && h(root.React.Fragment,null,
        h("div",{className:"uh-person-grid"},standalone && field("Nome ou apelido",h("input",{value:slot.name,maxLength:65,onChange:e=>update({name:e.target.value}),placeholder:"Atleta " + (slot.slot+1)})),
          field("Referência de corrida",h("select",{value:slot.runMode,onChange:e=>update({runMode:e.target.value})},
            h("option",{value:"pace"},"Ritmo sustentável no HYROX"),h("option",{value:"test"},"Distância e tempo de treino"),
            h("option",{value:"doubles"},"8 corridas de uma dupla HYROX"))),
          slot.runMode==="test" ? h(root.React.Fragment,null,
            field("Distância do teste",h("select",{value:slot.km,onChange:e=>update({km:e.target.value})},
              ["3","5","10"].map(k=>h("option",{key:k,value:k},k+" km")))),
            entry("Tempo no teste",slot.testTime,v=>update({testTime:v}),"25:00")) :
          slot.runMode==="doubles" ? entry("Tempo total das 8 corridas",slot.doublesRunTime,v=>update({doublesRunTime:v}),"m:ss") :
            entry("Ritmo de corrida no HYROX (m:ss/km)",slot.pace,v=>update({pace:v}),"4:45")),
        slot.runMode==="doubles" && h("p",{className:"uh-plan-note"},"Use a soma de RUN 1 a RUN 8 da súmula, sem estações e Roxzone. " +
          (positive(pace) ? "A dupla correu junta a " + clock(pace) + "/km em média. Esse ritmo serve de referência para esta simulação." : "")),
        slot.runMode==="test" && positive(pace) && h("p",{className:"uh-plan-note"},"Ritmo HYROX estimado " + clock(pace) + "/km, pela projeção para 10 km e o ajuste do modelo de estreia. A intensidade do treino influencia essa referência.")),
      standalone && h("details",null,h("summary",null,"Tempos para completar cada estação"),
        h("p",{className:"uh-plan-note"},"Use o tempo da estação inteira na carga prevista para a prova."),
        h("div",{className:"uh-person-grid"},stations.map(([key,label])=>h("div",{key},
          entry(label,slot.stationTimes[key] || "",v=>update({stationTimes:{...slot.stationTimes,[key]:v}})))))));
  }
  function validAllocations(format, members, manual) {
    if (format === "doubles") {
      return stations.map(([key])=>{
        const text = manual[key] ?? "50", share = String(text).trim() === "" ? NaN : Number(text);
        return {key, allocations:[{userId:members[0]?.userId,share},{userId:members[1]?.userId,share:100-share}]};
      });
    }
    return stations.map(([key],i)=>({key,allocations:[{userId:manual[key] || members[i%4]?.userId, share:100}]}));
  }
  function AllocationEditor({format, members, manual, change}) {
    return h("details",{open:true},h("summary",null,"Distribuir as estações"),
      h("p",{className:"uh-plan-note"},format === "relay" ? "Atribua dois blocos completos a cada atleta. Cada bloco começa com uma corrida e termina na estação seguinte." :
        "Os dois atletas correm juntos. Indique a parte do primeiro na estação. O restante fica com o segundo."),
      h("div",{className:"uh-person-grid"},stations.map(([key,label],i)=>h("div",{key},
        format === "doubles" ? field(label + " · % de " + (members[0]?.displayName || "Atleta 1"),
          h("input",{type:"number",min:0,max:100,step:"any",value:manual[key] ?? "50",onChange:e=>change({...manual,[key]:e.target.value})})) :
          field("RUN " + (i+1) + " + " + label,h("select",{value:manual[key] || members[i%4]?.userId || "",onChange:e=>change({...manual,[key]:e.target.value})},
            members.map(p=>h("option",{key:p.userId,value:p.userId},p.displayName))))))));
  }
  function Missing({text}) {
    return h("p",{className:"uh-plan-note",role:"status"},text);
  }
  function readForecast(core,team,options) {
    try { return core.forecast(team,options); }
    catch(error) { return {ok:false,rows:[],totals:{},warnings:[error.message || "Revise os tempos informados."]}; }
  }
  function ForecastPanel({team, shared, onReview, references, initialComparable=false}) {
    const {useState,useMemo} = root.React;
    const [preset,setPreset] = useState("affinity"), [manual,setManual] = useState({});
    const [goalMode,setGoalMode] = useState("sub"), [goal,setGoal] = useState("");
    const [rox,setRox] = useState(""), [transition,setTransition] = useState("");
    const [comparable,setComparable] = useState(initialComparable);
    const [allowRef,setAllowRef] = useState(true);
    const [assumedPaces,setAssumedPaces] = useState({});
    const [lastReview,setLastReview] = useState("");
    const [sharedDivision,setSharedDivision] = useState(()=>shared ? declaredDivision(team) : "");
    const core = root.HYROXTeamStrategy;
    const members = team.members || [], format = team.format, targetSec = target(goalMode,goal);
    const selectedDivision = shared && divisions[format].find(d=>d[0]===sharedDivision);
    const descriptions = {balanced:format === "relay" ? "Rodízio" : "Divisão 50/50",affinity:"Por afinidade",manual:"Divisão manual"};
    const issues = [timingIssue("Roxzone",rox,true),timingIssue("Transições adicionais",transition,true),
      goalMode === "custom" && (!goal.trim() ? "Informe o tempo da meta." : timingIssue("Meta",goal))].filter(Boolean);
    const missingPaces = members.filter(p=>!["individual","estimate","manual"].includes(p.performance?.basis) || !positive(p.performance.runPaceSec));
    for (const p of missingPaces) {
      const raw = assumedPaces[p.userId];
      let err = timingIssue("Hipótese de ritmo de " + p.displayName,raw);
      if (!err && raw && (seconds(raw)<60 || seconds(raw)>1800)) err = "Confira o ritmo de " + p.displayName + " (1:00 a 30:00 por km).";
      if (err) issues.push(err);
    }
    const rosterOK = members.length === (format === "relay" ? 4 : 2) && new Set(members.map(p=>p.userId)).size === members.length;
    const selectedTeam = useMemo(()=>({...team,comparabilityConfirmed:comparable}),[team,comparable]);
    const options = useMemo(()=>({
      allowPopulation:allowRef, goalSec:targetSec, subHour:goalMode==="sub",
      category:selectedDivision?.[2] || team.category || "",division:selectedDivision?.[3] || team.division || "",
      roxzoneSec:seconds(rox),transitionSec:seconds(transition),referencesByMemberId:references || {},
      assumedRunPaceByMemberId:Object.fromEntries(members.map(p=>[p.userId,seconds(assumedPaces[p.userId])]).filter(([,v])=>positive(v)))
    }),[allowRef,targetSec,goalMode,rox,transition,references,members,assumedPaces,selectedDivision,team.category,team.division]);
    const issueText = issues.join(" ");
    const models = useMemo(()=>{
      if (!core || !rosterOK || issueText) return {};
      const all = {balanced:readForecast(core,selectedTeam,{...options,preset:"balanced"}),
        affinity:readForecast(core,selectedTeam,{...options,preset:"affinity"})};
      if (preset === "manual") all.manual = readForecast(core,selectedTeam,{...options,preset:"manual",allocations:validAllocations(format,members,manual)});
      return all;
    },[core,rosterOK,comparable,issueText,options,selectedTeam,preset,format,members,manual]);
    const result = models[preset], totals = result?.totals || {};
    const name = id => members.find(m=>m.userId===id)?.displayName || "Atleta";
    const goalRows = result?.goal?.budget?.rows || [];
    const rows = (result?.rows || []).map((r,i)=>{
      const budget = goalRows.find(x=>x.key===r.key);
      const assigned = (r.allocations || []).map(a=>{
        const work = r.stationDetails?.find(d=>d.userId===a.userId);
        const quantity = work && Number.isFinite(work.workQuantity) ? " (" + work.workQuantity.toLocaleString("pt-BR",{maximumFractionDigits:1}) + " " +
          (work.workUnit==="reps" ? "repetições" : work.workUnit) + ")" : "";
        return name(a.userId) + (format==="doubles" ? " " + Number(a.share).toLocaleString("pt-BR",{maximumFractionDigits:1}) + "%" : "") + quantity;
      }).join(" / ");
      return ["RUN " + (i+1) + " + " + (stations.find(([s])=>s===r.key)?.[1] || r.key),
        (r.runUserIds || []).map(name).join(" + ") || "—",clock(r.runSec),assigned || "—",clock(r.stationSec),
        ...(result?.goal?.budget ? [clock(budget?.runSec) + " / " + clock(budget?.stationSec)] : [])];
    });
    const hasResult = rows.length === stations.length;
    return h("div",null,
      shared && h(DivisionField,{format,value:sharedDivision,change:setSharedDivision}),
      h("div",{className:"uh-goal-grid"},field("Distribuição do trabalho",h("select",{value:preset,onChange:e=>{setPreset(e.target.value);setLastReview("");}},
        Object.entries(descriptions).map(([k,v])=>h("option",{key:k,value:k},v)))),
        entry("Roxzone total",rox,setRox,"m:ss"),entry("Trocas fora da Roxzone",transition,setTransition,"0:00")),
      h("p",{className:"uh-plan-note"},"Informe apenas as trocas ainda não incluídas na Roxzone. Zero significa que todo esse tempo já foi contado."),
      h(GoalInput,{mode:goalMode,setMode:setGoalMode,value:goal,setValue:setGoal}),
      preset === "manual" && rosterOK && h(AllocationEditor,{format,members,manual,change:setManual}),
      h("label",{className:"uh-plan-choice"},h("input",{type:"checkbox",checked:allowRef,onChange:e=>setAllowRef(e.target.checked)}),"Usar referências estimadas do aplicativo nas estações ou na Roxzone sem tempo informado"),
      h("label",{className:"uh-plan-choice"},h("input",{type:"checkbox",checked:comparable,onChange:e=>setComparable(e.target.checked)}),"As cargas, distâncias e condições das referências são comparáveis para este cenário"),
      shared && missingPaces.length > 0 && h("p",{className:"uh-plan-note"},"Você pode editar os ritmos abaixo para simular a equipe. As hipóteses ficam neste rascunho."),
      shared && missingPaces.length > 0 &&
        h("div",{className:"uh-person-grid"},missingPaces.map(p=>h("div",{key:p.userId},
          entry("Hipótese de ritmo de " + p.displayName + " (m:ss/km)",assumedPaces[p.userId] || "",v=>setAssumedPaces({...assumedPaces,[p.userId]:v}))))),
      issueText && h("p",{role:"alert"},issueText),
      !rosterOK && h(Missing,{text:format === "relay" ? "Selecione quatro atletas distintos para calcular." : "Selecione dois atletas distintos para calcular."}),
      !core && h(Missing,{text:"O cálculo de equipes ainda não carregou. Reabra a página para tentar novamente."}),
      rosterOK && !issueText && result && h(root.React.Fragment,null,
        result.warnings?.length > 0 && h("ul",{className:"uh-plan-note"},result.warnings.map((w,i)=>h("li",{key:i},w))),
        hasResult && h(root.React.Fragment,null,
          !Number.isFinite(totals.finishSec) && h("p",{className:"uh-plan-note"},"A distribuição já está pronta para revisar. Um traço indica tempo em aberto."),
          h(Table,{caption:"Comparação de cenários",columns:["Estratégia","Tempo base","Distância à meta"],rows:Object.entries(models).map(([k,r])=>{
            const gap=r?.goal?.gapSec;
            return [descriptions[k],clock(r?.totals?.finishSec),Number.isFinite(gap) ? Math.round(gap)===0 ? "Na meta" : gap>0 ? "Ganhar " + clock(gap) : "Margem " + clock(-gap) : "—"];
          })}),
          h("p",null,h("strong",null,descriptions[preset])," · corridas " + clock(totals.runSec) + " · estações " + clock(totals.stationSec) + " · Roxzone " + clock(totals.roxzoneSec) +
            " · trocas extras " + clock(totals.transitionSec) + (Number.isFinite(totals.finishSec) ? " · total " + clock(totals.finishSec) : " · tempo total em aberto")),
          h(Table,{caption:"Responsáveis e tempos por bloco",columns:["Bloco","Quem corre","Corrida base","Quem faz a estação","Estação base",...(result.goal?.budget?["Meta corrida / estação"]:[])],rows}),
          format==="doubles" && h("p",{className:"uh-plan-note"},"Nos trenós, a dupla completa cada extensão até a linha antes de voltar. Combine as trocas de acordo com as marcações da pista. ",
            h("a",{href:"https://maintain.hyrox.com/rulebooks/HYROX_RulebookDoubles_EN.pdf#page=28",target:"_blank",rel:"noopener noreferrer"},"Regulamento de duplas")),
          result.goal?.budget && h("p",{className:"uh-plan-note"},"A coluna de meta reparte proporcionalmente o tempo disponível entre as etapas. É uma distribuição para discutir com a equipe."),
          h("details",null,h("summary",null,"Referências e recuperação por bloco"),
            (result.rows || []).map((r,i)=>h("p",{key:r.key,className:"uh-plan-note"},"RUN " + (i+1) + " · " +
              [r.runSource,r.stationSource,r.recovery].filter(v=>typeof v==="string" && v).join(" · ")))),
          shared && result.strategy && typeof onReview === "function" && h("button",{type:"button",className:"race-button",onClick:()=>{
            const assumed=missingPaces.filter(p=>positive(seconds(assumedPaces[p.userId]))).map(p=>p.displayName+" "+assumedPaces[p.userId]+"/km");
            const strategy=assumed.length ? {...result.strategy,notes:result.strategy.notes+" Hipóteses de ritmo para esta simulação: "+assumed.join(", ")+". "} : result.strategy;
            onReview({title:descriptions[preset] + " · " + (team.name || "Equipe"),strategy});
            setLastReview("Rascunho aberto no editor da equipe. Confira as etapas antes de salvar.");
          }},"Revisar plano da equipe"),lastReview && h("p",{role:"status"},lastReview))));
  }

  function privatePlanningRoster(available, team, clubRoster) {
    const people = new Map();
    for (const person of Array.isArray(available) ? available : []) {
      if (person?.userId) people.set(String(person.userId),{...person,userId:String(person.userId)});
    }
    if (!team?.id) return [...people.values()];
    for (const person of team.members || []) {
      if (!person?.userId) continue;
      const id=String(person.userId), existing=people.get(id);
      if (existing?.performance || (!person.performance && existing)) continue;
      people.set(id,{...existing,userId:id,displayName:person.displayName || existing?.displayName || "Participante",
        performance:person.performance || null,sourceLabel:person.performance ? "Resumo compartilhado com a equipe aberta." : "Participante da equipe aberta."});
    }
    if (clubRoster?.teamId===team.id) {
      for (const candidate of clubRoster.candidates || []) {
        if (!candidate?.userId || people.has(String(candidate.userId))) continue;
        people.set(String(candidate.userId),{userId:String(candidate.userId),displayName:candidate.displayName || "Participante",
          performance:null,sourceLabel:"Cadastro disponível para a equipe. Informe uma marca para este cenário."});
      }
    }
    return [...people.values()];
  }

  function HyroxTeamPlanner({team, roster, own, clubRoster, onReview, openRequest, convertTest}) {
    const {useState,useEffect,useMemo} = root.React;
    const [mode,setMode] = useState(team ? "shared" : "private"), [format,setFormat] = useState("doubles");
    const [divisionCode,setDivisionCode] = useState(""), [slots,setSlots] = useState(()=>{
      const current = Array.isArray(roster) && roster.find(p=>p?.isCurrent && p.userId);
      return Array.from({length:4},(_,i)=>i===0 && current ? {...blankMember(i),origin:"app",profile:String(current.userId)} : blankMember(i));
    });
    const [sharedKey,setSharedKey] = useState(0);
    const lastTeam = root.React.useRef(team?.id || "");
    useEffect(()=>{
      if (team?.id && team.id !== lastTeam.current) setMode("shared");
      if (!team?.id && lastTeam.current) setMode("private");
      lastTeam.current = team?.id || "";
    },[team?.id]);
    useEffect(()=>{
      if (openRequest && ["doubles","relay"].includes(openRequest.format)) {
        setMode("private"); setFormat(openRequest.format);
      }
    },[openRequest]);
    const safeRoster = useMemo(()=>privatePlanningRoster(roster,own ? team : null,clubRoster),[roster,own,team,clubRoster]);
    const chosenSlots = slots.slice(0,format==="relay" ? 4 : 2);
    const selectedDivision = divisions[format].find(d=>d[0]===divisionCode);
    const division = selectedDivision?.[2] || "";
    const teamSex = selectedDivision?.[3] || "";
    const privateMembers = useMemo(()=>slots.slice(0,format==="relay" ? 4 : 2).map(s=>memberData(s,safeRoster,division,convertTest)),[slots,format,safeRoster,division,convertTest]);
    const privateTeam = useMemo(()=>({format,category:division,division:teamSex,members:privateMembers}),[format,division,teamSex,privateMembers]);
    const references = useMemo(()=>Object.fromEntries(safeRoster.filter(r=>privateMembers.some(p=>p.userId===r.userId) && Array.isArray(r.references))
      .map(r=>[r.userId,r.references])),[privateMembers,safeRoster]);
    const issues = [];
    for (const s of chosenSlots) {
      if (s.origin === "app") {
        const pick = safeRoster.find(r=>r.userId===s.profile);
        if (!pick) { issues.push("Escolha o atleta do app para a vaga " + (s.slot+1) + "."); continue; }
        if (positive(pick.performance?.runPaceSec)) continue;
      }
      const label = s.name || "Atleta " + (s.slot+1);
      let paceError;
      if (s.runMode==="doubles") {
        paceError = s.doublesRunTime.trim() && !doublesPace(s.doublesRunTime) ? label + " precisa da soma das oito corridas em m:ss ou h:mm:ss (de 8:00 a 4:00:00)." : null;
      } else paceError = s.runMode==="test" ? timingIssue(label + " · teste",s.testTime) : timingIssue(label + " · ritmo",s.pace);
      if (paceError) issues.push(paceError);
      for (const [key,station] of stations) {
        const error = timingIssue(label + " · " + station,s.stationTimes[key]);
        if (error) issues.push(error);
      }
    }
    const used = chosenSlots.filter(s=>s.origin==="app").map(s=>s.profile).filter(Boolean);
    const updateSlot = (i,slot)=>setSlots(prev=>prev.map((s,index)=>index===i ? slot : s));
    const changeShared = e=>{setMode(e.target.value);setSharedKey(x=>x+1);};
    return h("section",{className:"uh-plan", "aria-label":"Simulação de dupla ou quarteto"},h("style",null,css),
      h("h4",null,"Planejar dupla ou quarteto"),
      field("Onde planejar",h("select",{value:mode,onChange:changeShared},h("option",{value:"private"},"Simulação privada"),
        own && h("option",{value:"shared"},"Equipe já compartilhada no app"))),
      mode==="shared" ? team ? h(root.React.Fragment,null,
        h("p",null,team.name + " · " + (team.format==="relay" ? "quarteto" : "dupla") + " · " + team.members.map(m=>m.displayName).join(", ")),
        h("button",{type:"button",className:"race-button secondary",onClick:()=>setMode("private")},"Combinar participantes com pessoas de fora na simulação privada"),
        h(ForecastPanel,{key:team.id+":"+String(team.dataVersion)+":"+sharedKey,team,shared:true,onReview})) :
        h(Missing,{text:"Escolha uma equipe existente na lista abaixo para calcular com as referências compartilhadas pelos participantes."}) :
        h(root.React.Fragment,null,h("p",{className:"uh-plan-note"},"Este cenário fica nesta tela. Você pode combinar atletas do app com pessoas de fora, sem cadastro ou convite."),
          own && !team && h("p",{className:"uh-plan-note"},"Para escolher colegas cadastrados, abra uma equipe na lista abaixo e volte à simulação privada. Para calcular agora, escolha Pessoa de fora / sem cadastro e informe o ritmo ou o teste de corrida."),
          h("div",{className:"uh-goal-grid"},field("Formato da prova",h("select",{value:format,onChange:e=>setFormat(e.target.value)},
            h("option",{value:"doubles"},"Dupla"),h("option",{value:"relay"},"Quarteto (revezamento)"))),
          h(DivisionField,{format,value:divisionCode,change:setDivisionCode})),
          h("p",{className:"uh-plan-note"},format==="relay" ? "Cada atleta completa dois blocos inteiros de corrida e estação, consecutivos ou separados." : "A dupla faz as oito corridas junta e reparte o trabalho nas estações."),
          chosenSlots.map((s,i)=>h(MemberForm,{key:s.slot,slot:s,roster:safeRoster,used,pace:privateMembers[i].performance?.runPaceSec,onChange:v=>updateSlot(i,v)})),
          issues.length ? h("p",{role:"alert"},issues.join(" ")) : h(ForecastPanel,{key:format+":"+division,team:privateTeam,references,shared:false})));
  }

  root.HyroxGoalPanel = HyroxGoalPanel;
  root.HyroxTeamPlanner = HyroxTeamPlanner;
  root.HyroxSharedAlternatives = ForecastPanel;
})(typeof globalThis !== "undefined" ? globalThis : window);

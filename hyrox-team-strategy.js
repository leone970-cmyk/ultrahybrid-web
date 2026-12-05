(function (root, build) {
  "use strict";
  const api = build();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.HYROXTeamStrategy = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // Full individual station durations and running profile used by hyroxFromTraining.
  const reference = {ski:285, sled_push:190, sled_pull:280, burpee:290, row:285, farmers:125, lunge:270, wallball:300};
  // Median splits from the same set of mixed relay finishers, in seconds.
  // Source: https://results.hyrox.com/season-9/?event=HMR_LR3MS4JI19F4&num_results=100&pid=list&search%5Bsex%5D=X
  const mixedRelayEvent = {
    availableFrom:"2026-11-23",count:83,
    source:"resultados oficiais HYROX, Rio de Janeiro, 22/11/2026 (results.hyrox.com)",selection:" com cronometragem completa e sem penalidade registrada",
    stations:{"ski":283,"sled_push":166,"sled_pull":248,"burpee":251,"row":276,"farmers":121,"lunge":247,"wallball":257},roxzone:323
  };
  const keys = Object.freeze(Object.keys(reference));
  const workload = {ski:1000,sled_push:50,sled_pull:50,burpee:80,row:1000,farmers:200,lunge:100,wallball:100};
  const fade = [0.97, 0.99, 1, 1.01, 1.02, 1.03, 1.04, 1.06];
  const meanFade = fade.reduce((a,b) => a+b) / fade.length;
  const loaded = new Set(["sled_push","sled_pull","farmers","lunge","wallball"]);
  const sources = {race:"prova individual", manual:"marca informada", training:"treino compatível",
    "station-pr":"PR específico da estação", "personal-estimate":"estimativa individual", "doubles-run":"ritmo observado em dupla", hypothetical:"hipótese informada"};
  const quality = {race:4, training:3, "station-pr":3, manual:2, "personal-estimate":1, "doubles-run":0.5, hypothetical:0};
  const sum = arr => arr.reduce((a,b) => a+b, 0);
  const inRange = (n,min,max) => Number.isFinite(n) && n >= min && n <= max;
  const duration = (key,n) => key === "run" ? inRange(n,60,1800) : inRange(n,0.001,21600);
  const completeSum = values => values.every(Number.isFinite) ? sum(values) : null;
  const round = value => Math.round(value*1000)/1000;
  const clean = value => String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();

  function dayValue(date) {
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    const time = Date.parse(date + "T00:00:00Z");
    return Number.isFinite(time) && new Date(time).toISOString().slice(0,10) === date ? time : null;
  }

  function cutoffDay(value) {
    if (value == null) return new Date().toISOString().slice(0,10);
    if (typeof value === "string" && dayValue(value) !== null) return value;
    if (typeof value === "string" && !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return null;
    const ms = typeof value === "number" ? value : Date.parse(value);
    return Number.isFinite(new Date(ms).getTime()) ? new Date(ms).toISOString().slice(0,10) : null;
  }

  function sex(value) {
    const name = clean(value);
    if (/\b(women|woman|female|feminino|feminina|mulher|mulheres|f)\b/.test(name)) return "women";
    if (/\b(men|man|male|masculino|masculina|homem|homens|m)\b/.test(name)) return "men";
    if (/\b(mixed|misto|mista)\b/.test(name)) return "mixed";
    return "";
  }

  function empty(format,message) {
    return {ok:false,format,warnings:[message],rows:[],totals:{runSec:null,stationSec:null,knownSubtotalSec:null,
      roxzoneSec:null,transitionSec:null,finishSec:null},goal:null,strategy:null};
  }

  function mark(key,seconds,meta,day) {
    if (!meta || !Object.hasOwn(sources,meta.kind) || !duration(key,seconds) || meta.compatible === false ||
        (meta.kind === "doubles-run" && key !== "run")) return null;
    const date = meta.date || "";
    if (date && (dayValue(date) === null || date > day)) return null;
    const age = date ? (dayValue(day)-dayValue(date))/86400000 : null;
    if (meta.kind === "training" && (age === null ? !inRange(meta.lookbackDays,1,84) : age > 84)) return null;
    if ((["training","station-pr"].includes(meta.kind) || (meta.kind === "personal-estimate" && key !== "run"))
      && meta.compatible !== true) return null;
    const period = date || (meta.kind==="training" && meta.lookbackDays ? "janela de "+meta.lookbackDays+" dias" : "");
    return {seconds,kind:meta.kind,date,age,source:[sources[meta.kind],meta.label,period].filter(Boolean).join(" · ")};
  }

  function latestComparable(a,b) {
    // Recent direct efforts precede older comparable efforts. An inferred time never outranks a measured one.
    const rank = m => quality[m.kind] - (m.age !== null && m.age > 180 && quality[m.kind] >= 3 ? 1 : 0);
    return rank(b)-rank(a) || (b.date || "").localeCompare(a.date || "");
  }

  function individual(member, options, day, differentLoads, confirmed) {
    const perf = member.performance || {}, base = perf.basis, src = perf.source || {};
    const usable = ["individual","manual","estimate"].includes(base);
    const extras = options.referencesByMemberId && options.referencesByMemberId[member.userId];
    function read(key) {
      const candidates = [];
      const erg = key === "ski" || key === "row";
      function eligible(meta) {
        return meta && (key === "run" || confirmed ||
          (erg && meta.distanceM === 1000 && (meta.kind === "station-pr" ||
            (meta.kind === "race" && dayValue(meta.date) !== null))));
      }
      if (usable) {
        let meta = perf.sources && perf.sources[key];
        if (typeof meta === "string") meta = {kind:meta};
        if (!meta && base !== "estimate") {
          meta = {kind:base === "individual" ? "race" : "manual",date:src.date,label:src.event};
          if (erg && base === "individual" && src.kind === "race" && src.sourceId &&
              /^Individual (Open|Pro)$/.test(src.category) && !/simulad/i.test(src.event || "")) meta.distanceM = 1000;
        }
        if (eligible(meta) && !(differentLoads[key] && meta.compatible !== true)) {
          const data = mark(key,key === "run" ? perf.runPaceSec : perf.stationSeconds && perf.stationSeconds[key],
            {compatible:true,...meta},day);
          if (data) candidates.push(data);
        }
      }
      for (const ref of Array.isArray(extras) ? extras : []) {
        if (ref && ref.key === key && eligible(ref) &&
          !(differentLoads[key] && ref.compatible!==true)) {
          const data = mark(key,ref.seconds,ref,day);
          if (data) candidates.push(data);
        }
      }
      if (!candidates.length && key === "run") {
        const assumed = options.assumedRunPaceByMemberId && options.assumedRunPaceByMemberId[member.userId];
        const data = mark(key,assumed,{kind:"hypothetical"},day);
        if (data) candidates.push(data);
      }
      return candidates.sort(latestComparable)[0] || null;
    }
    const pace = read("run");
    const splits = perf.runSeconds;
    const runShape = pace && pace.kind === "race" && Array.isArray(splits) && splits.length === 8 &&
      Array.from(splits).every(n => duration("run",n)) ? splits.map(n => n/(sum(splits)/8)) : null;
    return {id:member.userId,name:member.displayName || member.userId,pace,runShape,
      stations:Object.fromEntries(keys.map(k=>[k,read(k)]))};
  }

  function manualAllocations(rows,people,relay) {
    if (!Array.isArray(rows) || rows.length !== 8 || new Set(rows.map(row=>row && row.key)).size !== 8) return null;
    const valid = new Set(people.map(p=>p.id));
    const counts = new Map(people.map(p=>[p.id,0]));
    const result = [];
    for (const key of keys) {
      const row = rows.find(item=>item && item.key === key), list = row && row.allocations;
      if (!Array.isArray(list) || !list.length || list.length > (relay ? 1 : 2)) return null;
      if (list.some(a=>!a || !valid.has(a.userId) || !inRange(a.share,0,100)) ||
        new Set(list.map(a=>a.userId)).size !== list.length || Math.abs(sum(list.map(a=>a.share))-100) > 0.00001) return null;
      const used = list.filter(a=>a.share>0).map(a=>({userId:a.userId,share:a.share}));
      if (relay) counts.set(used[0].userId,counts.get(used[0].userId)+1);
      result.push(used);
    }
    return relay && Array.from(counts.values()).some(n=>n!==2) ? null : result;
  }

  // Only a full set of comparable personal marks establishes a station affinity.
  function comparable(people,key) {
    return people.every(p=>p.stations[key] && !["hypothetical"].includes(p.stations[key].kind));
  }

  function relayOrder(people,comparableKeys) {
    const initial = keys.map((_,i)=>i%4);
    const counts = [0,0,0,0], path = [];
    let best = initial, lowest = Infinity, widest = -1, fewestAdjacent = Infinity;
    function visit(i,cost) {
      if (cost > lowest) return;
      if (i === 8) {
        const gaps = counts.map((_,p)=>path.lastIndexOf(p)-path.indexOf(p));
        const adjacent = gaps.filter(g=>g===1).length, minGap = Math.min(...gaps);
        if (cost < lowest || (cost === lowest && (adjacent < fewestAdjacent || (adjacent === fewestAdjacent && minGap > widest)))) {
          lowest = cost; fewestAdjacent = adjacent; widest = minGap; best = path.slice();
        }
        return;
      }
      for (let p=0;p<4;p++) {
        if (counts[p] === 2) continue;
        counts[p]++; path.push(p);
        visit(i+1,cost+(comparableKeys[i] ? people[p].stations[keys[i]].seconds : 0));
        path.pop(); counts[p]--;
      }
    }
    if (comparableKeys.some(Boolean)) visit(0,0);
    return best;
  }

  function allocate(people,relay,preset,manual) {
    if (preset === "manual") return manualAllocations(manual,people,relay);
    const use = keys.map(key=>preset === "affinity" && comparable(people,key));
    if (relay) {
      const order = relayOrder(people,use);
      return order.map(i=>[{userId:people[i].id,share:100}]);
    }
    return keys.map((key,i)=>{
      const a = people[0].stations[key], b = people[1].stations[key];
      const share = use[i] ? round(Math.max(25,Math.min(75,100*b.seconds/(a.seconds+b.seconds)))) : 50;
      return [{userId:people[0].id,share},{userId:people[1].id,share:round(100-share)}];
    });
  }

  function budgetFor(rows,overhead,target) {
    const available = target-overhead.roxzoneSec-overhead.transitionSec;
    if (!Number.isFinite(available) || available < 16) return null;
    const weights = rows.flatMap(r=>[r.runSec,r.stationSec]), total = sum(weights);
    const ideals = weights.map(n=>n*available/total);
    if (ideals.some(n=>n < 1)) return null;
    const values = ideals.map(Math.floor);
    const order = ideals.map((n,i)=>({i,f:n-values[i]})).sort((a,b)=>b.f-a.f || a.i-b.i);
    let rest = round(available-sum(values));
    for (const item of order) {
      const extra = Math.min(rest,1); values[item.i] += extra; rest = round(rest-extra);
      if (rest <= 0) break;
    }
    return {rows:keys.map((key,i)=>({key,runSec:values[2*i],stationSec:values[2*i+1]})),
      roxzoneSec:overhead.roxzoneSec,transitionSec:overhead.transitionSec,totalSec:target,method:"proportional"};
  }

  function forecast(team,options={}) {
    const format = team && team.format, relay = format === "relay", capacity = relay ? 4 : 2;
    if (!["relay","doubles"].includes(format)) return empty(format,"Escolha dupla ou revezamento.");
    if (!Array.isArray(team.members) || team.members.length !== capacity ||
      team.members.some(m=>!m || typeof m.userId !== "string" || !m.userId.trim()) ||
      new Set(team.members.map(m=>m.userId.toLowerCase())).size !== capacity) return empty(format,"Preencha os participantes distintos desta equipe.");
    const confirmed = team.comparabilityConfirmed === true;
    const day = cutoffDay(options.asOf), preset = options.preset || "affinity";
    if (!day || !["affinity","balanced","manual"].includes(preset)) return empty(format,"Confira a data de referência e a divisão escolhida.");
    for (const key of ["roxzoneSec","transitionSec","goalSec"]) {
      if (options[key] != null && !inRange(options[key],key==="goalSec" ? 1 : 0,key==="goalSec" ? 86400 : 21600)) return empty(format,"Confira os segundos informados para a meta e as transições.");
    }
    const warnings = [], categories = team.members.map(m=>clean(m.performance?.source?.category));
    if (!confirmed) warnings.push("SkiErg e remo podem usar parciais individuais e PRs de 1.000 m. Para usar outras marcas pessoais, confirme cargas, distâncias e condições.");
    const targetCategory = clean(options.category || team.category || "");
    const division = sex(options.division || team.division || targetCategory);
    const sexes = team.members.map(m=>sex(m.sex || m.gender));
    if (division) {
      const women = sexes.filter(s=>s==="women").length, men = sexes.filter(s=>s==="men").length;
      const impossible = division === "mixed" ? Math.max(women,men)>capacity/2 :
        division === "women" ? men>0 : women>0;
      if (impossible) return empty(format,relay ?
        "Confira a composição do revezamento: quatro mulheres, quatro homens ou duas mulheres e dois homens." :
        "Confira a composição da dupla e a divisão da prova.");
    }
    if (relay && division && sexes.some(s=>!s)) warnings.push("Confira a composição da divisão e a carga do bloco para cada integrante.");
    const level = c => /\bpro\b/.test(c) ? "pro" : /\bopen\b/.test(c) ? "open" : "";
    const targetLevel = level(targetCategory);
    const labelsByStation = Object.fromEntries(keys.map(key=>[key,team.members.map((member,i)=>
      clean(member.performance?.sources?.[key]?.category || categories[i]))]));
    const people = team.members.map((member,i)=>{
      const mismatch = Object.fromEntries(Array.from(loaded,key=>{
        const labels = labelsByStation[key], srcLevel = level(labels[i]), srcSex = sex(labels[i]);
        const knownLevels = new Set(labels.map(level).filter(Boolean)), knownSexes = new Set(labels.map(sex).filter(Boolean));
        return [key,(targetLevel && srcLevel && srcLevel!==targetLevel) || (!targetLevel && knownLevels.size>1) ||
          (!relay && (knownSexes.size>1 || (division && srcSex && division!==srcSex)))];
      }));
      return individual(member,options,day,mismatch,confirmed);
    });
    if (people.some(p=>!p.pace)) warnings.push("Falta ritmo individual de corrida. Informe uma hipótese por atleta para simular o total.");
    if (people.some(p=>p.pace?.kind==="hypothetical")) warnings.push("O cenário inclui ritmo hipotético informado para pelo menos uma pessoa.");
    const allocations = allocate(people,relay,preset,options.allocations);
    if (!allocations) return empty(format,"Revise a divisão manual: 100% por estação; no quarteto cada pessoa faz dois blocos inteiros.");
    const allPaces = completeSum(people.map(p=>p.pace?.seconds));
    const teamPace = allPaces === null ? null : allPaces/people.length;
    const allowPop = options.allowPopulation !== false;
    const relayReference = allowPop && relay && division === "mixed" && day >= mixedRelayEvent.availableFrom ? mixedRelayEvent : null;
    const popScale = !relayReference && allowPop && teamPace !== null ? Math.pow(teamPace/340,0.7) : null;
    const pro = !relay && targetLevel === "pro";
    const byId = new Map(people.map(p=>[p.id,p])), past = new Map();
    let referenceCount = 0;
    const rows = keys.map((key,i)=>{
      const alloc = allocations[i], runners = relay ? [byId.get(alloc[0].userId)] : people;
      const paces = runners.map(p=>p.pace && p.pace.seconds*(relay ? 1 : p.runShape ? p.runShape[i] : fade[i]/meanFade));
      const runSec = paces.every(Number.isFinite) ? round(Math.max(...paces)) : null;
      const runSource = runners.map(p=>p.name+": "+(p.pace?.source || "ritmo ausente")).join(" / ")+
        (relay ? " · ritmo individual por bloco" : " · juntos no ritmo sustentável mais lento; curva individual ou padrão do app");
      let workLeft = workload[key];
      const stationDetails = alloc.map((a,j)=>{
        const p = byId.get(a.userId), personal = p.stations[key];
        let estimate = personal?.seconds ?? null;
        let stationReference = personal?.source || "ausente";
        if (!personal && relayReference) {
          estimate = relayReference.stations[key];
          stationReference = "mediana da estação no revezamento misto";
        } else if (!personal && popScale !== null) {
          estimate = reference[key]*popScale*(pro ? 1.12 : 1);
          stationReference = "referência populacional do app";
        }
        const workQuantity = j === alloc.length-1 ? workLeft : key==="wallball" ?
          Math.round(workload[key]*a.share/100) : round(workload[key]*a.share/100);
        workLeft = round(workLeft-workQuantity);
        return {userId:p.id,share:a.share,workQuantity,workUnit:key==="wallball" ? "reps" : "m",seconds:estimate,
          source:stationReference,population:!personal && estimate!==null};
      });
      const work = completeSum(stationDetails.map(d=>d.workQuantity===0 ? 0 : d.seconds===null ? null : d.seconds*d.workQuantity/workload[key]));
      const stationSec = work===null ? null : round(work);
      if (stationDetails.some(d=>d.population)) referenceCount++;
      const stationSource = stationDetails.map(d=>byId.get(d.userId).name+": "+d.source).join(" / ");
      let recovery = "Uma pessoa trabalha por vez; a outra descansa e ambas voltam a correr juntas.";
      if (relay) {
        const id = runners[0].id, prior = past.get(id);
        recovery = prior === undefined ? "Primeiro bloco deste integrante." : i-prior===1 ? "Segundo bloco consecutivo; passar pela zona de troca." :
          "Segundo bloco após "+(i-prior-1)+" bloco(s) de outros integrantes.";
        past.set(id,i);
      }
      return {key,runSec,stationSec,runUserIds:runners.map(p=>p.id),allocations:alloc,runSource,stationSource,
        stationDetails,recovery,comparable:comparable(people,key)};
    });
    if (referenceCount && !relayReference) warnings.push(referenceCount+" estação(ões) com referência populacional da prova individual, ajustada ao ritmo médio da equipe; afinidades exigem marcas pessoais comparáveis.");
    if (preset === "affinity" && keys.some(key=>!comparable(people,key))) warnings.push("Estações sem marcas pessoais comparáveis de todos não atribuem vantagem individual. Nos empates o quarteto prioriza espaçar os blocos.");
    if (people.some(p=>[p.pace,...Object.values(p.stations)].some(m=>m && m.age>180))) warnings.push("Há referência individual com mais de 180 dias.");
    const runSec = completeSum(rows.map(r=>r.runSec)), stationSec = completeSum(rows.map(r=>r.stationSec));
    const known = rows.flatMap(r=>[r.runSec,r.stationSec]).filter(Number.isFinite);
    const knownSubtotalSec = known.length ? round(sum(known)) : null;
    let roxzoneSec = options.roxzoneSec ?? null, transitionSec = options.transitionSec ?? 0;
    if (relayReference && (referenceCount || roxzoneSec===null)) {
      const fallback = [referenceCount ? referenceCount+(referenceCount===1 ? " estação" : " estações") : "",roxzoneSec===null ? "Roxzone" : ""].filter(Boolean).join(" e ");
      warnings.push("Referência para "+fallback+". Medianas de "+relayReference.count+" quartetos mistos"+relayReference.selection+". Fonte: "+relayReference.source+".");
    }
    if (roxzoneSec===null && relayReference) {
      roxzoneSec = relayReference.roxzone;
    } else if (roxzoneSec===null && allowPop && runSec!==null && stationSec!==null) {
      const fraction = 0.07 + 0.02*Math.max(0,Math.min(1,(teamPace-207)/170));
      roxzoneSec = round((runSec+stationSec)*fraction/(1-fraction));
      warnings.push("Roxzone estimada pela proporção de referência do app para prova individual ("+(fraction*100).toFixed(1)+"%). O total de equipe é provisório.");
    }
    const finish = completeSum([runSec,stationSec,roxzoneSec,transitionSec]);
    const totals = {runSec:runSec===null ? null : round(runSec),stationSec:stationSec===null ? null : round(stationSec),knownSubtotalSec,
      roxzoneSec,transitionSec,finishSec:finish===null ? null : round(finish),
      roxzoneSource:options.roxzoneSec!=null ? "informada" : relayReference ? "mediana da Roxzone no revezamento misto" : roxzoneSec!==null ? "referência populacional" : "ausente",
      transitionSource:options.transitionSec!=null ? "adicional fora da Roxzone informado" : "nenhum adicional à Roxzone",
      populationStations:referenceCount};
    const target = options.subHour ? Math.min(3599,options.goalSec ?? 3599) : options.goalSec ?? null;
    const goal = target===null ? null : {targetSec:target,gapSec:totals.finishSec===null ? null : round(totals.finishSec-target),
      budget:totals.finishSec===null ? null : budgetFor(rows,totals,target)};
    const strategy = {schema:1,status:"draft",targetSec:target,runPaceSec:runSec===null ? null : round(runSec/8),
      roxzoneSec,transitionSec,notes:"Proposta de cenário da equipe. "+(referenceCount ? "Inclui referências populacionais. " : "")+
      "As metas de estação abaixo usam a previsão; o orçamento para a meta total aparece separadamente.",
      stations:rows.map(r=>({key:r.key,targetSec:r.stationSec,allocations:r.allocations.map(a=>({...a}))}))};
    return {ok:totals.finishSec!==null,format,warnings,rows,totals,goal,strategy};
  }

  // Reads only this athlete's local training/station marks. No generic strength-to-seconds conversion.
  function ownReferences(db,asOf) {
    const day = cutoffDay(asOf);
    if (!db || !day) return [];
    const id = db.alunos?.[0]?.id, prs = db.prs?.[id] || {}, out = [];
    for (const [key,prKey] of [["ski","ski"],["row","remo"]]) {
      const pr = prs[prKey];
      if (pr && !pr.excluido && pr.dist===1000 && (!pr.unidade || pr.unidade==="seg") && duration(key,pr.valor)) {
        const date = pr.date || pr.data || pr.at || "";
        if (!date || (dayValue(date)!==null && date<=day))
          out.push({kind:"station-pr",key,seconds:pr.valor,date,compatible:true,distanceM:1000,
            label:"PR individual de 1.000 m"+(date ? "" : " (sem data registrada)")});
      }
    }
    for (const key of keys) {
      const entry = db.hyrox?.[key], date = entry && (entry.date || entry.data || entry.at);
      if (entry && duration(key,entry.tempo) && (!date || (dayValue(date)!==null && date<=day)))
        out.push({kind:"manual",key,seconds:entry.tempo,date:date || "",label:"tempo de estação registrado na ficha"});
    }
    return out;
  }

  return Object.freeze({forecast,ownReferences,stations:keys});
});

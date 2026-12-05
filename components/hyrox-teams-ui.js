// Embedded in index.html by scripts/embed-hyrox-teams.py.
const HX_TEAM_STATIONS = [["ski", "SkiErg"], ["sled_push", "Sled Push"], ["sled_pull", "Sled Pull"], ["burpee", "Burpee Broad Jump"], ["row", "Row"], ["farmers", "Farmers Carry"], ["lunge", "Sandbag Lunges"], ["wallball", "Wall Balls"]];
const hxTeamClock = value => typeof value === "number" && Number.isFinite(value) ? raceClock(Math.round(value)) : "";
function hyroxTeamSnapshot(record) {
  const time = key => { const value = record?.splits?.[key]?.tempo; return typeof value === "number" && value > 0 ? value : null; };
  const runs = Array.from({ length: 8 }, (_, i) => time("run_" + (i + 1)));
  const timing = hyroxPenaltySummary(record || {});
  return {
    schema: 1, basis: /^Individual (Open|Pro)$/.test(record?.category || "") ? "individual" : "team",
    runPaceSec: runs.every(value => value !== null) ? runs.reduce((a, b) => a + b, 0) / 8 : null,
    stationSeconds: Object.fromEntries(HX_TEAM_STATIONS.map(([key]) => [key, time(key)])),
    source: { kind: "race", event: String(record?.name || "").slice(0, 120), date: record?.date || "", category: String(record?.category || "").slice(0, 80), sourceId: String(record?.sourceId || record?.id || "").slice(0, 200) },
    officialTotalSec: timing.official > 0 ? timing.official : null, penaltySec: timing.penalty, context: ""
  };
}
function hyroxTeamBlankStrategy() {
  return { schema: 1, status: "draft", targetSec: null, runPaceSec: null, roxzoneSec: null, transitionSec: null, notes: "", stations: HX_TEAM_STATIONS.map(([key]) => ({ key, allocations: [], targetSec: null })) };
}
async function hyroxTeamRequest(action, input = {}) {
  if (IS_PREVIEW || !client?.functions || !CURRENT_ROW.id || CURRENT_ROW.id !== LS_USER.id) throw new Error("Abra seu próprio perfil e entre na conta para acessar sua equipe.");
  const { data, error } = await client.functions.invoke("hyrox-teams", { body: { action, ...input } });
  if (error) {
    let message = "";
    try { const response = await error.context.json(); if (typeof response?.error === "string") message = response.error; } catch {}
    throw new Error(message || "Não foi possível acessar a equipe. Confira a conexão e tente novamente.");
  }
  if (data?.error) throw new Error(typeof data.error === "string" ? data.error : "Não foi possível concluir a operação.");
  return data || {};
}
function HyroxTeamPlanEditor({ initial, team, onSave, onCancel, busy }) {
  const h = React.createElement;
  const [title, setTitle] = useState(initial.title || "Minha estratégia");
  const [strategy, setStrategy] = useState(() => JSON.parse(JSON.stringify(initial.strategy)));
  const [times, setTimes] = useState(() => Object.fromEntries([...["targetSec", "runPaceSec", "roxzoneSec", "transitionSec"].map(key => [key, hxTeamClock(initial.strategy[key])]), ...HX_TEAM_STATIONS.map(([key]) => [key, hxTeamClock(initial.strategy.stations.find(row => row.key === key)?.targetSec)])]));
  const [error, setError] = useState("");
  const stations = HX_TEAM_STATIONS.map(([key, label]) => ({ key, label, ...(strategy.stations.find(row => row.key === key) || { allocations: [], targetSec: null }) }));
  const updateRow = (key, allocations) => setStrategy(previous => ({ ...previous, stations: HX_TEAM_STATIONS.map(([id]) => { const row = previous.stations.find(item => item.key === id) || { key: id, allocations: [], targetSec: null }; return id === key ? { ...row, allocations } : row; }) }));
  const duration = (key, label) => {
    const value = (times[key] || "").trim();
    if (!value) return null;
    const seconds = hyroxImportSeconds(value);
    if (seconds === null) throw new Error("Confira " + label + " em mm:ss ou h:mm:ss.");
    return seconds;
  };
  const save = async event => {
    event.preventDefault(); setError("");
    try {
      const payload = { ...strategy,
        targetSec: duration("targetSec", "a meta total"), runPaceSec: duration("runPaceSec", "o ritmo"),
        roxzoneSec: duration("roxzoneSec", "a Roxzone"), transitionSec: duration("transitionSec", "as transições"),
        stations: stations.map(({ key, allocations }) => ({ key, allocations, targetSec: duration(key, "a meta de " + key) }))
      };
      await onSave({ title: title.trim(), strategy: payload });
    } catch (failure) { setError(failure.message); }
  };
  const inputTime = (key, label, placeholder = "mm:ss") => h("label", { className: "tool-field", key }, label, h("input", { value: times[key], inputMode: "numeric", maxLength: 16, placeholder, onChange: event => setTimes(old => ({ ...old, [key]: event.target.value })) }));
  return h("form", { className: "hx-team-editor", onSubmit: save },
    h("h4", null, initial.id ? "Editar minha estratégia" : "Nova alternativa de estratégia"),
    h("label", { className: "tool-field" }, "Título", h("input", { maxLength: 80, value: title, required: true, onChange: event => setTitle(event.target.value) })),
    h("p", { className: "tool-note small" }, team.format === "relay" ? "Cada bloco inclui 1 km de corrida e uma estação completa. Para marcar como pronta, cada uma das quatro pessoas precisa de dois blocos." : "Os dois fazem as oito corridas juntos. Divida o trabalho de cada estação entre vocês; uma pessoa trabalha por vez."),
    stations.map((row, index) => h("fieldset", { key: row.key, className: "hx-team-stage" },
      h("legend", null, (index + 1) + ". " + row.label),
      team.format === "relay" ? h("label", { className: "tool-field" }, "Responsável pelo bloco", h("select", { value: team.members.some(member => member.userId === row.allocations[0]?.userId) ? row.allocations[0].userId : "", onChange: event => updateRow(row.key, event.target.value ? [{ userId: event.target.value, share: 100 }] : []) },
        h("option", { value: "" }, "Escolher participante"), team.members.map(member => h("option", { key: member.userId, value: member.userId }, member.displayName)))) :
        h("div", { className: "tool-inputs" }, team.members.map(member => h("label", { className: "tool-field", key: member.userId }, member.displayName + " (%)", h("input", { type: "number", min: 0, max: 100, step: 1, value: row.allocations.find(item => item.userId === member.userId)?.share || 0, onChange: event => {
          const share = Math.min(100, Math.max(0, Number(event.target.value) || 0));
          updateRow(row.key, team.members.map(person => ({ userId: person.userId, share: person.userId === member.userId ? share : 100 - share })).filter(item => item.share > 0));
        } })))),
      inputTime(row.key, "Meta da estação (opcional)"))),
    h("div", { className: "tool-inputs" }, inputTime("runPaceSec", "Ritmo de corrida por km"), inputTime("targetSec", "Meta total (opcional)", "h:mm:ss")),
    h("div", { className: "tool-inputs" }, inputTime("roxzoneSec", "Roxzone prevista"), inputTime("transitionSec", "Trocas e transições previstas")),
    h("p", { className: "tool-note small" }, "Campos vazios ficam como desconhecidos. A meta total é uma escolha da equipe; os cálculos não garantem o tempo de prova."),
    h("label", { className: "tool-field" }, "Observações", h("textarea", { rows: 3, maxLength: 1000, value: strategy.notes, onChange: event => setStrategy(old => ({ ...old, notes: event.target.value })) })),
    h("label", { className: "tool-field" }, "Situação", h("select", { value: strategy.status, onChange: event => setStrategy(old => ({ ...old, status: event.target.value })) }, h("option", { value: "draft" }, "Rascunho"), h("option", { value: "ready" }, "Pronta para discutir com a equipe"))),
    error && h("p", { role: "alert", className: "hx-feedback error" }, error),
    h("div", { className: "hx-team-actions" }, h("button", { className: "race-button", disabled: busy, type: "submit" }, busy ? "Salvando…" : "Salvar estratégia para a equipe"), h("button", { className: "race-button secondary", type: "button", disabled: busy, onClick: onCancel }, "Cancelar")));
}
function hxPlannerTestPace(km, seconds, division) {
  if (![3, 5, 10].includes(km) || !Number.isFinite(seconds) || seconds <= 0) return null;
  const tenKm = riegel(seconds, km * 1000, 10000, 1.06);
  const estimate = hyroxFromTraining({ok:true, conf:"baixa", pred:{"10k":{t:tenKm}}}, {alunos:[]}, division==="Pro" ? "Individual Pro" : "Individual Open");
  return estimate && Number.isFinite(estimate.R) && estimate.R > 0 ? estimate.R / 8 : null;
}

async function hxPlanningContacts(teams, viewerId, request, isCurrent) {
  const listed = new Map((teams || []).filter(t => t?.id).map(t => [t.id, t]));
  const jobs = [...listed.values()].map(t => ({action:"detail", id:t.id}));
  // The roster endpoint grants owners the same protected club directory for each of their teams.
  const owned = [...listed.values()].find(t => t.ownerId === viewerId);
  if (owned) jobs.push({action:"roster", id:owned.id});
  const contacts = new Map();
  let incomplete = false;
  const responses = await Promise.allSettled(jobs.map(j => request(j.action, {teamId:j.id})));
  if (!isCurrent()) return {people:[], incomplete:false};
  for (const [i, result] of responses.entries()) {
    const {id,action} = jobs[i], data = result.value;
    if (result.status !== "fulfilled" || data?.userId !== viewerId) { incomplete = true; continue; }
    const isTeam = action === "detail";
    if (isTeam ? data.team?.id !== id || !Array.isArray(data.team.members) || !data.team.members.some(m => m.userId===viewerId)
      : data.teamId !== id || !Array.isArray(data.candidates)) { incomplete = true; continue; }
    for (const member of isTeam ? data.team.members : data.candidates) {
      if (!member?.userId || !member.displayName || member.userId === viewerId) continue;
      // Candidates are names only. Members may explicitly share a sports summary inside a team.
      const perf = isTeam && member.performance, existing = contacts.get(member.userId);
      const p = perf && (perf.basis === "individual" || perf.basis === "manual") ? {
        basis:perf.basis,runPaceSec:perf.runPaceSec,stationSeconds:Object.fromEntries(HX_TEAM_STATIONS.map(([key])=>[key,perf.stationSeconds?.[key]])),
        source:{kind:perf.source?.kind,category:perf.source?.category,date:perf.source?.date}
      } : null;
      if (existing && (existing.performance || !p)) continue;
      contacts.set(member.userId,{userId:member.userId,displayName:member.displayName,performance:p,
        sourceLabel:p ? "Resumo esportivo compartilhado em uma das suas equipes." : isTeam ? "Participante de uma das suas equipes." : "Cadastro disponível no seu clube. Informe uma marca para este cenário."});
    }
  }
  return {people:[...contacts.values()], incomplete};
}
function hxPlanningContactsWithLocal(local, contacts) {
  const people = new Map(local.map(p=>[p.userId,p]));
  for (const member of contacts) {
    const existing = people.get(member.userId);
    if (!existing) people.set(member.userId,member);
    else if (!existing.performance && member.performance) people.set(member.userId,{...existing,performance:member.performance,sourceLabel:member.sourceLabel});
  }
  return [...people.values()];
}

function HyroxTeams({ db, contextKey = "", planningRoster = [] }) {
  const h = React.createElement, own = !IS_PREVIEW && !!CURRENT_ROW.id && CURRENT_ROW.id === LS_USER.id;
  const history = [...(db.hyrox?._history || [])].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const [opened, setOpened] = useState(false), [teams, setTeams] = useState([]), [team, setTeam] = useState(null), [userId, setUserId] = useState("");
  const [busy, setBusy] = useState(""), [message, setMessage] = useState(""), [tone, setTone] = useState("info");
  const [name, setName] = useState(""), [format, setFormat] = useState("doubles"), [displayName, setDisplayName] = useState(String(db.alunos?.[0]?.nome || "").slice(0, 80)), [code, setCode] = useState("");
  const [invitation, setInvitation] = useState(null), [source, setSource] = useState(history.find(row => /^Individual /.test(row.category))?.id || "manual");
  const [roster, setRoster] = useState(null), [selectedMember, setSelectedMember] = useState("");
  const [manual, setManual] = useState({ category: "Individual Open", pace: "", stations: {} }), [sharedContext, setSharedContext] = useState(""), [consent, setConsent] = useState(false);
  const [comparable, setComparable] = useState(false), [suggestions, setSuggestions] = useState(null), [editor, setEditor] = useState(null), [confirmation, setConfirmation] = useState(null);
  const [directory,setDirectory] = useState(null);
  const plannerElement = useRef(null), [plannerRequest,setPlannerRequest] = useState(null);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.addEventListener !== "function") return;
    function openPlanner(event) {
      const format = event.detail && event.detail.format;
      const el = plannerElement.current;
      if (!el || !["doubles","relay"].includes(format)) return;
      el.open = true; setOpened(true); setPlannerRequest({format});
      const heading = el.querySelector("summary"); if (heading) heading.focus({preventScroll:true});
      el.scrollIntoView({block:"start"});
    }
    window.addEventListener("uh:open-hyrox-planner", openPlanner);
    if (typeof window.Event === "function" && typeof window.dispatchEvent === "function") window.dispatchEvent(new window.Event("uh:hyrox-planner-ready"));
    return () => window.removeEventListener("uh:open-hyrox-planner", openPlanner);
  }, []);
  const mounted = useRef(true), pending = useRef(false), serial = useRef(0), owner = useRef(contextKey), consentAccepted = useRef(null);
  owner.current = contextKey;
  const announce = (text, type = "info") => { setMessage(text); setTone(type); };
  const resetTeamTools = () => { setInvitation(null); setRoster(null); setSelectedMember(""); setSuggestions(null); setEditor(null); setConfirmation(null); setComparable(false); setConsent(false); };
  const run = async (action, input = {}, success = "") => {
    if (pending.current) return null;
    const request = ++serial.current, session = ctxNow(), context = contextKey;
    pending.current = true; setBusy(action); announce("Aguarde…", "progress");
    try {
      const response = await hyroxTeamRequest(action, input);
      if (!mounted.current || serial.current !== request || !ctxOk(session) || owner.current !== context) return null;
      if (response.userId && response.userId !== LS_USER.id) throw new Error("A conta mudou. Abra novamente a equipe.");
      if (response.userId) setUserId(response.userId);
      if (Array.isArray(response.teams)) setTeams(response.teams);
      if (action === "roster" && response.teamId === input.teamId && Array.isArray(response.candidates)) setRoster(response);
      if (response.team) {
        setTeam(response.team);
        setTeams(old => [{ id: response.team.id, name: response.team.name, format: response.team.format, ownerId:response.team.ownerId, memberCount: response.team.members.length, capacity: response.team.capacity }, ...old.filter(item => item.id !== response.team.id)]);
        setSuggestions(null); setComparable(false); setConsent(false);
      }
      announce(success, success ? "success" : "info"); return response;
    } catch (error) {
      if (mounted.current && serial.current === request && ctxOk(session) && owner.current === context) announce(error.message, "error");
      return null;
    } finally { if (serial.current === request) { pending.current = false; if (mounted.current) setBusy(""); } }
  };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; serial.current++; }; }, []);
  useEffect(() => {
    serial.current++; pending.current = false; setBusy(""); setTeam(null); setTeams([]); setUserId(""); resetTeamTools();
    setDirectory(null);
    if (opened && own) run("list");
  }, [contextKey, opened, own]);
  useEffect(() => {
    setDisplayName(String(db.alunos?.[0]?.nome || "").slice(0, 80)); setName(""); setCode(""); setFormat("doubles");
    setManual({ category: "Individual Open", pace: "", stations: {} }); setSharedContext("");
    setSource(history.find(row => /^Individual /.test(row.category))?.id || "manual");
    setConsent(false); consentAccepted.current = null;
  }, [contextKey, LS_USER.id]);
  useEffect(() => {
    if (!opened || !own || !teams.length || typeof window === "undefined" || !window.HyroxTeamPlanner) {setDirectory(null); return;}
    const session = ctxNow(), context = contextKey, viewer = LS_USER.id;
    let active = true;
    const current = () => active && mounted.current && ctxOk(session) && owner.current === context;
    hxPlanningContacts(teams,viewer,hyroxTeamRequest,current).then(result => {
      if (current()) setDirectory({...result,context,teams});
    });
    return () => {active = false;};
  }, [contextKey, opened, own, teams]);
  const currentDirectory = own && directory?.context === contextKey && directory.teams === teams ? directory : null;
  const selected = source !== "manual" ? history.find(item => item.id === source) : null;
  const shareFingerprint = JSON.stringify({ contextKey, teamId: team?.id, source, performance: source === "manual" ? manual : selected ? hyroxTeamSnapshot(selected) : null, sharedContext });
  useEffect(() => { setConsent(false); consentAccepted.current = null; }, [shareFingerprint]);
  const openTeam = async id => { resetTeamTools(); await run("detail", { teamId: id }); };
  const refresh = async () => {
    if (!team) return run("list", {}, "Equipes atualizadas.");
    const session = ctxNow(), context = contextKey, request = serial.current + 1;
    const response = await run("detail", { teamId: team.id }, "Equipe atualizada.");
    const updatedTeam = response?.team;
    if (!updatedTeam || !mounted.current || serial.current !== request || !ctxOk(session) || owner.current !== context || updatedTeam.ownerId !== LS_USER.id || updatedTeam.members.length >= updatedTeam.capacity) return response;
    return run("roster", { teamId: updatedTeam.id }, "Equipe e lista de atletas atualizadas.");
  };
  const choosePlan = plan => { setEditor({ ...plan, key: Date.now(), dataVersion: team.dataVersion, strategy: { ...JSON.parse(JSON.stringify(plan.strategy)), ...(plan.stale ? { status: "draft" } : {}) } }); announce(""); };
  const showAlternatives = () => {
    if (!own || !team) return;
    if (typeof window !== "undefined" && window.HyroxSharedAlternatives) { setSuggestions({comparable}); announce(""); return; }
    const strategy=hyroxTeamBlankStrategy(), members=team.members;
    if (members.length === (team.format==="relay" ? 4 : 2)) {
      strategy.stations.forEach((station,i) => { station.allocations=team.format==="relay" ?
        [{userId:members[i%4].userId,share:100}] : members.map(member=>({userId:member.userId,share:50})); });
    }
    choosePlan({title:team.format==="relay" ? "Rodízio inicial" : "Divisão inicial 50/50",strategy});
  };
  const share = async event => {
    event.preventDefault(); if (!consent || !team) return;
    try {
      if (consentAccepted.current !== shareFingerprint) throw new Error("Os dados do resumo mudaram. Confira e confirme novamente o compartilhamento.");
      let performance;
      if (source === "manual") {
        const read = (value, label) => { if (!String(value || "").trim()) return null; const seconds = hyroxImportSeconds(value); if (seconds === null || seconds <= 0) throw new Error("Confira o tempo de " + label + "."); return seconds; };
        performance = { schema: 1, basis: "manual", runPaceSec: read(manual.pace, "corrida"), stationSeconds: Object.fromEntries(HX_TEAM_STATIONS.map(([key, label]) => [key, read(manual.stations[key], label)])), source: { kind: "manual", event: "Referência informada", date: "", category: manual.category, sourceId: "" }, officialTotalSec: null, penaltySec: null, context: "" };
      } else {
        const record = history.find(item => item.id === source);
        if (!record) throw new Error("Escolha novamente o resultado que deseja compartilhar.");
        performance = hyroxTeamSnapshot(record);
      }
      performance.context = sharedContext.trim().slice(0, 500);
      await run("share", { teamId: team.id, consent: true, performance }, "Resumo compartilhado ✓. Os participantes já podem ver esses dados na equipe.");
    } catch (error) { announce(error.message, "error"); }
  };
  const memberName = id => team?.members.find(member => member.userId === id)?.displayName || "Participante anterior";
  const summary = performance => h("div", { className: "hx-team-performance" },
    h("p", { className: "tool-note small" }, performance.basis === "team" ? "Resultado coletivo — não representa o desempenho individual." : performance.basis === "manual" ? "Referência individual informada pela pessoa." : "Resultado individual."),
    h("p", { className: "tool-note small" }, [performance.source.event, performance.source.category, performance.source.date ? prettyDay(performance.source.date) : ""].filter(Boolean).join(" · ")),
    h("p", null, "Corrida: ", h("strong", null, performance.runPaceSec ? hxTeamClock(performance.runPaceSec) + "/km" : "não informada")),
    h("dl", { className: "hx-team-times" }, HX_TEAM_STATIONS.map(([key, label]) => h("div", { key }, h("dt", null, label), h("dd", null, hxTeamClock(performance.stationSeconds[key]) || "—")))),
    performance.officialTotalSec != null && h("p", { className: "tool-note small" }, "Total oficial: " + hxTeamClock(performance.officialTotalSec), performance.penaltySec != null ? " · Penalidades: " + hxTeamClock(performance.penaltySec) + " · Sem penalidades: " + hxTeamClock(performance.officialTotalSec - performance.penaltySec) : " · Penalidades não informadas"),
    performance.context && h("p", { className: "tool-note small" }, performance.context));
  const isOwner = team?.ownerId === userId;
  useEffect(() => {
    if (!opened || !own || !team || !isOwner || team.members.length >= team.capacity) return;
    setRoster(null); setSelectedMember("");
    run("roster", { teamId: team.id });
  }, [contextKey, opened, own, team?.id, team?.members.length, isOwner]);
  const candidates = (roster?.candidates || []).filter(candidate => !candidate.alreadyMember && !team?.members.some(member => member.userId === candidate.userId));
  const chosenMember = candidates.find(candidate => candidate.userId === selectedMember);
  const addExistingMember = async event => {
    event.preventDefault();
    if (!chosenMember || !team || !isOwner) return;
    const result = await run("addMember", { teamId: team.id, userId: chosenMember.userId }, chosenMember.canSyncProfile ? "Participante adicionado ✓. Os tempos esportivos disponíveis no cadastro foram vinculados à equipe." : "Participante adicionado ✓. A equipe já aparece na conta dessa pessoa, onde ela pode sincronizar os próprios tempos.");
    if (result) { setSelectedMember(""); setInvitation(null); }
  };
  const doConfirmation = async () => {
    const next = confirmation; setConfirmation(null);
    const response = await run(next.action, { teamId: team.id, ...(next.userId ? { userId: next.userId } : {}), ...(next.action === "deletePlan" ? { id: next.id, version: next.version } : {}) }, next.action === "leave" ? "Você saiu da equipe." : next.action === "deletePlan" ? "Estratégia removida." : "Participante removido. Os convites anteriores foram cancelados.");
    if (response && next.action === "leave") { setTeam(null); setTeams(old => old.filter(item => item.id !== next.teamId)); resetTeamTools(); }
    if (response && next.action === "removeMember") setInvitation(null);
  };
  return h("details", { ref:plannerElement, className: "feature-card hx-teams", onToggle: event => { if (event.target === event.currentTarget) setOpened(event.currentTarget.open); } },
    h("summary", null, "Duplas e quartetos"),
    opened && typeof window !== "undefined" && window.HyroxTeamPlanner && h(window.HyroxTeamPlanner, { key:contextKey, roster:currentDirectory ? hxPlanningContactsWithLocal(planningRoster,currentDirectory.people) : planningRoster, team:own?team:null, own,
      clubRoster:own && team && roster && roster.teamId===team.id ? {teamId:team.id,candidates:(roster.candidates || []).map(c=>({userId:c.userId,displayName:c.displayName}))} : null,
      convertTest:hxPlannerTestPace,openRequest:plannerRequest,onReview:plan=>{
        if(!team) return; choosePlan(plan);
        requestAnimationFrame(()=>{ const editor=plannerElement.current?.querySelector(".hx-team-editor"); if(editor){editor.scrollIntoView({block:"start"});editor.querySelector("input")?.focus({preventScroll:true});} });
      } }),
    currentDirectory?.incomplete && h("p", {className:"tool-note", role:"status"}, "Alguns participantes das suas equipes não carregaram. Toque em Atualizar para tentar novamente."),
    !own ? h("p", { className: "tool-note" }, "Entre na sua conta e abra seu próprio perfil para criar uma equipe ou aceitar um convite.") : h(React.Fragment, null,
      h("p", { className: "tool-note" }, "Juntem os dados de cada pessoa, comparem as etapas e montem alternativas de estratégia que aparecem para todos da equipe."),
      h("div", { className: "hx-team-actions" }, h("button", { className: "race-button secondary", type: "button", disabled: !!busy, onClick: refresh }, busy === "list" || busy === "detail" || busy === "roster" ? "Atualizando…" : "Atualizar"), team && h("button", { className: "text-toggle", type: "button", disabled: !!busy, onClick: () => { setTeam(null); resetTeamTools(); announce(""); } }, "Ver minhas equipes")),
      !team ? h(React.Fragment, null,
        teams.length > 0 && h("ul", { className: "hx-result-list" }, teams.map(item => h("li", { key: item.id }, h("div", null, h("strong", null, item.name), h("span", null, (item.format === "relay" ? "Quarteto" : "Dupla") + " · " + item.memberCount + "/" + item.capacity + " participantes")), h("button", { className: "race-button secondary", disabled: !!busy, onClick: () => openTeam(item.id) }, "Abrir equipe")))),
        h("label", { className: "tool-field" }, "Seu nome para a equipe", h("input", { value: displayName, maxLength: 80, onChange: event => setDisplayName(event.target.value) })),
        h("details", null, h("summary", null, "Criar equipe"), h("form", { onSubmit: async event => { event.preventDefault(); resetTeamTools(); await run("create", { name, format, displayName }, "Equipe criada. Adicione os atletas já cadastrados ou use um convite para alguém de fora."); } },
          h("label", { className: "tool-field" }, "Nome da equipe", h("input", { required: true, maxLength: 80, value: name, onChange: event => setName(event.target.value), placeholder: "Nome da dupla ou quarteto" })),
          h("label", { className: "tool-field" }, "Formato", h("select", { value: format, onChange: event => setFormat(event.target.value) }, h("option", { value: "doubles" }, "Dupla — 2 pessoas"), h("option", { value: "relay" }, "Quarteto — 4 pessoas"))),
          h("button", { className: "race-button", disabled: !!busy || !displayName.trim(), type: "submit" }, "Criar equipe"))),
        h("details", null, h("summary", null, "Entrar com convite"), h("form", { onSubmit: async event => { event.preventDefault(); resetTeamTools(); await run("join", { code, displayName }, "Convite aceito ✓. Escolha quais dados deseja compartilhar."); } },
          h("label", { className: "tool-field" }, "Código recebido", h("input", { value: code, maxLength: 64, autoComplete: "off", onChange: event => setCode(event.target.value) })),
          h("p", { className: "tool-note small" }, "Entrar permite ver os resumos e estratégias da equipe. Seus tempos só aparecem após você escolher e compartilhar um resumo."),
          h("button", { className: "race-button", type: "submit", disabled: !!busy || !code.trim() || !displayName.trim() }, "Aceitar convite")))) : h(React.Fragment, null,
        h("h4", null, team.name), h("p", { className: "tool-note small" }, (team.format === "relay" ? "Quarteto" : "Dupla") + " · " + team.members.length + "/" + team.capacity + " participantes"),
        isOwner && h("section", { className: "hx-team-roster" },
          h("h5", null, "Adicionar da minha equipe no app"),
          team.members.length >= team.capacity ? h("p", { className: "tool-note small" }, "A equipe está completa.") : h(React.Fragment, null,
            h("p", { className: "tool-note small" }, "Escolha uma pessoa cadastrada com o mesmo treinador. A lista inclui atletas fora dos grupos de treino. Ela entra diretamente, sem receber ou copiar um código."),
            busy === "roster" && h("p", { className: "tool-note small", role: "status" }, "Buscando os atletas da sua equipe…"),
            roster && candidates.length === 0 && h("p", { className: "tool-note small" }, roster.scope === "none" ? "Não encontramos um vínculo válido com o treinador neste perfil. Confira o cadastro no painel do coach." : "Todos os atletas disponíveis já estão nesta equipe ou não há outros cadastros vinculados."),
            roster && candidates.length > 0 && h("p", { className: "tool-note small" }, candidates.length + (candidates.length === 1 ? " atleta disponível para adicionar." : " atletas disponíveis para adicionar.")),
            candidates.length > 0 && h("form", { onSubmit: addExistingMember },
              h("label", { className: "tool-field" }, "Atleta já cadastrado", h("select", { value: chosenMember ? selectedMember : "", disabled: !!busy, onChange: event => setSelectedMember(event.target.value) },
                h("option", { value: "" }, "Escolher atleta da equipe"), candidates.map(candidate => h("option", { key: candidate.userId, value: candidate.userId }, candidate.displayName)))),
              chosenMember && h("p", { className: "tool-note small" }, chosenMember.canSyncProfile ? "Os tempos esportivos do cadastro serão sincronizados. A pessoa pode pausar esse compartilhamento na própria conta." : "A equipe aparecerá na conta da pessoa. Ela poderá ativar a sincronização dos próprios tempos; nenhum histórico privado será copiado."),
              h("button", { type: "submit", className: "race-button", disabled: !!busy || !chosenMember }, busy === "addMember" ? "Adicionando…" : "Adicionar à equipe")),
            h("button", { type: "button", className: "text-toggle", disabled: !!busy, onClick: () => run("roster", { teamId: team.id }, "Cadastros da equipe atualizados.") }, "Atualizar lista de atletas"))),
        isOwner && h("details", { className: "hx-team-external" }, h("summary", null, "Convidar alguém de fora"),
          h("p", { className: "tool-note small" }, "O código serve para uma pessoa que ainda não está vinculada à sua equipe no app. Ao aceitar na própria conta, ela entra nesta dupla ou quarteto."),
          h("div", { className: "hx-team-actions" },
          h("button", { className: "race-button secondary", type: "button", disabled: !!busy || team.members.length >= team.capacity, onClick: async () => { const result = await run("invite", { teamId: team.id }, "Convite gerado. Ele vale por 7 dias e aceita uma pessoa."); if (result) setInvitation(result); } }, "Gerar convite"),
          h("button", { className: "text-toggle", type: "button", disabled: !!busy, onClick: async () => { if (await run("revokeInvites", { teamId: team.id }, "Convites pendentes cancelados.")) setInvitation(null); } }, "Cancelar convites pendentes")),
          invitation && h("div", { className: "hx-team-invite" }, h("label", { className: "tool-field" }, "Código para enviar ao participante", h("input", { readOnly: true, value: invitation.code, onFocus: event => event.target.select() })), h("button", { type: "button", className: "race-button secondary", onClick: async () => { try { await navigator.clipboard.writeText(invitation.code); announce("Convite copiado ✓. Envie à pessoa que vai participar.", "success"); } catch { announce("Selecione o código e use Copiar no seu dispositivo."); } } }, "Copiar convite"))),
        h("div", { className: "hx-team-members" }, team.members.map(member => h("article", { key: member.userId, className: "hx-team-member" },
          h("h5", null, member.displayName, member.userId === userId ? " · você" : ""),
          ["self", "coach"].includes(member.sync?.mode) && h("p", { className: "tool-note small" }, "Sincronização automática do cadastro", member.sync.mode === "coach" && member.sync.managedByName ? " · vinculada por " + member.sync.managedByName : "", member.sync.sourceKind === "history" ? " · resultado individual" : member.sync.sourceKind === "registered" ? " · tempos registrados" : ""),
          member.performance ? summary(member.performance) : h("p", { className: "tool-note small" }, ["self", "coach"].includes(member.sync?.mode) ? "Nenhuma referência individual válida está disponível no cadastro. Os tempos aparecerão após serem registrados." : member.sync?.mode === "off" ? "Compartilhamento pausado por esta pessoa." : "Ainda não compartilhou um resumo de desempenho."),
          member.userId === userId && !["self", "coach"].includes(member.sync?.mode) && h("div", { className: "hx-team-self-sync" },
            h("p", { className: "tool-note small" }, "Sincronize sua prova individual mais recente ou os tempos registrados no app. As atualizações aparecem para a equipe quando ela é aberta; você pode parar de compartilhar quando quiser."),
            h("button", { className: "race-button secondary", type: "button", disabled: !!busy, onClick: () => run("syncProfile", { teamId: team.id, enabled: true, consent: true }, "Sincronização ativada ✓. Seus tempos esportivos disponíveis serão atualizados para esta equipe.") }, "Sincronizar meus tempos do app")),
          member.userId === userId && member.performance && h("button", { className: "text-toggle", type: "button", disabled: !!busy, onClick: () => run("unshare", { teamId: team.id }, "Seu resumo deixou de ser compartilhado com a equipe.") }, "Parar de compartilhar meu resumo"),
          member.userId === userId && !member.performance && ["self", "coach"].includes(member.sync?.mode) && h("button", { className: "text-toggle", type: "button", disabled: !!busy, onClick: () => run("syncProfile", { teamId: team.id, enabled: false }, "Sincronização pausada. Seu resumo deixou de ser compartilhado.") }, "Pausar sincronização"),
          isOwner && member.userId !== userId && h("button", { className: "text-toggle", type: "button", disabled: !!busy, onClick: () => setConfirmation({ action: "removeMember", userId: member.userId, teamId: team.id, text: "Remover " + member.displayName + " da equipe? Essa pessoa perderá o acesso e os convites pendentes serão cancelados." }) }, "Remover participante")))),
        h("details", null, h("summary", null, "Compartilhar meus tempos"), h("form", { onSubmit: share },
          h("label", { className: "tool-field" }, "Resumo que quero compartilhar", h("select", { value: source, onChange: event => { setSource(event.target.value); setConsent(false); } }, h("option", { value: "manual" }, "Informar referências individuais"), history.map(record => h("option", { key: record.id, value: record.id }, record.name + " · " + record.category)))),
          selected && summary(hyroxTeamSnapshot(selected)),
          source === "manual" && h(React.Fragment, null,
            h("p", { className: "tool-note small" }, "Informe seu tempo individual para cada estação completa. Tempos coletivos de duplas ou quartetos não medem a capacidade individual."),
            h("label", { className: "tool-field" }, "Categoria de referência", h("select", { value: manual.category, onChange: event => { setManual(old => ({ ...old, category: event.target.value })); setConsent(false); } }, h("option", null, "Individual Open"), h("option", null, "Individual Pro"))),
            h("label", { className: "tool-field" }, "Corrida por km", h("input", { inputMode: "numeric", value: manual.pace, placeholder: "mm:ss", onChange: event => { setManual(old => ({ ...old, pace: event.target.value })); setConsent(false); } })),
            h("div", { className: "hx-legs" }, HX_TEAM_STATIONS.map(([key, label]) => h("label", { key }, h("span", null, label), h("input", { inputMode: "numeric", value: manual.stations[key] || "", placeholder: "mm:ss", onChange: event => { setManual(old => ({ ...old, stations: { ...old.stations, [key]: event.target.value } })); setConsent(false); } }))))),
          h("label", { className: "tool-field" }, "Contexto que quero compartilhar (opcional)", h("textarea", { rows: 2, maxLength: 500, value: sharedContext, onChange: event => { setSharedContext(event.target.value); setConsent(false); } })),
          h("label", { className: "hx-team-check" }, h("input", { type: "checkbox", checked: consent, onChange: event => { setConsent(event.target.checked); consentAccepted.current = event.target.checked ? shareFingerprint : null; } }), "Quero compartilhar este resumo e o contexto acima com os participantes desta equipe."),
          h("button", { className: "race-button", type: "submit", disabled: !!busy || !consent }, busy === "share" ? "Compartilhando…" : "Compartilhar resumo"))),
        h("section", { className: "hx-team-strategies" }, h("h4", null, "Estratégias da equipe"),
          h("p", { className: "tool-note small" }, "Cada pessoa pode propor alternativas. Quando os participantes ou tempos mudam, as estratégias anteriores ficam marcadas para revisão."),
          h("label", { className: "hx-team-check" }, h("input", { type: "checkbox", checked: comparable, onChange: event => { setComparable(event.target.checked); setSuggestions(null); } }), "Conferi que categoria, cargas e distâncias das referências são compatíveis."),
          h("div", { className: "hx-team-actions" }, h("button", { className: "race-button secondary", type: "button", disabled: !!busy, onClick: showAlternatives }, "Montar alternativas"), h("button", { className: "race-button secondary", type: "button", disabled: !!busy, onClick: () => choosePlan({ title: "Minha estratégia", strategy: hyroxTeamBlankStrategy() }) }, "Criar estratégia manual")),
          suggestions && typeof window !== "undefined" && window.HyroxSharedAlternatives && h("div",{className:"uh-plan"},
            h(window.HyroxSharedAlternatives,{key:team.id+":"+team.dataVersion,team,shared:true,initialComparable:suggestions.comparable,onReview:choosePlan})),
          editor && h(HyroxTeamPlanEditor, { key: editor.key, initial: editor, team, busy: !!busy, onCancel: () => setEditor(null), onSave: async value => { const result = await run("plan", { teamId: team.id, dataVersion: editor.dataVersion, ...(editor.id ? { id: editor.id, version: editor.version } : {}), ...value }, "Estratégia salva ✓. Todos da equipe já podem consultá-la."); if (result) setEditor(null); } }),
          !(team.plans || []).length && !editor && h("p", { className: "tool-note small" }, "Ainda não há estratégias salvas nesta equipe."),
          (team.plans || []).map(plan => h("details", { key: plan.id, className: "hx-team-plan" }, h("summary", null, plan.title + " · " + memberName(plan.authorId)),
            h("p", { className: "tool-note small" }, plan.stale ? "Dados da equipe mudaram. Revise esta estratégia antes de usar." : plan.strategy.status === "ready" ? "Pronta para discutir com a equipe" : "Rascunho"),
            h("dl", { className: "hx-team-plan-rows" }, HX_TEAM_STATIONS.map(([key, label]) => { const row = plan.strategy.stations.find(item => item.key === key); return h("div", { key }, h("dt", null, label), h("dd", null, row?.allocations.length ? row.allocations.map(item => memberName(item.userId) + (team.format === "doubles" ? " " + item.share + "%" : "")).join(" · ") : "A definir", row?.targetSec ? " · " + hxTeamClock(row.targetSec) : "")); })),
            h("p", { className: "tool-note small" }, [plan.strategy.runPaceSec ? "Ritmo: " + hxTeamClock(plan.strategy.runPaceSec) + "/km" : "", plan.strategy.targetSec ? "Meta: " + hxTeamClock(plan.strategy.targetSec) : ""].filter(Boolean).join(" · ")),
            plan.strategy.notes && h("p", { className: "tool-note small" }, plan.strategy.notes),
            h("div", { className: "hx-team-actions" }, plan.authorId === userId && h("button", { className: "race-button secondary", disabled: !!busy, type: "button", onClick: () => choosePlan(plan) }, "Editar minha estratégia"), h("button", { className: "race-button secondary", disabled: !!busy, type: "button", onClick: () => choosePlan({ title: (plan.title + " · alternativa").slice(0, 80), strategy: { ...plan.strategy, status: "draft" } }) }, "Criar minha alternativa"), plan.authorId === userId && h("button", { className: "text-toggle", disabled: !!busy, type: "button", onClick: () => setConfirmation({ action: "deletePlan", id: plan.id, version: plan.version, text: "Remover esta estratégia da equipe?" }) }, "Remover minha estratégia"))))),
        h("button", { className: "text-toggle", type: "button", disabled: !!busy, onClick: () => setConfirmation({ action: "leave", teamId: team.id, text: "Sair desta equipe? Seu resumo e suas estratégias deixarão de aparecer. Se você administra a equipe, a administração passa para outro participante; se estiver sozinho, a equipe será encerrada." }) }, "Sair da equipe"),
        confirmation && h("div", { className: "hx-feedback warning" }, h("p", null, confirmation.text), h("div", { className: "hx-team-actions" }, h("button", { type: "button", className: "race-button secondary", disabled: !!busy, onClick: doConfirmation }, "Confirmar"), h("button", { type: "button", className: "text-toggle", onClick: () => setConfirmation(null) }, "Cancelar"))))),
    message && h("p", { className: "hx-feedback " + tone, role: tone === "error" ? "alert" : "status", "aria-live": "polite" }, message));
}

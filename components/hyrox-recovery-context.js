// Recorded training context; no physiological recovery score or time credit.
function hyroxPriorWindow(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day || "")) throw new Error("Confira a data da prova antes de consultar o histórico.");
  const check = new Date(day + "T00:00:00Z");
  if (!Number.isFinite(check.getTime()) || check.toISOString().slice(0, 10) !== day) throw new Error("Data de prova inválida.");
  const [year, month, date] = day.split("-").map(Number);
  const before = new Date(year, month - 1, date), after = new Date(year, month - 1, date - 28);
  return { after: Math.floor(after.getTime() / 1000), before: Math.floor(before.getTime() / 1000) };
}
function hyroxLocalActivityDay(value) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-") : "";
}
function hyroxActivityContext(rows, raceDay) {
  const window = hyroxPriorWindow(raceDay), raceUTC = Date.parse(raceDay + "T00:00:00Z");
  const groups = new Map(), activities = [], ids = new Set();
  for (const row of (Array.isArray(rows) ? rows.slice(0, 200) : [])) {
    const id = String(row?.id || ""), dateValue = typeof row?.date === "string" ? row.date : "", start = Date.parse(dateValue), day = hyroxLocalActivityDay(dateValue);
    if (!/^\d{1,24}$/.test(id) || ids.has(id) || !day || !(start >= window.after * 1000 && start < window.before * 1000)) continue;
    const daysBefore = Math.round((raceUTC - Date.parse(day + "T00:00:00Z")) / 86400000);
    if (daysBefore < 1 || daysBefore > 28) continue;
    ids.add(id);
    const number = value => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
    const distanceMeters = number(row.distance), movingSeconds = number(row.duration);
    const sport = String(row.sport || "Outras atividades").slice(0, 60);
    const activity = { source: "Strava", id, name: String(row.name || sport).slice(0, 160), sport, startDate: dateValue, localDate: day, daysBefore, distanceMeters, movingSeconds, elapsedSeconds: null, url: "https://www.strava.com/activities/" + id };
    activities.push(activity);
    const group = groups.get(sport) || { sport, count7: 0, count28: 0, moving7: 0, moving28: 0, distance7: 0, distance28: 0, missingTime: 0 };
    group.count28++; group.moving28 += movingSeconds || 0; group.distance28 += distanceMeters || 0;
    if (movingSeconds === null || movingSeconds === 0) group.missingTime++;
    if (daysBefore <= 7) { group.count7++; group.moving7 += movingSeconds || 0; group.distance7 += distanceMeters || 0; }
    groups.set(sport, group);
  }
  activities.sort((a, b) => b.startDate.localeCompare(a.startDate));
  return {
    activities,
    summary: { schema: 1, source: "Strava", beforeDate: raceDay, lookbackDays: 28, count: activities.length, possibleTruncation: Array.isArray(rows) && rows.length >= 200, complete: false, groups: [...groups.values()], observedAt: new Date().toISOString() }
  };
}
const HYROX_CONTEXT_REQUESTS = new Map();
function hyroxLoadTrainingContext(day) {
  if (IS_PREVIEW || !CURRENT_ROW.id || CURRENT_ROW.id !== LS_USER.id) return Promise.reject(new Error("Abra seu próprio perfil para consultar suas atividades."));
  const key = LS_USER.id + "|" + day, cached = HYROX_CONTEXT_REQUESTS.get(key);
  if (cached && cached.expires > Date.now() && ctxOk(cached.session)) return cached.promise;
  const session = ctxNow(), entry = { session, expires: Date.now() + 120000 };
  entry.promise = Promise.resolve().then(() => {
    if (!ctxOk(session)) throw new Error("A conta mudou. Atualize o contexto da prova.");
    return bpIntegration("sync", hyroxPriorWindow(day));
  }).then(result => {
    if (!ctxOk(session)) throw new Error("A conta mudou. Atualize o contexto da prova.");
    return hyroxActivityContext(result.activities, day);
  }).catch(error => { if (HYROX_CONTEXT_REQUESTS.get(key) === entry) HYROX_CONTEXT_REQUESTS.delete(key); throw error; });
  HYROX_CONTEXT_REQUESTS.set(key, entry);
  for (const [oldKey, old] of HYROX_CONTEXT_REQUESTS) if (old.expires < Date.now() || !ctxOk(old.session)) HYROX_CONTEXT_REQUESTS.delete(oldKey);
  return entry.promise;
}
function HyroxRecoverySync({ db, update, contextKey }) {
  const h = React.createElement, own = !IS_PREVIEW && !!CURRENT_ROW.id && CURRENT_ROW.id === LS_USER.id;
  const history = (db.hyrox?._history || []).filter(row => row?.id && row.date && row.total > 0);
  const signature = JSON.stringify(history.map(row => [row.id, row.date]));
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!own || !update || !history.length) return;
    let active = true; const session = ctxNow(), profile = CURRENT_ROW.id;
    const current = () => active && ctxOk(session) && CURRENT_ROW.id === profile && profile === LS_USER.id;
    const queue = history.filter(row => {
      const age = Date.now() - Date.parse(row.trainingContext?.observedAt || "");
      return row.trainingContext?.beforeDate !== row.date || !(age >= 0 && age < 86400000);
    }).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6);
    if (!queue.length) return;
    setMessage("Atualizando automaticamente o contexto de atividades das suas provas…");
    (async () => {
      let count = 0, failed = 0;
      for (const race of queue) {
        if (!current()) return;
        try {
          const value = await hyroxLoadTrainingContext(race.date);
          if (!current()) return;
          update(latest => { const row = (latest.hyrox?._history || []).find(item => item.id === race.id && item.date === race.date); if (row) row.trainingContext = value.summary; });
          count++;
        } catch { failed++; }
      }
      if (current()) setMessage(failed ? "Parte do contexto de atividades não pôde ser consultada. A confiança indica quando faltam dados; confira a conexão do Strava em Ferramentas." : "Contexto de atividades atualizado automaticamente para " + count + " prova" + (count === 1 ? "" : "s") + ". Veja os limites de recuperação na confiança da estimativa.");
    })();
    return () => { active = false; };
  }, [contextKey, own, signature]);
  return own && message ? h("p", { className: "tool-note small", role: "status" }, message) : null;
}
function hyroxSessionLoad(rpe, minutes) {
  if (rpe === "" && minutes === "") return null;
  const effort = Number(rpe), duration = Number(minutes);
  if (rpe === "" || minutes === "" || !Number.isFinite(effort) || effort < 0 || effort > 10 || !Number.isFinite(duration) || duration <= 0 || duration > 10080) throw new Error("Para calcular a carga percebida, informe esforço de 0 a 10 e a duração total da sessão em minutos.");
  return { sessionRpe: effort, sessionMinutes: duration, rpeLoadAu: Math.round(effort * duration * 10) / 10, effortSource: "athlete_report", effortRetrospective: true, effortReportedAt: new Date().toISOString() };
}
function HyroxPriorActivities({ record, onUpdate }) {
  const h = React.createElement;
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(""), [data, setData] = useState(null), [selected, setSelected] = useState("");
  const [rpe, setRpe] = useState(""), [minutes, setMinutes] = useState("");
  const mounted = useRef(true), request = useRef(0), pending = useRef(false), dataOwner = useRef(null);
  const profile = String(CURRENT_ROW.id || ""), own = !IS_PREVIEW && !!profile && profile === LS_USER.id;
  const owner = useRef(profile); owner.current = profile;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; request.current++; }; }, []);
  useEffect(() => { request.current++; pending.current = false; dataOwner.current = null; setBusy(false); setData(null); setSelected(""); setRpe(""); setMinutes(""); setMessage(""); }, [record.id, record.date, profile]);
  const search = async () => {
    if (pending.current) return;
    if (!own || !onUpdate) { setMessage("Abra seu próprio perfil para consultar suas atividades."); return; }
    const serial = ++request.current, session = ctxNow(), context = profile;
    const current = () => mounted.current && request.current === serial && ctxOk(session) && owner.current === context && CURRENT_ROW.id === LS_USER.id;
    pending.current = true; setBusy(true); setMessage("Consultando as atividades dos 28 dias anteriores à prova…"); setData(null);
    try {
      const value = await hyroxLoadTrainingContext(record.date);
      if (!current()) return;
      dataOwner.current = { profile: context, session, recordId: record.id, date: record.date };
      setData(value); setSelected("");
      onUpdate({ trainingContext: value.summary });
      setMessage(value.activities.length ? "Contexto atualizado automaticamente ✓. As atividades registradas entram na avaliação de confiança; você pode vincular uma delas para detalhar." : "Nenhuma atividade foi retornada nesse período. Isso não confirma que houve descanso: confira a conta e a disponibilidade do histórico no Strava.");
    } catch (error) { if (current()) setMessage(error.message || "Não foi possível consultar o Strava. Confira a conexão em Ferramentas."); }
    finally { if (request.current === serial) { pending.current = false; if (mounted.current) setBusy(false); } }
  };
  useEffect(() => {
    if (!own || !onUpdate) return;
    const cache = record.trainingContext, age = Date.now() - Date.parse(cache?.observedAt || "");
    if (cache?.beforeDate === record.date && age >= 0 && age < 86400000) return;
    search();
  }, [record.id, record.date, profile, own]);
  const save = () => {
    if (!own || !onUpdate || !data) return;
    try {
      const context = dataOwner.current;
      if (!context || context.profile !== profile || context.recordId !== record.id || context.date !== record.date || !ctxOk(context.session)) throw new Error("O perfil mudou. Atualize o contexto antes de guardar uma atividade.");
      const activity = data.activities.find(item => item.id === selected), load = activity ? hyroxSessionLoad(rpe, minutes) : null;
      onUpdate({ trainingContext: data.summary, ...(activity ? { priorActivity: { ...activity, ...load } } : {}) });
      setMessage("Contexto das atividades adicionado ✓. Confira o aviso de salvamento do aplicativo.");
    } catch (error) { setMessage(error.message); }
  };
  const summary = data?.summary || record.trainingContext;
  const previous = record.priorActivity;
  const activityUrl = previous && /^\d{1,24}$/.test(String(previous.id)) ? "https://www.strava.com/activities/" + previous.id : "";
  const duration = seconds => seconds > 0 ? raceClock(Math.round(seconds)) : "—";
  const distance = meters => typeof meters === "number" ? (meters / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 2 }) + " km" : "distância não informada";
  return h("div", { className: "hx-recovery-activities" },
    h("h5", null, "Atividades anteriores e recuperação"),
    h("p", { className: "tool-note small" }, "Corrida, musculação, workout, bicicleta e outras modalidades entram no contexto. A janela de 28 dias organiza o histórico; ela não define um prazo obrigatório de recuperação."),
    previous && h("div", { className: "hx-feedback info" }, h("strong", null, previous.name),
      h("p", null, [previous.sport, prettyDay(previous.localDate), previous.distanceMeters > 0 ? distance(previous.distanceMeters) : ""].filter(Boolean).join(" · ")),
      h("p", null, previous.daysBefore + " dias entre a data da atividade e a prova", previous.movingSeconds > 0 ? " · " + duration(previous.movingSeconds) + " em movimento" : ""),
      typeof previous.rpeLoadAu === "number" && h("p", null, "Carga percebida desta sessão: " + previous.rpeLoadAu + " unidades arbitrárias (esforço " + previous.sessionRpe + "/10 × " + previous.sessionMinutes + " min). Relato posterior; não é um índice de recuperação."),
      activityUrl && h("a", { href: activityUrl, target: "_blank", rel: "noopener noreferrer", className: "text-toggle" }, "Conferir atividade no Strava"),
      own && onUpdate && h("button", { type: "button", className: "text-toggle", onClick: () => onUpdate({ priorActivity: null }) }, "Desvincular atividade")),
    summary && h("div", null,
      h("p", { className: "tool-note small" }, summary.count + " atividades disponíveis antes de " + prettyDay(summary.beforeDate) + ". Tempos abaixo são tempos em movimento registrados."),
      h("div", { className: "hx-recovery-table" },
        h("table", { className: "tool-table" },
          h("thead", null, h("tr", null, ["Modalidade", "Sessões 7 dias", "Tempo 7 dias", "Tempo 28 dias"].map(label => h("th", { key: label }, label)))),
          h("tbody", null, (summary.groups || []).map(group => h("tr", { key: group.sport },
            h("td", null, group.sport), h("td", null, group.count7), h("td", null, duration(group.moving7)), h("td", null, duration(group.moving28))))))),
      summary.possibleTruncation && h("p", { className: "tool-note small" }, "A consulta atingiu o limite de 200 atividades e pode estar incompleta."),
      (summary.groups || []).some(group => group.missingTime > 0) && h("p", { className: "tool-note small" }, "Há atividades sem duração válida. Os totais mostram somente os tempos disponíveis."),
      h("p", { className: "tool-note small" }, "Dias sem registro não comprovam descanso. Tempo em movimento não inclui todas as pausas e não informa o horário de término do treino.")),
    own && onUpdate && h("button", { type: "button", disabled: busy, className: "race-button secondary", onClick: search }, busy ? "Consultando Strava…" : "Atualizar contexto do Strava"),
    data?.activities.length > 0 && h(React.Fragment, null,
      h("label", { className: "tool-field" }, "Atividade para vincular (opcional)", h("select", { value: selected, onChange: event => { setSelected(event.target.value); setRpe(""); setMinutes(""); } }, h("option", { value: "" }, "Guardar apenas o resumo do período"), data.activities.map(activity => h("option", { key: activity.id, value: activity.id }, [prettyDay(activity.localDate), activity.name, activity.sport, activity.distanceMeters > 0 ? distance(activity.distanceMeters) : duration(activity.movingSeconds)].join(" · "))))),
      selected && h("details", null, h("summary", null, "Informar esforço desta sessão (opcional)"),
        h("p", { className: "tool-note small" }, "Preencha apenas se tiver essas informações. O esforço e a duração ficam identificados como relato posterior. Use a duração da sessão, incluindo as pausas que fazem parte do treino; o tempo em movimento do Strava não substitui esse valor."),
        h("div", { className: "tool-inputs" }, h("label", { className: "tool-field" }, "Esforço percebido (0 a 10)", h("input", { type: "number", min: 0, max: 10, step: 0.5, value: rpe, onChange: event => setRpe(event.target.value) })), h("label", { className: "tool-field" }, "Duração total da sessão (min)", h("input", { type: "number", min: 1, max: 10080, value: minutes, onChange: event => setMinutes(event.target.value) }))),
        h("p", { className: "tool-note small" }, "Carga da sessão = esforço × minutos. Esse indicador ajuda a registrar carga; não prevê dias de recuperação ou minutos no HYROX.")),
      h("button", { type: "button", className: "race-button secondary", onClick: save, disabled: busy }, "Guardar contexto destas atividades")),
    h("details", null, h("summary", null, "Como usamos os estudos"),
      h("p", { className: "tool-note small" }, "Recuperação varia com intensidade, volume, modalidade e pessoa. O app combina atividades registradas com seu relato e permite escolher as provas usadas na estimativa. Os estudos não fornecem um desconto universal de tempo para o HYROX."),
      h("p", { className: "tool-note small" }, h("a", { href: "https://pubmed.ncbi.nlm.nih.gov/11708692/", target: "_blank", rel: "noopener noreferrer" }, "Foster et al. · carga por esforço percebido"), " · ", h("a", { href: "https://pubmed.ncbi.nlm.nih.gov/28965198/", target: "_blank", rel: "noopener noreferrer" }, "Morán-Navarro et al. · recuperação após musculação"))),
    message && h("p", { className: "tool-note small", role: "status" }, message));
}
function GarminActivityGuide() {
  const h = React.createElement;
  return h("details", { className: "feature-card hx-garmin-guide" },
    h("summary", null, "Garmin: atividades automáticas"),
    h("p", { className: "tool-note" }, "Conecte Garmin Connect e Strava uma vez. As atividades que chegarem ao Strava entram na sincronização automática do UltraHybrid ao abrir o app."),
    h("ol", { className: "hx-steps" },
      h("li", null, "No Strava, abra Configurações e a opção de conectar aplicativo ou dispositivo."),
      h("li", null, "Escolha Garmin, entre na conta Garmin Connect e autorize o compartilhamento de atividades."),
      h("li", null, "Mantenha o Strava conectado aqui no UltraHybrid. Corridas, workouts e outras modalidades disponíveis serão consideradas no contexto das suas provas.")),
    h("a", { href: "https://support.strava.com/pt/articles/15401903-garmin-e-strava", target: "_blank", rel: "noopener noreferrer", className: "race-button secondary" }, "Ver instruções oficiais de conexão"),
    h("p", { className: "tool-note small" }, "Essa conexão traz atividades. Sono, HRV e Body Battery precisam de uma conexão direta adicional com o Garmin, que ainda não está ativada neste app. Atividades antigas ausentes podem ser importadas nos formatos FIT, TCX, GPX, ZIP ou CSV do Garmin abaixo."));
}

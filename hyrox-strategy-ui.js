/* global React */
(function (scope) {
  "use strict";

  const h = (...args) => scope.React.createElement(...args);
  const array = value => Array.isArray(value) ? value : [];
  const validRuns = runs => Array.isArray(runs) && runs.length === 8 && Array.from(runs).every(v => Number.isFinite(v) && v > 0);
  const sum = values => values.reduce((a, b) => a + b, 0);
  const two = n => String(n).padStart(2, "0");
  const datePt = d => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d.split("-").reverse().join("/") : "";
  const numberPt = n => Number.isFinite(n) ? n.toLocaleString("pt-BR", {maximumFractionDigits: 1}) : "—";
  function clock(seconds) {
    if (!Number.isFinite(seconds)) return "—";
    const t = Math.round(Math.abs(seconds)), s = two(t % 60), m = Math.floor(t / 60);
    return m >= 60 ? Math.floor(m / 60) + ":" + two(m % 60) + ":" + s : m + ":" + s;
  }
  function signed(seconds) {
    if (!Number.isFinite(seconds)) return "—";
    return (Math.round(seconds) === 0 ? "" : seconds > 0 ? "+" : "−") + clock(seconds);
  }
  function splitInput(text) {
    const parts = String(text).trim().split(":");
    if (parts.length < 2 || parts.length > 3 || !/^\d{1,3}$/.test(parts[0]) ||
      !parts.slice(1).every(x => /^[0-5]\d$/.test(x))) return NaN;
    return parts.reduce((s, part) => 60 * s + Number(part), 0);
  }
  function makeId() {
    if (typeof scope.crypto.randomUUID === "function") return scope.crypto.randomUUID();
    return Array.from(scope.crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
  }
  function localOffset(date) {
    const target = date ? new Date(date + "T12:00:00") : new Date();
    const offset = -target.getTimezoneOffset();
    return (offset < 0 ? "-" : "+") + two(Math.floor(Math.abs(offset) / 60)) + ":" + two(Math.abs(offset) % 60);
  }
  function offsetMinutes(value) {
    if (!/^[+-](?:0\d|1[0-4]):[0-5]\d$/.test(value)) return NaN;
    const [hours, minutes] = value.slice(1).split(":").map(Number);
    if (hours === 14 && minutes !== 0) return NaN;
    return (value[0] === "-" ? -1 : 1) * (hours * 60 + minutes);
  }
  function raceDay(timestamp, offset) {
    const shifted = new Date(timestamp + offsetMinutes(offset) * 60000);
    return Number.isFinite(shifted.getTime()) ? shifted.toISOString().slice(0, 10) : "";
  }
  function stamped(utc, offset) {
    const shifted = new Date(Date.parse(utc) + offsetMinutes(offset) * 60000);
    if (!Number.isFinite(shifted.getTime())) return "horário indisponível";
    const iso = shifted.toISOString();
    return datePt(iso.slice(0, 10)) + " " + iso.slice(11, 19) + " UTC" + offset;
  }
  function field(title, control) {
    return h("label", {className:"uh-str-field"}, h("span", null, title), control);
  }
  function info(message, error) {
    return message ? h("p", {className:"uh-str-message", role:error ? "alert" : "status"}, message) : null;
  }
  function challengeName(challenge) {
    return String(challenge && challenge.name || "");
  }
  function eligible(result, row) {
    if (!result || !result.id || result.date !== row.raceDate || result.category !== row.division) return false;
    const owner = result.athleteId;
    if (owner != null && String(owner) !== row.plan.athleteId) return false;
    return Array.from({length:8}, (_, i) => Number(result.splits && result.splits["run_" + (i + 1)] && result.splits["run_" + (i + 1)].tempo)).every(n => Number.isFinite(n) && n > 0);
  }
  const styles = [
    ".uh-str{margin:16px 0;padding:16px;border:1px solid currentColor;border-color:color-mix(in srgb,currentColor 24%,transparent);border-radius:12px;min-width:0;color:inherit;font:inherit;text-align:left}.uh-str *{box-sizing:border-box}.uh-str summary{font-weight:700;cursor:pointer}.uh-str h3,.uh-str h4{margin:0 0 10px;line-height:1.3;color:inherit}.uh-str h4{font-size:1em}.uh-str p{line-height:1.45;margin:7px 0}.uh-str-area{margin-top:16px}.uh-str-block{padding-top:13px;margin-top:13px;border-top:1px solid currentColor;border-top-color:color-mix(in srgb,currentColor 19%,transparent)}",
    ".uh-str-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(145px,100%),1fr));gap:9px;margin:9px 0}.uh-str-field{display:flex;flex-flow:column;gap:4px;min-width:0;color:inherit;font-size:.9em}.uh-str-field span{font-weight:600}.uh-str input,.uh-str select{display:block;padding:7px;width:100%;min-width:0;min-height:36px;max-width:100%;font:inherit}.uh-str button{font:inherit;cursor:pointer;padding:7px 12px;margin:4px 0}.uh-str button:disabled{cursor:default;opacity:.55}.uh-str-message{font-weight:600}.uh-str-tablewrap{overflow-x:auto}.uh-str table{width:100%;font-variant-numeric:tabular-nums;border-collapse:collapse;font-size:.9em}.uh-str caption{text-align:left;font-weight:600;margin:9px 0 5px}.uh-str th,.uh-str td{padding:4px 7px;text-align:right;white-space:nowrap}.uh-str th:first-child,.uh-str td:first-child{text-align:left}.uh-str tbody tr:nth-child(odd){background:color-mix(in srgb,currentColor 6%,transparent)}"
  ].join("");

  function PlanForm({props, save, busy}) {
    const {useState} = scope.React;
    const initialDate = props.challenge && props.challenge.date || "";
    const [name, setName] = useState(() => challengeName(props.challenge));
    const [date, setDate] = useState(initialDate);
    const [time, setTime] = useState("");
    const [offset, setOffset] = useState(() => localOffset(initialDate));
    const [zoneEdited, setZoneEdited] = useState(false);
    const [error, setError] = useState("");
    const estimate = props.estimate;
    const available = estimate && estimate.ok !== false && validRuns(estimate.runs) && (!estimate.target || estimate.target === props.division);
    function setRaceDate(value) {
      setDate(value);
      if (!zoneEdited) setOffset(localOffset(value));
    }
    async function submit(event) {
      event.preventDefault();
      setError("");
      try {
        const raceName = name.trim(), raceOffset = offset.trim();
        if (!raceName || !date || !time) throw new Error("Informe o nome da prova, a data e o horário da largada.");
        if (!Number.isFinite(offsetMinutes(raceOffset))) throw new Error("Use o fuso da largada no formato −03:00 ou +01:00.");
        const raceAt = date + "T" + time + (time.length === 5 ? ":00" : "") + raceOffset;
        const ms = Date.parse(raceAt);
        if (!Number.isFinite(ms) || raceDay(ms, raceOffset) !== date || ms <= Date.now()) throw new Error("A largada deve ser futura para registrar uma previsão original.");
        const same = array(props.records).some(r => r && r.plan && r.plan.athleteId === props.athleteId &&
          r.division === props.division && Date.parse(r.plan.raceAt) === ms &&
          String(r.raceName || "").trim().toLocaleLowerCase("pt-BR") === raceName.toLocaleLowerCase("pt-BR"));
        if (same) throw new Error("Já existe um plano para esta prova e largada. Abra-o em Planos da ficha.");
        const id = makeId();
        const plan = scope.HYROXStrategy.createPlan({id, raceId:id, athleteId:props.athleteId, raceAt, raceDate:date,
          estimate, source:props.source, modelVersion:String(props.modelVersion || "")});
        await save({id, plan, raceName, raceDate:date, raceOffset, division:props.division, revisions:[]}, "plan", "Plano original registrado na ficha.");
      } catch (e) { setError(e.message || String(e)); }
    }
    return h("details", {className:"uh-str-area"}, h("summary", null, "Registrar previsão antes da largada"),
      available ? h("form", {onSubmit:submit},
        h("p", null, "Previsão do modelo · oito corridas " + clock(sum(estimate.runs)) +
          (Number.isFinite(estimate.T) && estimate.T > 0 ? " · prova completa " + clock(estimate.T) : "") + "."),
        h("div", {className:"uh-str-grid"},
          field("Nome da prova", h("input", {value:name, onChange:e=>setName(e.target.value), required:true, maxLength:150})),
          field("Data da largada", h("input", {type:"date", value:date, onChange:e=>setRaceDate(e.target.value), required:true})),
          field("Hora da largada", h("input", {type:"time", value:time, onChange:e=>setTime(e.target.value), required:true})),
          field("Fuso da largada (UTC)", h("input", {value:offset, onChange:e=>{setZoneEdited(true);setOffset(e.target.value.replace("−","-"));}, placeholder:"-03:00", required:true, maxLength:6}))),
        h("p", null, "Use o horário e o fuso do local da prova. O plano guarda os oito tempos atuais do modelo, antes dos ajustes do simulador."),
        h("button", {type:"submit", disabled:busy}, "Gravar plano original"), info(error, true))
        : h("p", null, "A gravação fica disponível quando o estimador calcular os oito trechos desta categoria."));
  }

  function RevisionForm({row, revisions, candidates, save, busy, onRevisionSaved}) {
    const {useState} = scope.React;
    const [first, setFirst] = useState("");
    const [second, setSecond] = useState("");
    const [elapsed, setElapsed] = useState("");
    const [mode, setMode] = useState("");
    const [error, setError] = useState("");
    const prior = revisions.find(r => r.observedCount === 1);
    const firstFromPrior = prior && prior.observedRuns[0];
    const previousTwo = revisions.some(r=>r.observedCount === 2);
    const zone = row.raceOffset;
    const isPastDay = raceDay(Date.now(), zone) > row.raceDate;
    const knownResult = candidates.find(r => String(r.id) === String(row.resultId)) ||
      candidates.find(r => typeof r.name === "string" && r.name.trim().toLocaleLowerCase("pt-BR") === row.raceName.trim().toLocaleLowerCase("pt-BR"));
    const forceRetro = !!knownResult || isPastDay;
    const effectiveMode = forceRetro ? "retro" : mode;
    async function submit(event) {
      event.preventDefault();
      setError("");
      try {
        if (Date.now() < Date.parse(row.plan.raceAt)) throw new Error("A largada ainda não ocorreu.");
        if (!effectiveMode) throw new Error("Escolha quando está registrando a revisão.");
        const observed = [firstFromPrior || splitInput(first)];
        if (second.trim()) observed.push(splitInput(second));
        if (!observed.every(n => Number.isFinite(n) && n > 0)) throw new Error("Informe cada tempo de corrida no formato m:ss.");
        if (revisions.some(r=>r.observedCount === observed.length)) throw new Error("Esta etapa de revisão já foi registrada.");
        const options = {id:makeId(), observedRuns:observed};
        const raceStart = Date.parse(row.plan.raceAt);
        const now = Date.now();
        if (effectiveMode === "retro") {
          const sinceStart = splitInput(elapsed);
          if (!Number.isFinite(sinceStart) || sinceStart < sum(observed)) throw new Error("Informe o tempo de prova transcorrido no fim da última corrida informada, incluindo as transições e estações anteriores.");
          if (raceStart + sinceStart * 1000 >= now) throw new Error("Para reconstruir, o fim do trecho deve ter ocorrido antes de agora.");
          options.asOf = new Date(raceStart + sinceStart * 1000).toISOString();
          if (knownResult && Number.isFinite(knownResult.total) && knownResult.total > 0) options.finishedAt = new Date(raceStart + knownResult.total * 1000).toISOString();
        } else if (now - raceStart < sum(observed) * 1000) {
          throw new Error("As parciais informadas excedem o tempo transcorrido desde a largada.");
        }
        const rev = scope.HYROXStrategy.revise(row.plan, options);
        await save({...row, revisions:[...revisions, rev]}, "revision", "Revisão registrada na ficha.");
        onRevisionSaved(rev.id);
      } catch(e) { setError(e.message || String(e)); }
    }
    if (previousTwo) return null;
    return h("details", {className:"uh-str-block"}, h("summary", null, "Revisar após RUN 1 ou RUN 2"),
      h("form", {onSubmit:submit},
        h("p", null, "Informe o tempo de cada corrida. A revisão usa essas parciais para estimar as restantes."),
        h("div", {className:"uh-str-grid"},
          field("RUN 1 (m:ss)", h("input", {value:firstFromPrior ? clock(firstFromPrior) : first, readOnly:!!firstFromPrior, required:true, placeholder:"4:30", onChange:e=>setFirst(e.target.value)})),
          field(prior ? "RUN 2 (m:ss)" : "RUN 2 (m:ss, se concluída)", h("input", {value:second, required:!!prior, placeholder:"4:38", onChange:e=>setSecond(e.target.value)}))),
        forceRetro ? h("p", null, "Esta revisão será identificada como reconstrução retrospectiva.") :
          field("Momento da revisão", h("select", {value:mode, required:true, onChange:e=>setMode(e.target.value)},
            h("option", {value:""}, "Selecione"), h("option", {value:"live"}, "Durante a prova, ao concluir o trecho"),
            h("option", {value:"retro"}, "Depois do trecho ou da prova (reconstrução)"))),
        effectiveMode === "retro" && field("Tempo de prova até esse ponto (m:ss ou h:mm:ss)", h("input", {value:elapsed, placeholder:"13:25", onChange:e=>setElapsed(e.target.value), required:true})),
        h("button", {type:"submit", disabled:busy}, "Gravar revisão"), info(error,true)));
  }

  function revisionTitle(revision, offset) {
    const action = revision.mode === "retrospective" ? "reconstrução" : "durante a prova";
    return "Após RUN " + revision.observedCount + " · " + action + " · " + stamped(revision.recordedAt, offset);
  }

  function RunTable({plan, revision, comparison}) {
    const columns = ["Trecho", "Original"];
    if (revision) columns.push("Revisão");
    if (comparison) columns.push("Real", "Desvio");
    return h("div", {className:"uh-str-tablewrap"}, h("table", null,
      h("caption", null, "Tempos por trecho (min:s)"),
      h("thead", null, h("tr", null, columns.map(s=>h("th", {scope:"col", key:s}, s)))),
      h("tbody", null, plan.runs.map((value, index)=>{
        const compared = comparison && comparison.rows[index];
        const observed = revision && index < revision.observedCount;
        return h("tr", {key:index},
          h("th", {scope:"row"}, "RUN " + (index + 1)), h("td", null, clock(value)),
          revision && h("td", null, clock(revision.runs[index]), observed ? " (observ.)" : ""),
          compared && h("td", null, clock(compared.actual)),
          compared && h("td", null, compared.scored ? signed(compared.delta) : "—"));
      }))));
  }

  function Comparison({row, candidates, revision, save, busy}) {
    const {useState} = scope.React;
    const [pending, setPending] = useState(row.resultId ? String(row.resultId) : "");
    const [writeError, setWriteError] = useState("");
    const linked = candidates.find(r=>String(r.id) === String(row.resultId));
    let compared, error;
    if (linked) {
      try {
        compared = scope.HYROXStrategy.compare(row.plan, linked, {
          raceId:row.plan.raceId, athleteId:row.plan.athleteId, revision
        });
      } catch(e) { error = e.message || String(e); }
    }
    async function link() {
      setWriteError("");
      try {
        const selected = candidates.find(r=>String(r.id) === pending);
        if (!selected) throw new Error("Escolha um resultado compatível desta ficha.");
        scope.HYROXStrategy.compare(row.plan, selected, {raceId:row.plan.raceId, athleteId:row.plan.athleteId});
        await save({...row, resultId:selected.id}, "link", "Resultado associado ao plano.");
      } catch(e) { setWriteError(e.message || String(e)); }
    }
    const forecast = revision || row.plan;
    const m = compared && compared.metrics;
    const direction = m && (Math.round(m.delta) > 0 ? "antes" : Math.round(m.delta) < 0 ? "depois" : "");
    return h("div", null,
      h(RunTable, {plan:row.plan, revision, comparison:compared}),
      h("p", null, "Oito corridas " + clock(forecast.R) + (Number.isFinite(forecast.T) ? " · prova completa " + clock(forecast.T) : "") + "."),
      h("div", {className:"uh-str-block"},
        h("h4", null, "Conferir com um resultado"),
        candidates.length ? h("div", null,
          field("Resultado da mesma data e categoria", h("select", {value:pending, onChange:e=>setPending(e.target.value)},
            h("option", {value:""}, "Escolher prova no histórico"),
            candidates.map(r=>h("option",{key:r.id,value:String(r.id)},
              [r.name || "Prova", datePt(r.date), r.category, Number.isFinite(r.total) && clock(r.total)].filter(Boolean).join(" · "))))),
          h("button", {type:"button", onClick:link, disabled:busy || !pending || (linked && pending === String(linked.id))}, "Vincular resultado"))
          : h("p", null, "A ficha precisa de um resultado da mesma categoria e data com as oito parciais para fazer a conferência."),
        row.resultId && !linked && h("p", {role:"status"}, "O resultado antes vinculado já não está disponível com essas parciais."),
        info(error,true), info(writeError,true),
        m && h("div", {"aria-live":"polite"},
          h("p", null, (revision ? "RUN " + (revision.observedCount + 1) + " a RUN 8" : "RUN 1 a RUN 8") +
            " · erro absoluto médio " + numberPt(m.mae) + " s por trecho."),
          h("p", null, "Desvio acumulado " + signed(m.delta) + (direction ? " · atleta terminou esses trechos " + clock(Math.abs(m.delta)) + " " + direction + " do plano." : " · no tempo planejado.")),
          h("p", null, "Desvio = previsto menos real. Positivo indica que o atleta foi mais rápido."),
          Number.isFinite(compared.finishDelta) && h("p", null, "Prova completa · previsto " + clock(forecast.T) +
            " · real " + clock(linked.total) + " · desvio " + signed(compared.finishDelta) + ".")
        )
      ));
  }

  function SavedPlan({row, results, save, busy}) {
    const {useState} = scope.React;
    const [revisionId, setRevisionId] = useState("");
    const revisions = array(row.revisions).filter(r=>r && r.planKey === row.plan.planKey && validRuns(r.runs))
      .slice().sort((a,b)=>String(a.recordedAt).localeCompare(String(b.recordedAt)) || String(a.id).localeCompare(String(b.id)));
    const revision = revisions.find(r=>String(r.id) === revisionId);
    const candidates = results.filter(r=>eligible(r,row));
    return h("div", null,
      h("p", null, row.division + " · largada em " + stamped(row.plan.raceAt, row.raceOffset) + "."),
      h("p", null, "Original registrado em " + stamped(row.plan.recordedAt, row.raceOffset) + " · modelo " + row.plan.modelVersion + "."),
      revisions.length > 0 && field("Previsão para consultar", h("select", {value:revisionId, onChange:e=>setRevisionId(e.target.value)},
        h("option", {value:""}, "Plano original"),
        revisions.map((r,i)=>h("option", {key:r.id,value:String(r.id)}, revisionTitle(r,row.raceOffset) + (revisions.some((other,j)=>j!==i && r.observedCount===other.observedCount && r.recordedAt===other.recordedAt) ? " · registro " + (i+1) : ""))))),
      revision && h("p", null, "Parciais conhecidas até " + stamped(revision.asOf, row.raceOffset) + ". As corridas já observadas ficam fora do cálculo de erro."),
      h(Comparison, {row, candidates, revision, save, busy}),
      h(RevisionForm, {row, revisions, candidates, save, busy, onRevisionSaved:setRevisionId}));
  }

  function Panel({props}) {
    const {useState,useRef} = scope.React;
    const [selectedId, setSelectedId] = useState("");
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const writing = useRef(false);
    const records = array(props.records).filter(r=>r && r.id && r.plan && r.plan.athleteId === props.athleteId &&
      r.division === props.division && r.id === r.plan.raceId && validRuns(r.plan.runs))
      .slice().sort((a,b)=>String(b.plan.recordedAt).localeCompare(String(a.plan.recordedAt)));
    const selected = records.find(r=>r.id===selectedId) || records[0];
    async function save(row, kind, success) {
      if (writing.current) throw new Error("Aguarde a gravação em andamento.");
      if (!props.athleteId || row.plan.athleteId !== props.athleteId || row.division !== props.division) throw new Error("A ficha mudou. Abra novamente o plano correto.");
      writing.current = true;
      setBusy(true);
      setMessage("");
      try {
        const stored = await props.onSave(row, kind);
        if (stored === false) throw new Error("A ficha não confirmou a gravação. Tente novamente.");
        setSelectedId(row.id);
        setMessage(props.demo ? "Registro disponível nesta sessão de demonstração." :
          success + (props.coach ? " Use Salvar alterações para confirmar no painel do treinador." : ""));
      } finally {
        writing.current = false;
        setBusy(false);
      }
    }
    return h("section", {className:"uh-str", "aria-label":"Estratégia de corrida"},
      h("style", null, styles), h("h3", null, "Estratégia de corrida"),
      h(PlanForm, {props, save, busy}), info(message,false),
      h("div", {className:"uh-str-block"},
        h("h4", null, "Planos da ficha"),
        records.length ? h("div", null,
          field("Prova planejada", h("select", {value:selected.id, onChange:e=>{setSelectedId(e.target.value);setMessage("");}},
            records.map(r=>h("option", {key:r.id,value:r.id}, r.raceName + " · " + datePt(r.raceDate))))),
          h(SavedPlan, {key:selected.id, row:selected, results:array(props.results), save, busy}))
          : h("p", null, "Nenhum plano gravado nesta categoria.")));
  }

  function HyroxStrategyPanel(props) {
    if (!props || !props.athleteId || !props.division || typeof props.onSave !== "function" || !scope.HYROXStrategy) return null;
    const normalized = {...props, athleteId:String(props.athleteId)};
    return h(Panel, {key:JSON.stringify([normalized.athleteId,normalized.division]), props:normalized});
  }
  scope.HyroxStrategyPanel = HyroxStrategyPanel;
})(typeof globalThis !== "undefined" ? globalThis : window);


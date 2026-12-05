(function (root, build) {
  "use strict";
  const api = build();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.HYROXStrategy = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const factors = Object.freeze([0.97, 0.99, 1, 1.01, 1.02, 1.03, 1.04, 1.06]);
  const version = 1;
  const sum = values => values.reduce((total, value) => total + value, 0);
  const iso = milliseconds => new Date(milliseconds).toISOString();

  function freeze(value) {
    if (value && typeof value === "object") {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
    return value;
  }

  function object(value, field) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new TypeError("Informe " + field + ".");
    }
    return value;
  }

  function label(value, field) {
    if (typeof value !== "string" || !value.trim()) throw new TypeError("Informe " + field + ".");
    return value.trim();
  }

  function seconds(value, field) {
    if (!Number.isFinite(value) || value <= 0) throw new RangeError(field + " deve conter segundos positivos.");
    return value;
  }

  function durations(values, count, field) {
    if (!Array.isArray(values) || values.length !== count) {
      throw new RangeError(field + " deve conter " + count + " parciais.");
    }
    // Array.from também visita lacunas em arrays esparsos.
    const result = Array.from(values, (value, i) => seconds(value, field + " R" + (i + 1)));
    seconds(sum(result), field);
    return result;
  }

  function validDay(text) {
    if (typeof text !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
    const day = Date.parse(text + "T00:00:00Z");
    return Number.isFinite(day) && iso(day).slice(0, 10) === text;
  }

  function time(value, field) {
    let ms;
    if (typeof value === "number") ms = value;
    else if (value instanceof Date) ms = value.getTime();
    else if (typeof value === "string" && validDay(value.slice(0, 10)) &&
      /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i.test(value)) {
      ms = Date.parse(value);
    }
    if (!Number.isSafeInteger(ms) || !Number.isFinite(new Date(ms).getTime())) {
      throw new RangeError(field + " exige data e hora válidas com fuso horário.");
    }
    return ms;
  }

  function raceTotal(value, running) {
    if (value == null) return null;
    seconds(value, "Tempo final");
    if (value < running) throw new RangeError("Tempo final inferior à soma das corridas.");
    return value;
  }

  function dateAtVenue(ms, raceAt) {
    const zone = typeof raceAt === "string" && /([+-])(\d{2}):(\d{2})$/.exec(raceAt);
    const minutes = zone ? (Number(zone[2]) * 60 + Number(zone[3])) * (zone[1] === "-" ? -1 : 1) : 0;
    return iso(ms + minutes * 60000).slice(0, 10);
  }

  // Resultados históricos do app têm só o dia. Para um mesmo dia sem hora verificável,
  // o registro não pode comprovar que estava disponível no momento do corte.
  function validateReferences(estimate, cutoff, raceAt) {
    const cutoffDay = dateAtVenue(cutoff, raceAt);
    for (const list of [estimate.runRefs, estimate.stRefs, estimate.zRefs]) {
      for (const entry of list || []) {
        const day = entry && entry.h && entry.h.date;
        if (!validDay(day) || day >= cutoffDay) throw new RangeError("Uma referência de prova não antecede o corte informado.");
      }
    }
    for (const group of [estimate.nowEF, estimate.refEF]) {
      for (const entry of group && group.items || []) {
        const activity = entry && (entry.a || entry);
        if (time(activity && activity.start, "Data do treino") > cutoff) throw new RangeError("Um treino de referência é posterior ao corte.");
      }
    }
  }

  function keyOf(plan) {
    return JSON.stringify([plan.id, plan.athleteId, plan.raceId, plan.raceDate, plan.raceAt, plan.asOf,
      plan.recordedAt, plan.source, plan.modelVersion, plan.category, plan.runs, plan.T, plan.stations, plan.Z]);
  }

  function createPlan(input, now = Date.now()) {
    object(input, "os dados do plano");
    const estimate = object(input.estimate, "a estimativa");
    if (estimate.ok === false) throw new RangeError("A estimativa ainda não está disponível.");
    const captured = time(now, "Horário de registro");
    const start = time(input.raceAt, "Largada");
    const cutoff = input.asOf == null ? captured : time(input.asOf, "Corte dos dados");
    if (cutoff > captured || cutoff >= start) {
      throw new RangeError("O corte precisa anteceder a largada e não pode ser futuro.");
    }
    validateReferences(estimate, cutoff, input.raceAt);
    const runs = durations(estimate.runs, 8, "Previsão");
    const R = sum(runs);
    const athleteId = label(input.athleteId, "o atleta");
    const raceId = label(input.raceId, "a prova");
    const raceDay = input.raceDate == null ? dateAtVenue(start, input.raceAt) : input.raceDate;
    if (!validDay(raceDay) || Math.abs(Date.parse(raceDay + "T12:00:00Z") - start) > 26 * 3600000) {
      throw new RangeError("Data local da prova incompatível com a largada.");
    }
    const plan = {
      version, kind: "pre-race", id: input.id == null ? JSON.stringify([athleteId, raceId, captured]) : label(input.id, "o id da captura"),
      athleteId, raceId, raceDate: raceDay, raceAt: iso(start), recordedAt: iso(captured), asOf: iso(cutoff),
      mode: captured < start ? "prospective" : "retrospective",
      source: label(input.source, "a origem da estimativa"), modelVersion: label(input.modelVersion, "a versão do estimador"),
      category: typeof estimate.target === "string" ? estimate.target : null,
      runs, R, T: raceTotal(estimate.T, R),
      stations: Array.from(estimate.stations || [], station => ({
        k: label(station.k, "a estação"), v: seconds(station.v, "Tempo de estação")
      })),
      Z: estimate.Z == null ? null : estimate.Z === 0 ? 0 : seconds(estimate.Z, "Roxzone")
    };
    plan.planKey = keyOf(plan);
    return freeze(plan);
  }

  function checkPlan(plan, now) {
    object(plan, "o plano pré-prova");
    if (plan.version !== version || plan.kind !== "pre-race" || plan.planKey !== keyOf(plan)) {
      throw new RangeError("Plano incompatível ou modificado.");
    }
    const captured = time(plan.recordedAt, "Registro do plano");
    const start = time(plan.raceAt, "Largada");
    const cutoff = time(plan.asOf, "Corte do plano");
    if (captured > now || cutoff > captured || cutoff >= start ||
      plan.mode !== (captured < start ? "prospective" : "retrospective")) {
      throw new RangeError("Os horários do plano são inconsistentes.");
    }
    const R = sum(durations(plan.runs, 8, "Plano"));
    if (R !== plan.R) throw new RangeError("Soma de corridas incompatível com o plano.");
    raceTotal(plan.T, R);
    return start;
  }

  function project(observed) {
    const scale = sum(observed) / sum(factors.slice(0, observed.length));
    return observed.concat(factors.slice(observed.length).map(factor => scale * factor));
  }

  function revise(plan, input, now = Date.now()) {
    object(input, "os dados da revisão");
    const captured = time(now, "Horário de registro");
    const start = checkPlan(plan, captured);
    const cutoff = input.asOf == null ? captured : time(input.asOf, "Corte da revisão");
    const count = input.observedRuns && input.observedRuns.length;
    if (count !== 1 && count !== 2) throw new RangeError("Informe apenas R1 ou R1 e R2 observadas.");
    const observedRuns = durations(input.observedRuns, count, "Observação");
    if (cutoff > captured || cutoff < start + sum(observedRuns) * 1000) {
      throw new RangeError("A revisão requer corridas já concluídas no horário de corte.");
    }
    const finish = input.finishedAt == null ? null : time(input.finishedAt, "Chegada");
    if (finish !== null && (finish > captured || cutoff >= finish)) {
      throw new RangeError("O corte da revisão deve anteceder a chegada já registrada.");
    }
    const runs = durations(project(observedRuns), 8, "Revisão");
    const R = sum(runs);
    return freeze({
      version, kind: "revision", id: input.id == null ? JSON.stringify([plan.id, count, captured, observedRuns]) : label(input.id, "o id da captura"),
      planKey: plan.planKey, athleteId: plan.athleteId, raceId: plan.raceId,
      raceAt: plan.raceAt, recordedAt: iso(captured), asOf: iso(cutoff),
      mode: plan.mode === "prospective" && cutoff === captured ? "prospective" : "retrospective",
      method: "HX_FADE-v1", observedCount: count, observedRuns, runs, R,
      T: plan.T == null ? null : plan.T - plan.R + R
    });
  }

  function checkRevision(plan, revision, captured, start, finish) {
    if (!revision || revision.version !== version || revision.kind !== "revision" ||
      revision.planKey !== plan.planKey || revision.athleteId !== plan.athleteId || revision.raceId !== plan.raceId ||
      revision.raceAt !== plan.raceAt || revision.method !== "HX_FADE-v1") {
      throw new RangeError("A revisão não corresponde a este plano.");
    }
    const recorded = time(revision.recordedAt, "Registro da revisão");
    const cutoff = time(revision.asOf, "Corte da revisão");
    if (recorded > captured || recorded < time(plan.recordedAt, "Registro do plano") ||
      (finish !== null && cutoff >= finish) || cutoff > recorded) throw new RangeError("Horário da revisão incompatível com a prova.");
    const count = revision.observedCount;
    if (count !== 1 && count !== 2) throw new RangeError("Corte de corrida inválido.");
    const observed = durations(revision.observedRuns, count, "Observação");
    if (cutoff < start + sum(observed) * 1000) throw new RangeError("Corte anterior às corridas observadas.");
    const expected = project(observed);
    const stored = durations(revision.runs, 8, "Revisão");
    const R = sum(expected);
    const mode = plan.mode === "prospective" && cutoff === recorded ? "prospective" : "retrospective";
    if (stored.some((value, i) => value !== expected[i]) || revision.R !== R ||
      revision.T !== (plan.T == null ? null : plan.T - plan.R + R) || revision.mode !== mode) {
      throw new RangeError("A revisão registrada foi modificada.");
    }
  }

  function compare(plan, actual, options, now = Date.now()) {
    object(actual, "o resultado");
    object(options, "o atleta e a prova do resultado");
    const captured = time(now, "Horário de comparação");
    const start = checkPlan(plan, captured);
    if (options.athleteId !== plan.athleteId || options.raceId !== plan.raceId ||
      (actual.athleteId != null && actual.athleteId !== plan.athleteId) ||
      (actual.raceId != null && actual.raceId !== plan.raceId) ||
      (actual.date != null && actual.date !== plan.raceDate) ||
      (actual.category && plan.category && actual.category !== plan.category)) {
      throw new RangeError("O resultado pertence a outro atleta, prova, data ou categoria.");
    }
    const official = actual.runs == null ? factors.map((_, i) => {
      const split = actual.splits && actual.splits["run_" + (i + 1)];
      return split && split.tempo;
    }) : actual.runs;
    const actualRuns = durations(official, 8, "Resultado");
    // O histórico existente grava 0 quando o atleta ainda não informou o tempo final.
    const storedTotal = actual.runs == null && actual.total === 0 ? null : actual.total;
    const total = raceTotal(storedTotal, sum(actualRuns));
    const finish = total == null ? null : start + total * 1000;
    if (captured < (finish == null ? start + sum(actualRuns) * 1000 : finish)) {
      throw new RangeError("As oito corridas precisam estar concluídas para a comparação.");
    }
    const revision = options.revision;
    if (revision != null) checkRevision(plan, revision, captured, start, finish);
    const forecast = revision || plan;
    const observedCount = revision ? revision.observedCount : 0;
    const rows = actualRuns.map((actualTime, i) => {
      const predicted = forecast.runs[i];
      const delta = predicted - actualTime;
      return {run: i + 1, forecast: predicted, actual: actualTime, predictedMinusActualSeconds: delta,
        delta, absoluteError: Math.abs(delta), scored: i >= observedCount};
    });
    const scored = rows.slice(observedCount);
    const actualSeconds = sum(scored.map(row => row.actual));
    const forecastSeconds = sum(scored.map(row => row.forecast));
    const finishDelta = total == null || forecast.T == null ? null : forecast.T - total;
    return freeze({
      version, athleteId: plan.athleteId, raceId: plan.raceId, planKey: plan.planKey,
      revisionId: revision ? revision.id : null, mode: forecast.mode, recordedAt: iso(captured),
      rows, metrics: {count: scored.length, forecastSeconds, actualSeconds, predictedMinusActualSeconds: forecastSeconds - actualSeconds,
        delta: forecastSeconds - actualSeconds,
        mae: sum(scored.map(row => row.absoluteError)) / scored.length},
      finishDelta, finishPredictedMinusActualSeconds: finishDelta
    });
  }

  return Object.freeze({createPlan, revise, compare});
});

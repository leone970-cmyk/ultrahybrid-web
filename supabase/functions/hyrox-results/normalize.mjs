// Adapter for maximedupre/hyrox-race-results, pinned contract: build 2.0.1.
// Only published source values are imported. Missing times are never calculated.
export const HYROX_STATIONS = Object.freeze([
  'ski', 'sled_push', 'sled_pull', 'burpee', 'row', 'farmers', 'lunge', 'wallball',
]);
export const HYROX_LEGS = Object.freeze(Array.from({ length: 8 }, (_, i) => [
  `run_${i + 1}`, HYROX_STATIONS[i],
]).flat());

const STATUS_LABELS = Object.freeze({
  finished: 'Concluído',
  didNotFinish: 'Não concluiu (DNF)',
  disqualified: 'Desclassificado',
  noResult: 'Sem resultado publicado',
  unknown: 'Situação do resultado não informada',
});

const text = (value, limit = 300) => typeof value === 'string'
  ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit)
  : '';
const ownObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const positiveInt = value => Number.isSafeInteger(value) && value > 0 ? value : '';
const code = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(value)
  ? value : '';

function sourceSeason(value) {
  const raw = text(value, 30);
  if (/^[1-9]\d?$/.test(raw)) return raw;
  const match = /^(\d{2})\/(\d{2})$/.exec(raw);
  if (!match) return '';
  const start = Number(match[1]);
  if (start < 18 || Number(match[2]) !== (start + 1) % 100) return '';
  return String(start - 17);
}

const seasonLabel = season => `${String(Number(season) + 17).padStart(2, '0')}/${String((Number(season) + 18) % 100).padStart(2, '0')}`;
const sourceKey = (season, raceCode, resultId) => season && raceCode && resultId
  ? `hyrox:${season}:${raceCode}:${resultId}` : '';

/** Validate a public individual result URL; never accept an arbitrary fetch target. */
export function parseOfficialResultUrl(value) {
  if (typeof value !== 'string' || value.length > 4096 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error('Informe um link válido do resultado individual da HYROX.');
  }
  const raw = value.trim();
  // Checking the raw authority also rejects an explicit default :443 port,
  // which URL.port otherwise normalizes away.
  const authority = /^https:\/\/([^/?#]+)/i.exec(raw);
  if (!authority || authority[1].toLowerCase() !== 'results.hyrox.com') {
    throw new Error('Use um link HTTPS de results.hyrox.com, sem credenciais ou porta.');
  }
  let url;
  try { url = new URL(raw); } catch {
    throw new Error('Informe um link válido do resultado individual da HYROX.');
  }
  if (url.protocol !== 'https:' || url.hostname !== 'results.hyrox.com' || url.username || url.password || url.port) {
    throw new Error('Use um link HTTPS de results.hyrox.com, sem credenciais ou porta.');
  }
  const path = /^\/season-([1-9]\d?)(?:\/(?:index\.php)?)?$/.exec(url.pathname);
  if (!path) throw new Error('O link precisa apontar para uma temporada da HYROX.');
  for (const key of ['content', 'idp', 'event', 'search_event']) {
    if (url.searchParams.getAll(key).length > 1) {
      throw new Error('O link contém identificadores repetidos. Copie novamente o resultado oficial.');
    }
  }
  if (url.searchParams.get('content') !== 'detail') {
    throw new Error('Abra o resultado individual do atleta e copie o link dessa página.');
  }
  const resultId = code(url.searchParams.get('idp'));
  const event = url.searchParams.get('event') || '';
  const searchEvent = url.searchParams.get('search_event') || '';
  if (event && searchEvent && event !== searchEvent) {
    throw new Error('O link aponta para corridas diferentes. Copie novamente o resultado individual.');
  }
  const raceCode = code(event || searchEvent);
  if (!resultId || !raceCode) {
    throw new Error('O link precisa identificar a corrida e o resultado individual.');
  }
  const season = path[1];
  url.pathname = `/season-${season}/`;
  url.hash = '';
  // Keep the original source filters/navigation. Only add event when the link
  // identified the race exclusively through search_event.
  if (!event) url.searchParams.set('event', raceCode);
  return { url: url.href, season, seasonLabel: seasonLabel(season), raceCode, resultId,
    sourceId: sourceKey(season, raceCode, resultId) };
}

function identity(row) {
  const notes = [];
  let parsed = null;
  if (row.sourceResultUrl != null && row.sourceResultUrl !== '') {
    try { parsed = parseOfficialResultUrl(row.sourceResultUrl); } catch {
      notes.push('O link de origem recebido não é um resultado individual válido da HYROX.');
    }
  }
  const season = sourceSeason(row.season);
  const raceCode = code(row.raceCode);
  const resultId = code(row.resultId);
  if ((row.raceCode && !raceCode) || (row.resultId && !resultId)) {
    throw new Error('O resultado contém identificadores oficiais inválidos.');
  }
  if (parsed && ((season && season !== parsed.season)
    || (raceCode && raceCode !== parsed.raceCode) || (resultId && resultId !== parsed.resultId))) {
    throw new Error('Os identificadores do resultado não correspondem ao link oficial.');
  }
  return {
    sourceUrl: parsed?.url || '',
    sourceId: sourceKey(season || parsed?.season, raceCode || parsed?.raceCode, resultId || parsed?.resultId),
    notes,
  };
}

function clock(value, { zero = false, maxSeconds = 86400 } = {}) {
  if (typeof value !== 'string') return '';
  const match = /^(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d)(?:[.,](\d{1,3}))?$/.exec(value.trim());
  if (!match || (match[1] !== undefined && Number(match[2]) > 59)) return '';
  const seconds = Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  if ((!zero && seconds === 0) || seconds > maxSeconds) return '';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  const remainder = seconds % 60;
  const fraction = match[4] ? `.${match[4]}` : '';
  return `${hours ? `${hours}:` : ''}${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}${fraction}`;
}

function raceDate(value) {
  if (typeof value !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(value)) return '';
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : '';
}

function category(division) {
  const raw = text(division).toUpperCase();
  if (!raw || /YOUNGSTARS|ADAPTIVE/.test(raw)) return '';
  if (/\bRELAY\b|\bREVEZAMENTO\b/.test(raw)) return 'Revezamento';
  const pro = /\bPRO\b/.test(raw);
  if (/\bDOUBLES\b|\bDUPLAS?\b/.test(raw)) return pro ? 'Duplas Pro' : 'Duplas Open';
  if (/\bHYROX\b|\bINDIVIDUAL\b|\bOPEN\b/.test(raw)) return pro ? 'Individual Pro' : 'Individual Open';
  return '';
}

function splitValues(row) {
  const legs = Object.fromEntries([...HYROX_LEGS, 'roxzone'].map(key => [key, '']));
  const notes = [];
  const assign = (items, numberKey, mapKey, label) => {
    if (!Array.isArray(items)) return;
    const seen = new Set();
    for (const item of items) {
      if (!ownObject(item)) continue;
      const number = item[numberKey];
      if (!Number.isInteger(number) || number < 1 || number > 8) continue;
      const key = mapKey(number);
      if (seen.has(number)) {
        legs[key] = '';
        notes.push(`${label} ${number} aparece repetida na fonte; confira o tempo antes de salvar.`);
        continue;
      }
      seen.add(number);
      legs[key] = clock(item.splitTime, { maxSeconds: 3600 });
    }
  };
  assign(row.runningLegSplits, 'legNumber', number => `run_${number}`, 'Corrida');
  assign(row.stationSplits, 'stationNumber', number => HYROX_STATIONS[number - 1], 'Estação');
  legs.roxzone = clock(row.transitionTime, { zero: true, maxSeconds: 86400 });
  return { legs, notes };
}

/** Convert one finished Apify row into the same editable draft used by the app. */
export function normalizeApifyResult(row) {
  if (!ownObject(row)) throw new Error('O resultado recebido é inválido.');
  const resultStatus = Object.hasOwn(STATUS_LABELS, row.resultStatus) ? row.resultStatus : 'unknown';
  if (resultStatus !== 'finished') {
    throw new Error(`${STATUS_LABELS[resultStatus]}. Esta entrada não pode ser salva como resultado final concluído.`);
  }
  const source = identity(row);
  const split = splitValues(row);
  const notes = [...source.notes, ...split.notes];
  const total = clock(row.finishTime);
  const date = raceDate(row.raceDate);
  const division = text(row.division);
  const mappedCategory = category(division);
  const legCount = HYROX_LEGS.filter(key => split.legs[key] !== '').length;
  if (legCount < 16) notes.push(`A fonte informou ${legCount} das 16 etapas. Preencha os tempos ausentes antes de salvar.`);
  if (!total) notes.push('A fonte não informou um tempo final válido. O total não foi calculado pela soma das etapas.');
  if (!date) notes.push('A fonte não informou a data da prova. Confira e preencha a data.');
  if (!mappedCategory) notes.push('A divisão publicada não corresponde às categorias atuais do aplicativo. Confira a categoria.');
  if (!split.legs.roxzone) notes.push('A fonte não informou a Roxzone; o campo permanece vazio.');
  if (/Duplas|Revezamento/.test(mappedCategory)) notes.push('Confira o(a) parceiro(a) ou a equipe. Os nomes publicados aparecem na identificação do resultado.');
  if (!source.sourceId) notes.push('A fonte não informou todos os identificadores necessários para reconhecer este resultado em outra importação.');
  return {
    legs: split.legs, total, event: text(row.eventName), date, category: mappedCategory,
    ageGroup: text(row.ageGroup, 40), rank: positiveInt(row.overallRank),
    agRank: positiveInt(row.ageGroupRank), field: '', partner: '',
    found: legCount + (split.legs.roxzone !== '' ? 1 : 0) + (total ? 1 : 0),
    athlete: text(row.entryName, 1000), division,
    sourceUrl: source.sourceUrl, sourceId: source.sourceId, provider: 'apify',
    penalties: text(row.penalties, 1000), bonuses: text(row.bonuses, 1000), notes,
    resultStatus, canSaveFinal: legCount === 16 && !!total && !!date && !!mappedCategory && !!text(row.eventName),
  };
}

/** Small listing row. Non-finishers remain visible but cannot be chosen as finals. */
export function apifySummary(row, index) {
  if (!ownObject(row)) return null;
  const resultStatus = Object.hasOwn(STATUS_LABELS, row.resultStatus) ? row.resultStatus : 'unknown';
  let source = { sourceUrl: '', sourceId: '', notes: [] };
  let error = '';
  try { source = identity(row); } catch (caught) { error = caught.message; }
  const total = clock(row.finishTime);
  const split = splitValues(row);
  return {
    ...(Number.isSafeInteger(index) && index >= 0 ? { index } : {}),
    athlete: text(row.entryName, 1000), event: text(row.eventName), division: text(row.division),
    date: raceDate(row.raceDate), category: category(row.division), ageGroup: text(row.ageGroup, 40),
    total, rank: positiveInt(row.overallRank), agRank: positiveInt(row.ageGroupRank),
    sourceUrl: source.sourceUrl, sourceId: source.sourceId, provider: 'apify', resultStatus,
    statusLabel: STATUS_LABELS[resultStatus], eligible: resultStatus === 'finished' && !error,
    hasSplits: HYROX_LEGS.some(key => split.legs[key] !== ''),
    notes: [...source.notes, ...split.notes, ...(error ? [error] : [])],
  };
}

/** Match all query tokens regardless of source name order, accents, or team names. */
export function matchesName(name, query) {
  const tokens = value => text(value, 1000).normalize('NFKD').replace(/\p{M}/gu, '')
    .toLocaleLowerCase('pt-BR').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const source = tokens(name);
  return tokens(query).every(part => source.some(token => token.startsWith(part)));
}

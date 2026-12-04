import { normalizeApifyResult, parseOfficialResultUrl } from './normalize.mjs';

const ORIGIN = 'https://www.hyresult.com';
const MAX_BYTES = 2_000_000;
const TIMEOUT_MS = 12_000;
const PUBLIC_FORMAT = 'hyresult-public-rsc-v1';
const PUBLIC_AGENT = 'UltraHybrid/1.0 (+https://ultrahybrid.com.br)';
const ownObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const clean = (value, limit = 1000) => typeof value === 'string'
  ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit) : '';

export class HyresultError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}

function unsupported() {
  return new HyresultError('Não foi possível conferir os dados desse resultado no HYRESULT. Importe o texto da página oficial ou tente novamente mais tarde.');
}

function seconds(value, { zero = false, maximum = 86400 } = {}) {
  if (!Number.isSafeInteger(value) || value < (zero ? 0 : 1) || value > maximum) return null;
  return value;
}

function clock(value) {
  if (value === null || value === undefined) return '';
  const hours = Math.floor(value / 3600), minutes = Math.floor(value % 3600 / 60);
  return `${hours ? `${hours}:` : ''}${String(minutes).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

/** Read only the JSON argument of the observed Next public stream wrapper.
 * Neither HTML nor JavaScript is evaluated. RSC references are not executed or
 * resolved: all imported values must occur literally in recognized JSON props.
 */
function publicProps(html) {
  if (typeof html !== 'string' || new TextEncoder().encode(html).length > MAX_BYTES) throw unsupported();
  const fragments = [];
  for (const script of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    const wrapper = /^\s*self\.__next_f\.push\(([\s\S]*)\);?\s*$/.exec(script[1]);
    if (!wrapper) continue;
    try {
      const value = JSON.parse(wrapper[1]);
      if (Array.isArray(value) && value.length === 2 && value[0] === 1 && typeof value[1] === 'string') fragments.push(value[1]);
    } catch { /* Non-JSON scripts are never interpreted. */ }
  }
  if (!fragments.length) throw unsupported();
  const props = [];
  let visited = 0, records = 0;
  for (const line of fragments.join('').split('\n')) {
    const record = /^[0-9a-f]+:([\[{].*)$/i.exec(line);
    if (!record) continue;
    let value;
    try { value = JSON.parse(record[1]); } catch { continue; }
    if (++records > 4096) throw unsupported();
    const stack = [{ value, depth: 0 }];
    while (stack.length) {
      const node = stack.pop();
      if (++visited > 100000 || node.depth > 64) throw unsupported();
      const item = node.value;
      if (Array.isArray(item)) {
        if (item.length === 4 && item[0] === '$' && typeof item[1] === 'string' && ownObject(item[3])) props.push(item[3]);
        for (const child of item) if (child && typeof child === 'object') stack.push({ value: child, depth: node.depth + 1 });
      } else if (ownObject(item)) {
        for (const child of Object.values(item)) if (child && typeof child === 'object') stack.push({ value: child, depth: node.depth + 1 });
      }
    }
  }
  return props;
}

function unique(items) {
  const distinct = new Map(items.map(item => [JSON.stringify(item), item]));
  if (distinct.size !== 1) throw unsupported();
  return distinct.values().next().value;
}

function officialIdentity(href) {
  // This public link is read as evidence only. It is never fetched and never
  // substituted for the user's individual official result URL.
  if (typeof href !== 'string' || href.length > 4096 || !/^https:\/\/results\.hyrox\.com\//.test(href)) throw unsupported();
  let url;
  try { url = new URL(href); } catch { throw unsupported(); }
  if (url.origin !== 'https://results.hyrox.com' || url.username || url.password || url.port) throw unsupported();
  const season = /^\/season-([1-9]\d?)\/?$/.exec(url.pathname)?.[1];
  for (const field of ['id', 'idp', 'event', 'meeting', 'search_event']) if (url.searchParams.getAll(field).length > 1) throw unsupported();
  if (url.searchParams.get('content') === 'detail') {
    try { return parseOfficialResultUrl(href); } catch { throw unsupported(); }
  }
  const resultId = url.searchParams.get('id'), event = url.searchParams.get('event'), meeting = url.searchParams.get('meeting');
  const valid = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(value);
  if (!season || !valid(resultId) || !valid(event) || !valid(meeting)
    || url.searchParams.get('pid') !== 'hyrox_results_requests') throw unsupported();
  return { season, resultId, raceCode: `${event}_${meeting}` };
}

function simpleChildren(value, depth = 0) {
  if (depth > 5) return '';
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (!Array.isArray(value)) return '';
  if (value.length === 4 && value[0] === '$' && ownObject(value[3])) return simpleChildren(value[3].children, depth + 1);
  return value.map(child => simpleChildren(child, depth + 1)).join('');
}

function ageGroupCard(props) {
  const cards = [];
  for (const prop of props) {
    const children = prop.children;
    if (!Array.isArray(children) || children.length !== 2) continue;
    const rank = /^#(\d+)$/.exec(simpleChildren(children[0]));
    const age = /^AG ([0-9]{2}(?:-[0-9]{2}|\+)|UNDER 40|40\+)$/i.exec(simpleChildren(children[1]));
    if (rank && age) cards.push({ rank: Number(rank[1]), age: age[1] });
  }
  return cards.length ? unique(cards) : { rank: null, age: '' };
}

function adjustments(props) {
  const badges = props.filter(prop => prop['data-slot'] === 'badge').map(prop => clean(simpleChildren(prop.children)));
  if (badges.some(badge => /\b(?:DNF|DNS|DSQ|DQ|OOC|DISQUALIFIED|DID NOT FINISH|DID NOT START|OUT OF COMPETITION)\b/i.test(badge))) {
    throw new HyresultError('Esse registro não está confirmado como resultado concluído e não pode ser importado como tempo final.', 422);
  }
  const values = prefix => {
    const matches = badges.filter(badge => badge.startsWith(prefix)).map(badge => badge.slice(prefix.length).trim());
    return matches.length ? unique(matches) : '';
  };
  const penalties = values('Penalty:'), bonuses = values('Bonus:');
  const parts = penalties ? penalties.split(/,\s*/) : [];
  const penaltyItems = [];
  for (const part of parts) {
    const match = /^([^()]{1,80})\s+\(([1-9]\d{0,4})s\)$/.exec(part);
    const duration = match ? seconds(Number(match[2])) : null;
    if (!match || duration === null) return { penalties, bonuses, penaltySeconds: null, penaltyItems: [] };
    penaltyItems.push({ label: match[1].trim(), seconds: duration });
  }
  return { penalties, bonuses, penaltyItems, penaltySeconds: parts.length ? penaltyItems.reduce((sum, item) => sum + item.seconds, 0) : null };
}

/** Convert observed public serialized data to an editable app draft. */
export function parseHyresultPage(html, officialUrl) {
  let official;
  try { official = parseOfficialResultUrl(officialUrl); } catch (error) { throw new HyresultError(error.message, 400); }
  const props = publicProps(html);
  const model = unique(props.filter(prop => prop.embedded === true && ownObject(prop.result)
    && typeof prop.result.idp === 'string' && typeof prop.result.division === 'string').map(prop => prop.result));
  const identity = unique(props.filter(prop => typeof prop.href === 'string' && typeof prop.idp === 'string' && Array.isArray(prop.athletes))
    .map(prop => ({ href: prop.href, idp: prop.idp, place: prop.place })));
  const linked = officialIdentity(identity.href);
  if (model.idp !== official.resultId || identity.idp !== official.resultId || linked.resultId !== official.resultId
    || linked.season !== official.season || linked.raceCode !== official.raceCode) {
    throw new HyresultError('O resultado encontrado não corresponde à temporada, à prova ou ao atleta identificado pelo link. Copie novamente o link individual oficial.', 409);
  }
  if (!clean(model.name) || !clean(model.event) || !seconds(model.t_total)) throw unsupported();
  const times = new Map();
  for (const prop of props) {
    // Only timing-card props count. Histogram bins, simulator inputs and
    // cumulative checkpoint values are deliberately outside this schema.
    if (!/^t_(?:total|ra|wa|rx|[rw][1-8])$/.test(prop.station || '') || !Object.hasOwn(prop, 'time') || typeof prop.name !== 'string') continue;
    const entry = { time: prop.time, rank: prop.rank ?? null, field: prop.num_idps ?? null };
    if (times.has(prop.station) && JSON.stringify(times.get(prop.station)) !== JSON.stringify(entry)) throw unsupported();
    times.set(prop.station, entry);
  }
  const total = times.get('t_total');
  // A positive published finish and official rank provide the observed
  // completion evidence. Ambiguous/unranked entries remain unimportable.
  if (!total || seconds(total.time) !== model.t_total || !Number.isSafeInteger(total.rank) || total.rank < 1) throw unsupported();
  const readTime = (key, zero = false) => {
    const value = times.get(key)?.time;
    if (value == null) return null;
    const parsed = seconds(value, { zero, maximum: /^t_[rw][1-8]$/.test(key) ? 3600 : 86400 });
    if (parsed === null) throw unsupported();
    return parsed;
  };
  const adjustment = adjustments(props);
  if (adjustment.penaltySeconds !== null && adjustment.penaltySeconds >= total.time) throw unsupported();
  const age = ageGroupCard(props);
  const row = {
    season: official.season, raceCode: official.raceCode, resultId: official.resultId,
    sourceResultUrl: official.url, resultStatus: 'finished', entryName: clean(model.name),
    eventName: clean(identity.place || model.event, 300), raceDate: model.date_start,
    division: `${clean(model.division, 100)} ${clean(model.gender, 30)}`.trim(),
    finishTime: clock(total.time), transitionTime: clock(readTime('t_rx', true)),
    overallRank: total.rank, ageGroup: age.age, ageGroupRank: age.rank,
    penalties: adjustment.penalties, bonuses: adjustment.bonuses,
    runningLegSplits: Array.from({ length: 8 }, (_, index) => ({ legNumber: index + 1, splitTime: clock(readTime(`t_r${index + 1}`)) })),
    stationSplits: Array.from({ length: 8 }, (_, index) => ({ stationNumber: index + 1, splitTime: clock(readTime(`t_w${index + 1}`)) })),
  };
  const draft = normalizeApifyResult(row);
  const splitValues = [...row.runningLegSplits, ...row.stationSplits].map(item => item.splitTime);
  if (splitValues.every(Boolean) && row.transitionTime) {
    const sum = [...Array.from({ length: 8 }, (_, i) => readTime(`t_r${i + 1}`)), ...Array.from({ length: 8 }, (_, i) => readTime(`t_w${i + 1}`)), readTime('t_rx', true)].reduce((a, b) => a + b, 0);
    if (sum !== total.time) draft.notes.push('A soma das etapas difere do total publicado. Os tempos informados pela fonte foram preservados.');
  }
  if (adjustment.penalties && adjustment.penaltySeconds === null) draft.notes.push('A fonte menciona penalidades, mas a duração não pôde ser confirmada. Confira antes de ajustar a análise.');
  if (adjustment.penaltySeconds !== null) draft.notes.push('O tempo sem penalidades é apenas para análise. O total oficial e os tempos das etapas foram preservados.');
  draft.notes.push('Dados consultados no HYRESULT a partir do link oficial. Confira os participantes, a prova e a data antes de salvar.');
  return {
    ...draft, provider: 'hyresult', dataSourceUrl: `${ORIGIN}/result/${encodeURIComponent(official.resultId)}`,
    field: Number.isSafeInteger(total.field) && total.field > 0 ? total.field : '',
    officialTotalSeconds: total.time, penaltySeconds: adjustment.penaltySeconds,
    analysisTotalSeconds: adjustment.penaltySeconds === null ? null : total.time - adjustment.penaltySeconds,
    penaltyItems: adjustment.penaltyItems,
    provenance: { provider: 'hyresult', format: PUBLIC_FORMAT, identityVerified: true },
  };
}

/** Read-only public request; the caller controls neither host nor headers. */
export async function fetchHyresult(officialUrl, { fetch: request = globalThis.fetch } = {}) {
  let official;
  try { official = parseOfficialResultUrl(officialUrl); } catch (error) { throw new HyresultError(error.message, 400); }
  const target = `${ORIGIN}/result/${encodeURIComponent(official.resultId)}`;
  let response;
  try {
    response = await request(target, { method: 'GET', redirect: 'error', headers: { Accept: 'text/html', 'User-Agent': PUBLIC_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch { throw new HyresultError('Não foi possível consultar o HYRESULT agora. Tente novamente ou importe o texto do resultado oficial.'); }
  if (response.redirected || (response.url && response.url !== target)) throw unsupported();
  if (response.status === 404) throw new HyresultError('Esse resultado ainda não está disponível no HYRESULT. Importe o texto da página oficial.', 404);
  if (response.status === 429) throw new HyresultError('O HYRESULT atingiu o limite temporário de consultas. Tente novamente mais tarde.', 429);
  if (!response.ok) throw new HyresultError('O HYRESULT não respondeu corretamente. Tente novamente ou importe o texto do resultado oficial.');
  if (!/^text\/html(?:;|$)/i.test(response.headers.get('content-type') || '')) throw unsupported();
  const declaredLength = response.headers.get('content-length');
  if (declaredLength !== null && Number(declaredLength) > MAX_BYTES) { await response.body?.cancel().catch(() => {}); throw new HyresultError('O resultado excedeu o limite de leitura.', 413); }
  const reader = response.body?.getReader();
  if (!reader) throw unsupported();
  const decoder = new TextDecoder();
  let bytes = 0, html = '';
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > MAX_BYTES) throw new HyresultError('O resultado excedeu o limite de leitura.', 413);
      html += decoder.decode(part.value, { stream: true });
    }
    html += decoder.decode();
  } catch (error) {
    if (error instanceof HyresultError) throw error;
    throw new HyresultError('A leitura do HYRESULT foi interrompida. Tente novamente.');
  } finally { await reader.cancel().catch(() => {}); }
  return parseHyresultPage(html, official.url);
}

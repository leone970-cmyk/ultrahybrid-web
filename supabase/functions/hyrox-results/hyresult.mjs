import { normalizeApifyResult, parseOfficialResultUrl, apifySummary, matchesName } from './normalize.mjs';

const ORIGIN = 'https://www.hyresult.com';
const MAX_BYTES = 2_000_000;
const TIMEOUT_MS = 12_000;
const PUBLIC_FORMAT = 'hyresult-public-rsc-v1';
const PUBLIC_AGENT = 'UltraHybrid/1.0 (+https://ultrahybrid.com.br)';
const RESULT_ID = /^[A-Za-z0-9_-]{1,160}$/;
const PROFILE_SLUG = /^[a-z0-9][a-z0-9_-]{0,159}$/;
const MAX_PROFILES = 5;
const MAX_SEARCH_RESULTS = 30;
const NAME_SEARCH_TIMEOUT_MS = 24_000;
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

/** Only internal, already-validated paths reach this fixed-origin reader. */
async function fetchPublicHtml(path, request, notFound = 'Essa página ainda não está disponível no HYRESULT. Consulte o link individual oficial.', deadline = null) {
  const target = ORIGIN + path;
  const timeout = deadline === null ? TIMEOUT_MS : Math.min(TIMEOUT_MS, deadline - Date.now());
  if (timeout <= 0) throw new HyresultError('A busca atingiu o limite de tempo. Tente novamente ou cole o link individual oficial.', 504);
  let response;
  try {
    response = await request(target, { method: 'GET', redirect: 'error', headers: { Accept: 'text/html', 'User-Agent': PUBLIC_AGENT }, signal: AbortSignal.timeout(timeout) });
  } catch { throw new HyresultError('Não foi possível consultar o HYRESULT agora. Tente novamente ou importe o texto do resultado oficial.'); }
  if (response.redirected || (response.url && response.url !== target)) throw unsupported();
  if (response.status === 404) throw new HyresultError(notFound, 404);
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
      if (deadline !== null && Date.now() >= deadline) throw new HyresultError('A busca atingiu o limite de tempo. Tente novamente ou cole o link individual oficial.', 504);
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
  return html;
}

/** Read-only public request; the caller controls neither host nor headers. */
export async function fetchHyresult(officialUrl, { fetch: request = globalThis.fetch } = {}) {
  let official;
  try { official = parseOfficialResultUrl(officialUrl); } catch (error) { throw new HyresultError(error.message, 400); }
  const html = await fetchPublicHtml(`/result/${encodeURIComponent(official.resultId)}`, request,
    'Esse resultado ainda não está disponível no HYRESULT. Importe o texto da página oficial.');
  return parseHyresultPage(html, official.url);
}

const foldedName = value => clean(value, 1000).normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase('pt-BR');
const sameName = (a, b) => !!clean(a) && foldedName(a) === foldedName(b);

function profileAddress(value) {
  if (typeof value !== 'string' || value.length > 256 || !value.startsWith(`${ORIGIN}/athlete/`)) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  const slug = /^\/athlete\/([^/]+)$/.exec(url.pathname)?.[1];
  if (url.origin !== ORIGIN || url.username || url.password || url.port || url.search || url.hash || !PROFILE_SLUG.test(slug || '')) return null;
  return { slug, url: url.href };
}

function validNameQuery(query) {
  return typeof query === 'string' && query.length <= 120 && !/[\u0000-\u001f\u007f]/.test(query)
    && query.replace(/[^\p{L}\p{N}]/gu, '').length >= 3;
}

/** The public /search route declares WebPage/ItemList JSON-LD. Read JSON only;
 * slugs always come from listed URLs, never from transforming a person's name.
 */
export function parseHyresultSearchPage(html, query) {
  if (!validNameQuery(query)) throw new HyresultError('Digite o nome do atleta com pelo menos 3 letras.', 400);
  if (typeof html !== 'string' || new TextEncoder().encode(html).length > MAX_BYTES) throw unsupported();
  const lists = [];
  for (const script of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (!/\btype\s*=\s*(["'])application\/ld\+json\1/i.test(script[1])) continue;
    let document;
    try { document = JSON.parse(script[2]); } catch { continue; }
    const documents = Array.isArray(document) ? document : [document, ...(Array.isArray(document?.['@graph']) ? document['@graph'] : [])];
    if (documents.length > 100) throw unsupported();
    for (const page of documents) {
      if (!ownObject(page) || page['@type'] !== 'WebPage' || !ownObject(page.mainEntity) || page.mainEntity['@type'] !== 'ItemList') continue;
      let url;
      try { url = new URL(page.url); } catch { continue; }
      if (url.origin !== ORIGIN || url.pathname !== '/search' || url.username || url.password || url.port
        || url.searchParams.getAll('q').length !== 1 || !sameName(url.searchParams.get('q'), query)) continue;
      if (!Array.isArray(page.mainEntity.itemListElement) || page.mainEntity.itemListElement.length > 100) throw unsupported();
      lists.push(page.mainEntity.itemListElement);
    }
  }
  // Empty searches currently omit ItemList. Missing markup is not proof that an
  // athlete is absent from the official results, nor a license to guess a slug.
  if (!lists.length) return { profiles: [], listPublished: false, searchLimited: false, scanned: 0 };
  const items = unique(lists), candidates = new Map();
  for (const item of items) {
    if (!ownObject(item) || item['@type'] !== 'ListItem' || typeof item.name !== 'string' || item.name.length > 200) continue;
    const address = profileAddress(item.url), name = clean(item.name, 200);
    if (!address || !name || !matchesName(name, query)) continue;
    const candidate = { ...address, name };
    if (candidates.has(address.slug) && !sameName(candidates.get(address.slug).name, name)) throw unsupported();
    candidates.set(address.slug, candidate);
  }
  const profiles = [...candidates.values()].sort((a, b) => Number(sameName(b.name, query)) - Number(sameName(a.name, query)));
  return { profiles: profiles.slice(0, MAX_PROFILES), listPublished: true,
    searchLimited: items.length >= 20 || profiles.length > MAX_PROFILES, scanned: items.length };
}

function checkedProfile(profile) {
  const address = profileAddress(profile?.url || `${ORIGIN}/athlete/${profile?.slug || ''}`);
  if (!address || address.slug !== profile?.slug || typeof profile.name !== 'string' || !clean(profile.name) || profile.name.length > 200) {
    throw new HyresultError('A seleção de atleta é inválida. Faça a busca novamente.', 400);
  }
  return { ...address, name: clean(profile.name, 200) };
}

/** Profile rows are used only as selection summaries. Their auxiliary splits
 * and Roxzone are never imported: detail still reads the result timing cards.
 */
export function parseHyresultProfilePage(html, profile) {
  const candidate = checkedProfile(profile), props = publicProps(html);
  const identity = unique(props.filter(prop => prop.type === 'athlete' && typeof prop.name === 'string' && typeof prop.slug === 'string')
    .map(prop => ({ name: clean(prop.name, 200), slug: prop.slug })));
  if (identity.slug !== candidate.slug || !sameName(identity.name, candidate.name)) {
    throw new HyresultError('O perfil publicado não corresponde ao nome selecionado. Refine a busca ou consulte o link oficial.', 409);
  }
  const container = unique(props.filter(prop => prop.slug === candidate.slug && Array.isArray(prop.races) && Array.isArray(prop.upcoming))
    .map(prop => ({ races: prop.races })));
  if (container.races.length > 500) throw new HyresultError('O perfil excedeu o limite de resultados. Consulte o link individual oficial.', 413);
  const entries = new Map();
  let skipped = 0;
  for (const race of container.races) {
    if (!ownObject(race) || typeof race.idp !== 'string' || !RESULT_ID.test(race.idp) || !sameName(race.athlete_name, candidate.name)
      || !Array.isArray(race.team) || race.team.length > 4 || !race.team.some(member => ownObject(member)
        && member.idp === race.idp && member.slug === candidate.slug && sameName(member.name, candidate.name))
      || !Number.isSafeInteger(race.season) || race.season < 1 || race.season > 99 || !clean(race.name)) {
      skipped++; continue;
    }
    const total = seconds(race.t_total), rank = seconds(race.rank, { maximum: 1000000 });
    const division = `${clean(race.division, 100)} ${clean(race.gender, 30)}`.trim();
    const summary = apifySummary({ season: String(race.season), resultId: race.idp, entryName: clean(race.name),
      eventName: `${clean(race.location, 200)} ${typeof race.date_start === 'string' ? race.date_start.slice(0, 4) : ''}`.trim(),
      division, raceDate: race.date_start, ageGroup: race.agegroup, overallRank: rank, ageGroupRank: race.rank_ag,
      finishTime: clock(total), resultStatus: total !== null && rank !== null ? 'finished' : 'unknown' });
    const selection = { idp: race.idp, profile: candidate, season: race.season, athlete: summary.athlete,
      date: summary.date, division: summary.division, totalSeconds: total, rank };
    const item = { ...summary, id: `hyresult:${race.idp}`, resultId: race.idp, sourceSeason: String(race.season), name: summary.athlete, provider: 'hyresult',
      profileName: candidate.name, profileUrl: candidate.url, dataSourceUrl: `${ORIGIN}/result/${encodeURIComponent(race.idp)}`,
      notes: ['Resultado listado no perfil público. Os dados e as etapas serão conferidos ao abrir a seleção.'] };
    const entry = { item, selection };
    if (entries.has(race.idp) && JSON.stringify(entries.get(race.idp)) !== JSON.stringify(entry)) throw unsupported();
    entries.set(race.idp, entry);
  }
  return { entries: [...entries.values()], skipped };
}

export async function searchHyresultName(query, { fetch: request = globalThis.fetch } = {}) {
  if (!validNameQuery(query)) throw new HyresultError('Digite o nome do atleta com pelo menos 3 letras.', 400);
  const name = query.trim();
  const deadline = Date.now() + NAME_SEARCH_TIMEOUT_MS;
  const searchPage = await fetchPublicHtml(`/search?q=${encodeURIComponent(name)}`, request, undefined, deadline);
  const listing = parseHyresultSearchPage(searchPage, name);
  const profiles = await Promise.allSettled(listing.profiles.map(async profile => {
    const html = await fetchPublicHtml(`/athlete/${encodeURIComponent(profile.slug)}`, request, undefined, deadline);
    return parseHyresultProfilePage(html, profile);
  }));
  const successful = profiles.filter(result => result.status === 'fulfilled');
  if (profiles.length && !successful.length) {
    throw new HyresultError('Não foi possível conferir os perfis encontrados no HYRESULT. Tente novamente ou cole o link individual oficial.', 502);
  }
  const entries = new Map();
  let incomplete = profiles.some(result => result.status === 'rejected');
  for (const result of successful) {
    incomplete ||= result.value.skipped > 0;
    for (const entry of result.value.entries) if (!entries.has(entry.selection.idp)) entries.set(entry.selection.idp, entry);
  }
  const sorted = [...entries.values()].sort((a, b) => b.item.date.localeCompare(a.item.date) || a.item.name.localeCompare(b.item.name));
  return { entries: sorted.slice(0, MAX_SEARCH_RESULTS), partial: true,
    scanTruncated: listing.searchLimited || incomplete || sorted.length > MAX_SEARCH_RESULTS,
    scanned: listing.scanned, profiles: successful.length, listPublished: listing.listPublished,
    message: sorted.length
      ? 'Resultados encontrados nos perfis públicos do HYRESULT. Confira os participantes, a prova e a categoria; nomes iguais podem pertencer a pessoas diferentes.'
      : !listing.listPublished ? 'O HYRESULT não publicou uma lista para essa consulta. Tente o nome completo ou cole o link individual oficial; isso não confirma ausência nos resultados oficiais.'
        : 'Não encontrei resultados com esse nome nos perfis públicos consultados. Tente o nome completo ou cole o link individual oficial; a fonte pode não abranger todo o histórico.' };
}

/** A signed name-search selection contains only public summary identity.
 * Re-read the result, verify membership and derive the official detail URL
 * from the published identity link, never from a guessed event/race code.
 */
export async function fetchHyresultSelection(selection, { fetch: request = globalThis.fetch } = {}) {
  if (!ownObject(selection) || typeof selection.idp !== 'string' || !RESULT_ID.test(selection.idp) || !Number.isSafeInteger(selection.season)
    || selection.season < 1 || selection.season > 99 || !seconds(selection.totalSeconds)
    || !seconds(selection.rank, { maximum: 1000000 }) || typeof selection.athlete !== 'string' || selection.athlete.length > 1000
    || typeof selection.date !== 'string' || typeof selection.division !== 'string' || selection.division.length > 160) {
    throw new HyresultError('A seleção é inválida. Faça a busca novamente.', 400);
  }
  const profile = checkedProfile(selection.profile);
  const html = await fetchPublicHtml(`/result/${encodeURIComponent(selection.idp)}`, request);
  const props = publicProps(html);
  const identity = unique(props.filter(prop => typeof prop.href === 'string' && typeof prop.idp === 'string' && Array.isArray(prop.athletes))
    .map(prop => ({ href: prop.href, idp: prop.idp, athletes: prop.athletes.map(member => ownObject(member)
      ? { name: clean(member.name, 200), slug: member.slug } : null) })));
  const linked = officialIdentity(identity.href);
  const changed = () => new HyresultError('Os dados da fonte mudaram ou não correspondem ao perfil selecionado. Faça a busca novamente para conferir o resultado.', 409);
  if (identity.idp !== selection.idp || linked.resultId !== selection.idp || Number(linked.season) !== selection.season
    || !identity.athletes.some(member => member && member.slug === profile.slug && sameName(member.name, profile.name))) throw changed();
  const url = new URL(`https://results.hyrox.com/season-${linked.season}/`);
  url.searchParams.set('content', 'detail'); url.searchParams.set('event', linked.raceCode); url.searchParams.set('idp', linked.resultId);
  const result = parseHyresultPage(html, url.href);
  if (result.officialTotalSeconds !== selection.totalSeconds || result.rank !== selection.rank || result.date !== selection.date
    || !sameName(result.athlete, selection.athlete) || !sameName(result.division, selection.division)) throw changed();
  return { ...result, profileName: profile.name, profileUrl: profile.url,
    provenance: { ...result.provenance, discovery: 'public-name-search', profileUrl: profile.url, sourceUrlOrigin: 'published-official-identity' } };
}

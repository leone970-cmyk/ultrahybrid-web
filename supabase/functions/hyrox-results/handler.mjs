import { normalizeApifyResult, apifySummary, parseOfficialResultUrl, matchesName } from './normalize.mjs';
import { fetchHyresult, searchHyresultName, fetchHyresultSelection, HyresultError } from './hyresult.mjs';

const ACTOR_ID = 'h6rO9Y744eNYMv0WT';
const API = 'https://api.apify.com/v2';
const ID = /^[A-Za-z0-9]{10,64}$/;
const encoder = new TextEncoder();
const DEFAULT_ORIGINS = ['https://ultrahybrid.com.br', 'https://www.ultrahybrid.com.br', 'https://leone970-cmyk.github.io'];

export class ImportError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

// Read-only sources: public HYRESULT pages and existing Apify datasets.
// No action starts a paid Actor run.
export function createHyroxHandler({ env, fetch: request = globalThis.fetch, now = Date.now }) {
  const setting = key => String(env(key) || '').trim();
  const token = setting('APIFY_TOKEN');
  const referenceSecret = setting('HYROX_REFERENCE_SECRET') || token;
  const explicitDataset = setting('APIFY_HYROX_DATASET_ID');
  const base = setting('SUPABASE_URL').replace(/\/+$/, '');
  const publicKey = (() => {
    try {
      const keys = JSON.parse(setting('SUPABASE_PUBLISHABLE_KEYS') || '{}');
      return String(keys.default || Object.values(keys)[0] || setting('SUPABASE_ANON_KEY'));
    } catch { return setting('SUPABASE_ANON_KEY'); }
  })();
  const allowedOrigins = new Set(DEFAULT_ORIGINS);
  for (const item of [setting('APP_URL'), ...setting('APP_ORIGINS').split(',')]) {
    try { const url = new URL(item.trim()); if (url.protocol === 'https:') allowedOrigins.add(url.origin); } catch { /* optional setting */ }
  }
  const scanLimit = Math.floor(Math.min(20000, Math.max(100, Number(setting('APIFY_HYROX_MAX_SCAN')) || 5000)));
  let signingKey;
  const recentRequests = new Map();

  async function limitedText(response, maximum) {
    const reader = response.body?.getReader();
    if (!reader) return '';
    let bytes = 0, text = '';
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > maximum) throw new ImportError('A resposta excedeu o limite de leitura.', 413);
        text += decoder.decode(part.value, { stream: true });
      }
      return text + decoder.decode();
    } finally { await reader.cancel().catch(() => {}); }
  }

  async function jsonFetch(url, headers, timeout = 12000) {
    let response;
    try { response = await request(url, { method: 'GET', redirect: 'error', headers, signal: AbortSignal.timeout(timeout) }); }
    catch { throw new ImportError('A consulta demorou ou a conexão falhou. Tente novamente.', 502); }
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) throw new ImportError('A credencial do Apify não foi aceita. O responsável pelo app precisa verificar a conexão.', 502);
      if (response.status === 404) throw new ImportError('Não há uma coleta disponível para buscar por nome. Cole o link individual do resultado oficial para consultar diretamente pelo HYRESULT.', 404);
      if (response.status === 429) throw new ImportError('O serviço atingiu o limite temporário de consultas. Tente novamente mais tarde.', 429);
      throw new ImportError('O serviço de resultados não respondeu corretamente.', 502);
    }
    try { return { value: JSON.parse(await limitedText(response, 5000000)), headers: response.headers }; }
    catch (error) { if (error instanceof ImportError) throw error; throw new ImportError('O serviço retornou uma resposta inválida.', 502); }
  }

  const apifyGet = path => jsonFetch(API + path, { Authorization: 'Bearer ' + token, Accept: 'application/json' });

  async function dataset() {
    if (explicitDataset) {
      if (!ID.test(explicitDataset)) throw new ImportError('A coleta configurada no servidor é inválida.', 503);
      return { id: explicitDataset };
    }
    const { value } = await apifyGet('/actors/' + ACTOR_ID + '/runs/last?status=SUCCEEDED');
    const run = value?.data;
    if (!run || run.status !== 'SUCCEEDED' || run.actId !== ACTOR_ID || !ID.test(run.defaultDatasetId || '')) {
      throw new ImportError('Nenhuma coleta concluída está disponível para buscar por nome. Cole o link individual do resultado oficial para consultar diretamente pelo HYRESULT.', 404);
    }
    return { id: run.defaultDatasetId };
  }

  function b64(bytes) { return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  function unb64(value) { return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4)), ch => ch.charCodeAt(0)); }
  async function key() { return signingKey ||= crypto.subtle.importKey('raw', encoder.encode(referenceSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']); }
  async function signReference(data, user) {
    const value = b64(encoder.encode(JSON.stringify({ ...data, exp: now() + 3600000 })));
    const signature = await crypto.subtle.sign('HMAC', await key(), encoder.encode('hyrox-v1:' + user + ':' + value));
    return value + '.' + b64(new Uint8Array(signature));
  }
  async function readReference(value, user) {
    try {
      if (typeof value !== 'string' || value.length > 8192) throw new Error();
      const [payload, signature, extra] = value.split('.');
      if (!payload || !signature || extra) throw new Error();
      if (!await crypto.subtle.verify('HMAC', await key(), unb64(signature), encoder.encode('hyrox-v1:' + user + ':' + payload))) throw new Error();
      const data = JSON.parse(new TextDecoder().decode(unb64(payload)));
      if (!data || typeof data !== 'object' || Array.isArray(data) || !(data.exp > now()) || data.exp > now() + 3600000) throw new Error();
      // References issued before the direct provider existed are Apify-only.
      data.provider ||= 'apify';
      if (data.provider === 'hyresult') {
        if (data.kind === 'name') {
          if (!data.selection || typeof data.selection !== 'object' || Array.isArray(data.selection)
            || typeof data.selection.idp !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(data.selection.idp)) throw new Error();
        } else {
          if (data.kind && data.kind !== 'url') throw new Error();
          const official = parseOfficialResultUrl(data.url);
          if (official.sourceId !== data.sourceId || typeof data.digest !== 'string' || !/^[a-f0-9]{64}$/.test(data.digest)) throw new Error();
        }
      } else if (data.provider !== 'apify' || !ID.test(data.ds) || !Number.isInteger(data.index) || data.index < 0 || data.index >= scanLimit
        || typeof data.name !== 'string' || data.name.length > 200 || typeof data.sourceId !== 'string') throw new Error();
      return data;
    } catch { throw new ImportError('A seleção expirou ou é inválida. Faça a busca novamente.', 400); }
  }

  async function resultDigest(result) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(result))));
    return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  }

  async function searchUrl(official, user) {
    const result = await fetchHyresult(official.url, { fetch: request });
    const reference = await signReference({ provider: 'hyresult', url: official.url, sourceId: result.sourceId, digest: await resultDigest(result) }, user);
    return {
      provider: 'hyresult', partial: false, scanTruncated: false, scanned: 1,
      items: [{ id: result.sourceId, name: result.athlete, athlete: result.athlete,
        event: result.event, division: result.division, date: result.date, category: result.category,
        ageGroup: result.ageGroup, total: result.total, rank: result.rank, agRank: result.agRank,
        sourceUrl: result.sourceUrl, dataSourceUrl: result.dataSourceUrl, sourceId: result.sourceId,
        provider: 'hyresult', resultStatus: result.resultStatus, statusLabel: 'Concluído',
        eligible: true, hasSplits: result.found > 2, notes: result.notes, reference }],
      message: 'Resultado encontrado pelo link oficial no HYRESULT. Confira os participantes, a prova e a categoria antes de importar.',
    };
  }

  async function searchName(name, user) {
    const found = await searchHyresultName(name, { fetch: request });
    const items = await Promise.all(found.entries.map(async ({ item, selection }) => ({ ...item,
      reference: await signReference({ provider: 'hyresult', kind: 'name', selection }, user) })));
    return { provider: 'hyresult', items, partial: found.partial, scanTruncated: found.scanTruncated,
      scanned: found.scanned, profiles: found.profiles, message: found.message };
  }

  async function search(input, user) {
    let official = null;
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (input.url) {
      try { official = parseOfficialResultUrl(input.url); }
      catch (error) { throw new ImportError(error.message || 'Use o link individual do resultado oficial HYROX.'); }
    } else if (name.replace(/[^\p{L}\p{N}]/gu, '').length < 3 || name.length > 120 || /[\u0000-\u001f]/.test(name)) {
      throw new ImportError('Digite o nome do atleta com pelo menos 3 letras.');
    }
    if (official && input.provider !== 'apify') return searchUrl(official, user);
    if (!official && input.provider !== 'apify') return searchName(name, user);
    if (!token) throw new ImportError('A busca por nome precisa de uma conta Apify conectada no servidor. Cole o link individual do resultado oficial para consultar diretamente pelo HYRESULT.', 503);
    const collection = await dataset();
    const items = [];
    let offset = 0, scanned = 0, scanTruncated = false;
    const deadline = now() + 24000;
    while (offset < scanLimit) {
      if (now() > deadline) { scanTruncated = true; break; }
      const limit = Math.min(500, scanLimit - offset);
      const { value: rows, headers } = await apifyGet('/datasets/' + collection.id + '/items?format=json&skipHidden=true&skipEmpty=false&offset=' + offset + '&limit=' + limit);
      if (!Array.isArray(rows)) throw new ImportError('A coleta do Apify está em formato inesperado.', 502);
      for (let index = 0; index < rows.length; index++) {
        const row = rows[index];
        scanned++;
        if (!row || typeof row !== 'object') continue;
        let summary;
        try { summary = apifySummary(row); } catch { continue; }
        if (!summary) continue;
        const matches = official ? summary.sourceId === official.sourceId : matchesName(row.entryName, name);
        if (!matches) continue;
        const reference = await signReference({ provider: 'apify', ds: collection.id, index: offset + index, sourceId: summary.sourceId || '', name: String(row.entryName || '').slice(0,200) }, user);
        items.push({ ...summary, id: summary.sourceId || 'row-' + (offset + index), name: summary.athlete, provider: 'apify', reference });
        if (items.length >= 30) { scanTruncated = index + 1 < rows.length; break; }
      }
      offset += rows.length;
      const totalHeader = headers.get('x-apify-pagination-total');
      const total = totalHeader === null ? null : Number(totalHeader);
      const more = rows.length === limit && (total === null || !Number.isFinite(total) || total > offset);
      if (items.length >= 30) { scanTruncated ||= more; break; }
      if (!more) break;
      if (offset >= scanLimit) scanTruncated = true;
    }
    return {
      provider: 'apify', items, partial: true, scanTruncated, scanned,
      message: items.length
        ? (scanTruncated ? 'Mostrando uma parte da coleta. Refine o nome ou consulte o link individual.' : 'Resultados encontrados na coleta disponível do Apify. Confira a prova e a categoria antes de importar.')
        : 'Esse resultado não foi encontrado na coleta disponível do Apify. Isso não confirma ausência no site oficial: a prova pode estar fora da coleta ou do limite de entradas.',
    };
  }

  async function detail(input, user) {
    const ref = await readReference(input.reference, user);
    if (input.provider && input.provider !== 'auto' && input.provider !== ref.provider) throw new ImportError('A fonte não corresponde à seleção. Faça a busca novamente.');
    if (ref.provider === 'hyresult') {
      const result = ref.kind === 'name'
        ? await fetchHyresultSelection(ref.selection, { fetch: request })
        : await fetchHyresult(ref.url, { fetch: request });
      if (ref.kind !== 'name' && (result.sourceId !== ref.sourceId || await resultDigest(result) !== ref.digest)) throw new ImportError('Os dados da fonte mudaram. Faça a busca novamente para conferir o resultado atualizado.', 409);
      result.importedAt = new Date(now()).toISOString();
      return { provider: 'hyresult', result };
    }
    if (!token) throw new ImportError('A busca por nome precisa de uma conta Apify conectada. Faça uma nova consulta usando o link individual oficial.', 503);
    const { value: rows } = await apifyGet('/datasets/' + ref.ds + '/items?format=json&skipHidden=true&skipEmpty=false&offset=' + ref.index + '&limit=1');
    if (!Array.isArray(rows) || rows.length !== 1) throw new ImportError('A coleta mudou. Faça a busca novamente.', 409);
    const summary = apifySummary(rows[0]);
    if (!summary || (summary.sourceId || '') !== ref.sourceId || String(rows[0].entryName || '').slice(0,200) !== ref.name) throw new ImportError('A coleta mudou. Faça a busca novamente.', 409);
    let result;
    try { result = normalizeApifyResult(rows[0]); } catch (error) { throw new ImportError(error.message || 'Esse resultado não pode ser importado como prova concluída.'); }
    result.importedAt = new Date(now()).toISOString();
    return { provider: 'apify', result };
  }

  return async function handle(req) {
    const origin = req.headers.get('origin');
    const allowed = !origin || allowedOrigins.has(origin);
    const cors = { 'Vary': 'Origin', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info, x-retry-count', 'Access-Control-Max-Age': '600' };
    if (origin && allowed) cors['Access-Control-Allow-Origin'] = origin;
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
    if (!allowed) return reply({ error: 'Origem não autorizada.' }, 403);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'POST') return reply({ error: 'Método não permitido.' }, 405);
    try {
      const auth = req.headers.get('authorization') || '';
      if (!/^Bearer [A-Za-z0-9._-]+$/i.test(auth)) return reply({ error: 'Entre na sua conta para consultar resultados.' }, 401);
      if (!base || !publicKey) return reply({ error: 'A autenticação da integração ainda não foi configurada.' }, 503);
      let authResponse;
      try { authResponse = await request(base + '/auth/v1/user', { method: 'GET', redirect: 'error', headers: { apikey: publicKey, Authorization: auth }, signal: AbortSignal.timeout(8000) }); }
      catch { return reply({ error: 'Não foi possível verificar a sessão. Tente novamente.' }, 503); }
      if (authResponse.status === 401 || authResponse.status === 403) return reply({ error: 'Sessão expirada. Entre novamente.' }, 401);
      if (!authResponse.ok) return reply({ error: 'Não foi possível verificar a sessão. Tente novamente.' }, 503);
      const user = JSON.parse(await limitedText(authResponse, 100000))?.id;
      if (typeof user !== 'string' || !user) return reply({ error: 'Sessão inválida.' }, 401);
      let input;
      try { input = JSON.parse(await limitedText(req, 16384)); } catch (error) { if (error instanceof ImportError) throw error; throw new ImportError('Solicitação inválida.'); }
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ImportError('Solicitação inválida.');
      if (input.action === 'status') return reply({ providers: [
        { id: 'hyresult', label: 'Nome ou link · HYRESULT', configured: !!referenceSecret, supports: ['name', 'url'] },
        { id: 'apify', label: 'Apify · HYROX', configured: !!token, supports: ['name', 'url'] },
      ], canStartApify: false });
      if (!['search', 'detail'].includes(input.action)) throw new ImportError('Ação desconhecida.');
      if (input.provider && !['auto', 'apify', 'hyresult'].includes(input.provider)) throw new ImportError('Essa fonte ainda não está disponível nesta integração.');
      if (!referenceSecret) return reply({ error: 'A consulta direta ainda precisa ser configurada pelo responsável pelo app. Você pode continuar importando o texto do resultado oficial.' }, 503);
      // Best-effort burst protection; provider quotas remain the hard account-wide limit.
      const time = now(), recent = recentRequests.get(user) || [];
      const active = recent.filter(at => time - at < 60000);
      if (active.length >= 20) return reply({ error: 'Aguarde um minuto antes de fazer mais consultas.' }, 429);
      active.push(time); recentRequests.set(user, active);
      if (recentRequests.size > 2000) for (const [id, times] of recentRequests) if (time - times[times.length - 1] >= 60000) recentRequests.delete(id);
      return reply(input.action === 'search' ? await search(input, user) : await detail(input, user));
    } catch (error) {
      const expected = error instanceof ImportError || error instanceof HyresultError;
      return reply({ error: expected ? error.message : 'Não foi possível consultar os resultados. Tente novamente.' }, expected ? error.status : 500);
    }
  };
}

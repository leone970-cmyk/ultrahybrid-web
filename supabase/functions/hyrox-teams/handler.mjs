import { TeamError, normalizeTeamAction } from './validation.mjs';

// No service-role key: Auth and the RPC both receive the signed-in user's JWT.
export function createTeamsHandler({ env, fetch: request = globalThis.fetch, now = Date.now }) {
  const setting = name => String(env(name) || '').trim();
  const base = setting('SUPABASE_URL').replace(/\/+$/, '');
  let key = setting('SUPABASE_ANON_KEY');
  try { const keys = JSON.parse(setting('SUPABASE_PUBLISHABLE_KEYS') || '{}'); key = keys.default || Object.values(keys)[0] || key; } catch {}
  const origins = new Set(['https://ultrahybrid.com.br', 'https://www.ultrahybrid.com.br', 'https://leone970-cmyk.github.io']);
  for (const value of [setting('APP_URL'), ...setting('APP_ORIGINS').split(',')]) {
    try { const url = new URL(value); if (url.protocol === 'https:') origins.add(url.origin); } catch {}
  }
  const recent = new Map();
  async function limitedJSON(response, limit) {
    const reader = response.body?.getReader();
    if (!reader) throw new TeamError('Resposta vazia.', 502);
    const decoder = new TextDecoder(); let bytes = 0, value = '';
    try {
      for (;;) { const next = await reader.read(); if (next.done) break; bytes += next.value.byteLength; if (bytes > limit) throw new TeamError('A solicitação excedeu o limite de tamanho.', 413); value += decoder.decode(next.value, { stream: true }); }
      return JSON.parse(value + decoder.decode());
    } finally { await reader.cancel().catch(() => {}); }
  }
  return async function handle(req) {
    const origin = req.headers.get('origin'), allowed = !origin || origins.has(origin);
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Vary: 'Origin', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info, x-retry-count', 'Access-Control-Max-Age': '600' };
    if (origin && allowed) headers['Access-Control-Allow-Origin'] = origin;
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers });
    if (!allowed) return reply({ error: 'Origem não autorizada.' }, 403);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    if (req.method !== 'POST') return reply({ error: 'Método não permitido.' }, 405);
    try {
      const authorization = req.headers.get('authorization') || '';
      if (!/^Bearer [A-Za-z0-9._-]+$/i.test(authorization)) return reply({ error: 'Entre na sua conta para acessar as equipes.' }, 401);
      if (!base || !key) return reply({ error: 'O acesso às equipes ainda não foi configurado.' }, 503);
      let auth;
      try { auth = await request(base + '/auth/v1/user', { method: 'GET', redirect: 'error', headers: { apikey: key, Authorization: authorization }, signal: AbortSignal.timeout(8000) }); }
      catch { return reply({ error: 'Não foi possível verificar sua sessão. Tente novamente.' }, 503); }
      if (auth.status === 401 || auth.status === 403) return reply({ error: 'Sessão expirada. Entre novamente.' }, 401);
      if (!auth.ok) return reply({ error: 'Não foi possível verificar sua sessão. Tente novamente.' }, 503);
      const user = await limitedJSON(auth, 100000);
      if (!user?.id || user.is_anonymous === true) return reply({ error: 'Use uma conta cadastrada para acessar as equipes.' }, 401);
      const time = now(), active = (recent.get(user.id) || []).filter(at => time - at < 60000);
      if (active.length >= 40) return reply({ error: 'Aguarde um minuto antes de tentar novamente.' }, 429);
      active.push(time); recent.set(user.id, active);
      if (recent.size > 2000) for (const [id, attempts] of recent) if (time - attempts.at(-1) >= 60000) recent.delete(id);
      let body;
      try { body = await limitedJSON(req, 64000); } catch (error) { if (error instanceof TeamError) throw error; throw new TeamError('Solicitação inválida.'); }
      const action = normalizeTeamAction(body);
      let result;
      try { result = await request(base + '/rest/v1/rpc/hyrox_team_action', { method: 'POST', redirect: 'error', headers: { apikey: key, Authorization: authorization, 'Content-Type': 'application/json' }, body: JSON.stringify({ p_input: action }), signal: AbortSignal.timeout(15000) }); }
      catch { return reply({ error: 'A operação demorou ou a conexão falhou. Atualize a equipe antes de tentar novamente.' }, 503); }
      let data;
      try { data = await limitedJSON(result, 1000000); } catch { return reply({ error: 'Não foi possível ler a resposta da equipe.' }, 502); }
      if (!result.ok) {
        const code = String(data?.code || '');
        if (/^PT(400|401|403|404|409|413|429)$/.test(code)) return reply({ error: String(data.message || 'Não foi possível concluir a operação.').slice(0, 240) }, Number(code.slice(2)));
        if (['PGRST202', '42883', '42P01'].includes(code)) return reply({ error: 'As equipes ainda estão sendo configuradas no servidor.' }, 503);
        if (result.status === 401 || result.status === 403) return reply({ error: 'Sua sessão ou permissão não permite esta operação.' }, result.status);
        return reply({ error: 'Não foi possível concluir a operação. Atualize a equipe e tente novamente.' }, result.status === 409 ? 409 : 503);
      }
      return reply(data);
    } catch (error) {
      return reply({ error: error instanceof TeamError ? error.message : 'Não foi possível acessar as equipes. Tente novamente.' }, error instanceof TeamError ? error.status : 500);
    }
  };
}

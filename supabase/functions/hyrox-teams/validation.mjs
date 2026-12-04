export const TEAM_STATIONS = ['ski', 'sled_push', 'sled_pull', 'burpee', 'row', 'farmers', 'lunge', 'wallball'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASIS = ['individual', 'team', 'manual'];

export class TeamError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function object(value, allowed, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TeamError(`${label} inválido.`);
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new TeamError(`${label} contém um campo não permitido.`);
  return value;
}
function text(value, maximum, label, required = false, multiline = false) {
  if (value == null && !required) return '';
  const controls = multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/;
  if (typeof value !== 'string' || controls.test(value)) throw new TeamError(`${label} inválido.`);
  const normalized = value.replace(/\r\n?/g, '\n').trim();
  if (normalized.length > maximum || (required && !normalized)) throw new TeamError(`Confira ${label.toLowerCase()}.`);
  return normalized;
}
function number(value, minimum, maximum, label) {
  if (value == null || value === '') return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) throw new TeamError(`${label} inválido.`);
  return Math.round(value * 1000) / 1000;
}
function uuid(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw new TeamError('Identificador inválido.');
  return value.toLowerCase();
}
function version(value) {
  if (!Number.isInteger(value) || value < 1 || value > 2147483647) throw new TeamError('Atualize os dados antes de salvar novamente.');
  return value;
}

export function normalizePerformance(raw) {
  object(raw, ['schema', 'basis', 'runPaceSec', 'stationSeconds', 'source', 'officialTotalSec', 'penaltySec', 'adjustedTotalSec', 'context'], 'Resumo de desempenho');
  if (raw.schema != null && raw.schema !== 1) throw new TeamError('Versão de resumo não suportada.');
  if (!BASIS.includes(raw.basis)) throw new TeamError('Informe se os tempos são individuais, de equipe ou informados manualmente.');
  const stations = object(raw.stationSeconds || {}, TEAM_STATIONS, 'Tempos de estações');
  const source = object(raw.source || { kind: 'manual' }, ['kind', 'event', 'date', 'category', 'sourceId'], 'Origem');
  if (!['manual', 'race'].includes(source.kind)) throw new TeamError('Origem inválida.');
  const date = text(source.date, 10, 'Data');
  if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)) throw new TeamError('Data inválida.');
  const officialTotalSec = number(raw.officialTotalSec, 0.001, 86400, 'Tempo oficial');
  const penaltySec = number(raw.penaltySec, 0, 86400, 'Penalidade');
  if (officialTotalSec != null && penaltySec != null && penaltySec >= officialTotalSec) throw new TeamError('A penalidade deve ser menor que o tempo oficial.');
  return {
    schema: 1, basis: raw.basis,
    runPaceSec: number(raw.runPaceSec, 60, 1800, 'Ritmo de corrida'),
    stationSeconds: Object.fromEntries(TEAM_STATIONS.map(key => [key, number(stations[key], 0.001, 21600, 'Tempo de estação')])),
    source: { kind: source.kind, event: text(source.event, 120, 'Evento'), date, category: text(source.category, 80, 'Categoria'), sourceId: text(source.sourceId, 200, 'Identidade da prova') },
    officialTotalSec, penaltySec,
    adjustedTotalSec: officialTotalSec != null && penaltySec != null ? Math.round((officialTotalSec - penaltySec) * 1000) / 1000 : null,
    context: text(raw.context, 500, 'Contexto', false, true)
  };
}

export function normalizeStrategy(raw, { format, memberIds } = {}) {
  object(raw, ['schema', 'status', 'targetSec', 'runPaceSec', 'roxzoneSec', 'transitionSec', 'notes', 'stations'], 'Estratégia');
  if (raw.schema != null && raw.schema !== 1) throw new TeamError('Versão de estratégia não suportada.');
  const status = raw.status || 'draft';
  if (!['draft', 'ready'].includes(status)) throw new TeamError('Situação da estratégia inválida.');
  const rows = raw.stations || [];
  if (!Array.isArray(rows) || rows.length > 8) throw new TeamError('A estratégia deve conter no máximo oito estações.');
  const known = memberIds && new Set(memberIds);
  const seen = new Set(), counts = new Map();
  const stations = rows.map(row => {
    object(row, ['key', 'allocations', 'targetSec'], 'Estação');
    if (!TEAM_STATIONS.includes(row.key) || seen.has(row.key)) throw new TeamError('Estação inválida ou repetida.');
    seen.add(row.key);
    const allocations = row.allocations || [];
    if (!Array.isArray(allocations) || allocations.length > 4) throw new TeamError('Distribuição da estação inválida.');
    const members = new Set();
    const normalized = allocations.map(item => {
      object(item, ['userId', 'share'], 'Participação');
      const userId = uuid(item.userId);
      if (members.has(userId) || (known && !known.has(userId))) throw new TeamError('A distribuição deve usar os participantes atuais da equipe.');
      members.add(userId);
      const share = number(item.share, 0.001, 100, 'Percentual');
      if (share == null) throw new TeamError('Informe a participação na estação.');
      counts.set(userId, (counts.get(userId) || 0) + 1);
      return { userId, share };
    });
    if (normalized.length && Math.abs(normalized.reduce((sum, item) => sum + item.share, 0) - 100) > 0.001) throw new TeamError('A distribuição de cada estação deve somar 100%.');
    if (status === 'ready' && !normalized.length) throw new TeamError('Distribua todas as estações antes de marcar a estratégia como pronta.');
    if (format === 'relay' && normalized.length && (normalized.length !== 1 || normalized[0].share !== 100)) throw new TeamError('No quarteto, uma pessoa completa cada bloco de corrida e estação.');
    return { key: row.key, allocations: normalized, targetSec: number(row.targetSec, 0.001, 21600, 'Meta de estação') };
  });
  if (status === 'ready') {
    if (stations.length !== 8) throw new TeamError('Uma estratégia pronta precisa das oito estações.');
    if (format && known && known.size !== (format === 'relay' ? 4 : 2)) throw new TeamError('Complete a equipe antes de marcar a estratégia como pronta.');
    if (format === 'relay' && known && [...known].some(id => counts.get(id) !== 2)) throw new TeamError('No quarteto, cada participante deve completar exatamente dois blocos.');
  }
  return { schema: 1, status, targetSec: number(raw.targetSec, 0.001, 86400, 'Meta total'), runPaceSec: number(raw.runPaceSec, 60, 1800, 'Ritmo de corrida'), roxzoneSec: number(raw.roxzoneSec, 0, 21600, 'Roxzone'), transitionSec: number(raw.transitionSec, 0, 21600, 'Transições'), notes: text(raw.notes, 1000, 'Observações', false, true), stations };
}

export function normalizeTeamAction(raw) {
  const fields = {
    list: ['action'], create: ['action', 'name', 'format', 'displayName'], join: ['action', 'code', 'displayName'],
    detail: ['action', 'teamId'], roster: ['action', 'teamId'], addMember: ['action', 'teamId', 'userId'], syncProfile: ['action', 'teamId', 'enabled', 'consent'],
    invite: ['action', 'teamId'], revokeInvites: ['action', 'teamId'], leave: ['action', 'teamId'],
    removeMember: ['action', 'teamId', 'userId'], share: ['action', 'teamId', 'consent', 'performance'], unshare: ['action', 'teamId'],
    plan: ['action', 'teamId', 'id', 'version', 'dataVersion', 'title', 'strategy'], deletePlan: ['action', 'teamId', 'id', 'version']
  };
  if (!raw || !Object.hasOwn(fields, raw.action)) throw new TeamError('Ação desconhecida.');
  object(raw, fields[raw.action], 'Solicitação');
  const result = { action: raw.action };
  if (fields[raw.action].includes('teamId')) result.teamId = uuid(raw.teamId);
  if (raw.action === 'create') {
    if (!['doubles', 'relay'].includes(raw.format)) throw new TeamError('Escolha dupla ou quarteto.');
    Object.assign(result, { name: text(raw.name, 80, 'Nome da equipe', true), format: raw.format, displayName: text(raw.displayName, 80, 'Seu nome', true) });
  }
  if (raw.action === 'join') {
    const code = typeof raw.code === 'string' ? raw.code.replace(/[\s-]/g, '').toLowerCase() : '';
    if (!/^[0-9a-f]{32}$/.test(code)) throw new TeamError('Confira o código do convite.');
    Object.assign(result, { code, displayName: text(raw.displayName, 80, 'Seu nome', true) });
  }
  if (raw.action === 'share') {
    if (raw.consent !== true) throw new TeamError('Confirme quais dados deseja compartilhar com a equipe.');
    Object.assign(result, { consent: true, performance: normalizePerformance(raw.performance) });
  }
  if (raw.action === 'removeMember' || raw.action === 'addMember') result.userId = uuid(raw.userId);
  if (raw.action === 'syncProfile') {
    if (typeof raw.enabled !== 'boolean') throw new TeamError('Informe se deseja sincronizar seu resumo.');
    if (raw.enabled && raw.consent !== true) throw new TeamError('Confirme a sincronização dos seus tempos esportivos com a equipe.');
    result.enabled = raw.enabled;
    if (raw.enabled) result.consent = true;
    else if (raw.consent != null && typeof raw.consent !== 'boolean') throw new TeamError('Consentimento inválido.');
  }
  if (raw.action === 'plan') {
    Object.assign(result, { dataVersion: version(raw.dataVersion), title: text(raw.title, 80, 'Título da estratégia', true), strategy: normalizeStrategy(raw.strategy) });
    if (raw.id != null) Object.assign(result, { id: uuid(raw.id), version: version(raw.version) });
    else if (raw.version != null) throw new TeamError('Estratégia inválida.');
  }
  if (raw.action === 'deletePlan') Object.assign(result, { id: uuid(raw.id), version: version(raw.version) });
  return result;
}

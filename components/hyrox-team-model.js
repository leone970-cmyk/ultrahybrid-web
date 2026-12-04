// Browser globals intentionally have no exports: embedded in index.html by the
// application build. This model consumes explicit snapshots, never athlete data.
const HYROX_TEAM_STATIONS = Object.freeze(['ski', 'sled_push', 'sled_pull', 'burpee', 'row', 'farmers', 'lunge', 'wallball']);

function hyroxTeamSuggestions(team) {
  const warnings = [];
  const stop = message => ({ plans: [], warnings: [...warnings, message] });
  if (!team || !['doubles', 'relay'].includes(team.format)) return stop('Escolha uma equipe de dupla ou quarteto.');
  const capacity = team.format === 'relay' ? 4 : 2;
  const members = Array.isArray(team.members) ? team.members : [];
  if (members.length !== capacity) return stop(`As sugestões precisam dos ${capacity} participantes na equipe.`);
  const validId = id => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
  if (members.some(member => !member || !validId(member.userId)) || new Set(members.map(member => member.userId.toLowerCase())).size !== capacity) return stop('Atualize a equipe: os participantes precisam ter identidades distintas.');
  if (team.comparabilityConfirmed !== true) return stop('Confirme que categoria, cargas e distâncias dos dados compartilhados são compatíveis antes de gerar sugestões.');

  const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
  const round = value => Math.round(value * 1000) / 1000;
  const categories = [];
  for (let i = 0; i < members.length; i++) {
    const member = members[i], data = member.performance, name = member.displayName || `Participante ${i + 1}`;
    if (!data || !['individual', 'manual'].includes(data.basis)) return stop(`${name}: compartilhe dados individuais ou informados manualmente. Tempos coletivos de dupla ou quarteto não medem o desempenho individual.`);
    if (!positive(data.runPaceSec) || data.runPaceSec < 60 || data.runPaceSec > 1800 || !data.stationSeconds || HYROX_TEAM_STATIONS.some(key => !positive(data.stationSeconds[key]) || data.stationSeconds[key] > 21600)) return stop(`${name}: são necessários o ritmo de corrida e tempos positivos nas oito estações para sugerir uma divisão.`);
    const label = typeof data.source?.category === 'string' ? data.source.category : '';
    const normalized = label.replace(/([a-z])([A-Z])/g, '$1 $2').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    categories.push({
      label: normalized,
      load: /\bpro\b/.test(normalized) ? 'pro' : /\bopen\b/.test(normalized) ? 'open' : null,
      division: /\b(women|woman|female|feminino|feminina|mulher|mulheres)\b/.test(normalized) ? 'women'
        : /\b(men|man|male|masculino|masculina|homem|homens)\b/.test(normalized) ? 'men'
        : /\b(mixed|misto|mista)\b/.test(normalized) ? 'mixed' : null
    });
  }
  if (new Set(categories.map(category => category.load).filter(Boolean)).size > 1) return stop('Há dados Open e Pro na equipe. Compartilhe tempos de condições compatíveis antes de calcular afinidades.');
  if (new Set(categories.map(category => category.division).filter(Boolean)).size > 1) return stop('As categorias informadas usam divisões diferentes. Compartilhe tempos com cargas e distâncias compatíveis antes de calcular afinidades.');
  warnings.push('As sugestões dependem da compatibilidade de categoria, cargas e distâncias que você confirmou. São simulações heurísticas, sujeitas a fadiga, ritmo e trocas reais da prova.');
  if (categories.some(category => !category.label || !category.load)) warnings.push('Há categoria ausente ou genérica; foi considerada a sua confirmação manual de comparabilidade.');
  warnings.push('O subtotal inclui corrida e estações. Roxzone e transições ainda precisam ser informadas; o subtotal não é uma previsão do resultado final.');

  function buildPlan(title, assignments, relayMode, extraNote) {
    let stationSubtotal = 0;
    const rows = HYROX_TEAM_STATIONS.map((key, index) => {
      const allocations = assignments[index];
      const targetSec = round(allocations.reduce((sum, allocation) => {
        const member = members.find(person => person.userId === allocation.userId);
        return sum + member.performance.stationSeconds[key] * allocation.share / 100;
      }, 0));
      stationSubtotal += targetSec;
      return { key, targetSec, allocations: allocations.map(allocation => ({ ...allocation })) };
    });
    const pace = relayMode ? members.reduce((sum, member) => sum + member.performance.runPaceSec, 0) / 4 : Math.max(...members.map(member => member.performance.runPaceSec));
    const runningSubtotal = relayMode ? members.reduce((sum, member) => sum + 2 * member.performance.runPaceSec, 0) : 8 * pace;
    return {
      title,
      subtotalSec: round(runningSubtotal + stationSubtotal),
      strategy: {
        schema: 1, status: 'draft', targetSec: null, runPaceSec: round(pace), roxzoneSec: null, transitionSec: null,
        notes: `Simulação heurística para revisão; pressupõe categoria, cargas e distâncias compatíveis. Subtotal de corrida e estações, com Roxzone e transições ainda não informadas. ${extraNote}`,
        stations: rows
      }
    };
  }

  if (team.format === 'doubles') {
    const split = share => [{ userId: members[0].userId, share }, { userId: members[1].userId, share: round(100 - share) }];
    const equal = HYROX_TEAM_STATIONS.map(() => split(50));
    const affinities = HYROX_TEAM_STATIONS.map(key => {
      const a = members[0].performance.stationSeconds[key], b = members[1].performance.stationSeconds[key];
      // Inverse full-station times: faster athlete gets more work, with each
      // person retaining 25–75%. This is an intentionally bounded heuristic.
      return split(round(Math.max(25, Math.min(75, 100 * b / (a + b)))));
    });
    const running = 'Corridas juntas pelo maior ritmo em segundos/km dos dois participantes. O modelo não aplica desconto ou correção por fadiga.';
    return {
      plans: [
        buildPlan('Divisão equilibrada 50/50', equal, false, `Cada estação é dividida igualmente. ${running}`),
        buildPlan('Afinidades por estação', affinities, false, `Percentuais proporcionais ao inverso dos tempos individuais, limitados a 25–75%. ${running}`)
      ], warnings
    };
  }

  // Each of four members completes two entire 1 km + station blocks. At eight
  // stations, all balanced allocations fit comfortably in a small DFS search.
  const costs = HYROX_TEAM_STATIONS.map(key => members.map(member => member.performance.runPaceSec + member.performance.stationSeconds[key]));
  const alternating = HYROX_TEAM_STATIONS.map((_, index) => index % 4);
  let best = alternating.slice();
  let bestCost = best.reduce((sum, memberIndex, index) => sum + costs[index][memberIndex], 0);
  const counts = [0, 0, 0, 0], current = [];
  function search(index, cost) {
    if (cost >= bestCost) return;
    if (index === HYROX_TEAM_STATIONS.length) { bestCost = cost; best = current.slice(); return; }
    for (let memberIndex = 0; memberIndex < 4; memberIndex++) {
      if (counts[memberIndex] === 2) continue;
      counts[memberIndex]++; current[index] = memberIndex;
      search(index + 1, cost + costs[index][memberIndex]);
      counts[memberIndex]--;
    }
  }
  search(0, 0);
  const allocations = assignment => assignment.map(memberIndex => [{ userId: members[memberIndex].userId, share: 100 }]);
  const running = 'Cada pessoa faz exatamente dois blocos completos de corrida de 1 km mais estação. O subtotal usa seu ritmo individual; o ritmo exibido no plano é a média dos quatro participantes.';
  return {
    plans: [
      buildPlan('Quarteto em rodízio', allocations(alternating), true, running),
      buildPlan('Quarteto por afinidades', allocations(best), true, `Menor subtotal matemático entre as distribuições com dois blocos por pessoa, sem modelo de fadiga. ${running}`)
    ], warnings
  };
}

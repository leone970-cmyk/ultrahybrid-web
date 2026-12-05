# Equipes HYROX — contrato e operação

Backend para duplas (`doubles`, duas pessoas) e quartetos (`relay`, quatro pessoas). Os participantes veem resumos esportivos e estratégias salvas na equipe. Pessoas já vinculadas no aplicativo podem ser selecionadas sem código; os convites continuam disponíveis para participantes externos. O resumo pode ser escolhido pela própria pessoa ou sincronizado pelo seu treinador autorizado, com origem identificada e opção de desativação pelo titular. Nenhuma resposta inclui contatos, histórico completo, notas privadas ou dados de saúde.

## Correção v3 — todos os atletas do mesmo treinador

A seleção de participantes passa a incluir todos os cadastros esportivos vinculados ao mesmo treinador, mesmo quando não participam de um grupo de treino. Para um aluno, o novo escopo é `coach_roster_peers`: são retornados somente ID, nome e indicadores de participação/sincronização, sempre com `canSyncProfile: false`. O aluno pode selecionar a pessoa sem código, mas o resumo esportivo dela permanece pendente até uma autorização própria. O escopo do treinador continua sendo `coach_roster`.

A migração v3 acrescenta um guard de `coach_id` antes de ampliar a lista. Alunos não podem alterar o próprio vínculo para descobrir cadastros de outro treinador. O guard usa direitos do chamador, preserva administradores/serviço com privilégios PostgreSQL e treinadores autorizados, e não substitui o trigger `protect_training` existente. Salvamentos normais de resultados continuam sujeitos à validação original de versão e payload.

**Estado da correção:** aplicada como `include_all_coach_linked_hyrox_members`, versão real `20261205014747`. O banco confirmou o novo escopo, a coexistência dos dois triggers e a manutenção das permissões privadas. A consulta agregada de produção confirmou a cobertura dos demais cadastros vinculados ao treinador, mantendo zero autorização de sincronização automática entre colegas. Não foram adicionados ou removidos integrantes de equipes reais.

O botão geral **Atualizar** agora consulta a equipe e depois recarrega os atletas disponíveis, mesmo quando a quantidade de integrantes não muda. A interface mostra a quantidade de candidatos e continua retirando da seleção quem já está na equipe. A validação final passou em **223 testes, sem falhas ou skips**, incluindo os 64 testes backend, além da compilação dos quatro scripts inline.

A seção completa `-- BEGIN HYROX ROSTER V3 UPGRADE` até `-- END HYROX ROSTER V3 UPGRADE` permanece no arquivo para reprodução do upgrade. Não reaplicar a base, o trecho v2 ou o trecho v3 neste projeto. A função Edge v2 é compatível com o novo escopo e não precisou de alteração de código.

## Publicação confirmada — 04/12/2026

- Projeto Supabase: `yijsgmunsqlqnvbincsy`.
- Migração inicial aplicada: `add_hyrox_shared_teams`, versão real `20261204215910`.
- Upgrade aplicado: `add_hyrox_roster_profile_sync`, versão real `20261204230002`, confirmado no histórico do banco.
- Correção da lista aplicada: `include_all_coach_linked_hyrox_members`, versão real `20261205014747`.
- Edge Function `hyrox-teams`: publicada, estado `ACTIVE`, versão `2`, `verify_jwt: true`.
- Hash do bundle v2 publicado: `df1e3e36bc354f7b1d5cfcdd2631602bc0239473dd96467e8f2ee7a044e0fd66`.
- Interface, modelo e estilos presentes nos componentes e embutidos no `index.html` preparado para a publicação do frontend.

As três migrações acima já foram aplicadas neste projeto. Os trechos v2 e v3 são mantidos para reproduzir upgrades de instalações antigas sem recriar tabelas. A regra atual deste código é a v3 descrita primeiro neste documento; a restrição antiga a grupos de treino foi substituída pelo vínculo protegido com o treinador.

## Arquivos

- `supabase/schema/hyrox_teams.sql`: base e upgrade v2 já aplicados, seguidos pelo incremental v3 de proteção do vínculo e lista completa dos atletas do mesmo treinador.
- `supabase/functions/hyrox-teams/index.ts`: entrada da Edge Function.
- `supabase/functions/hyrox-teams/handler.mjs`: autenticação, CORS, limites e chamada da RPC com o JWT do usuário.
- `supabase/functions/hyrox-teams/validation.mjs`: validação dos contratos.
- `tests/hyrox-teams.test.mjs`: testes do handler e dos contratos.
- `tests/hyrox-teams-db.test.mjs`: testes de SQL/permissões em PostgreSQL local descartável, via PGlite.
- `tests/hyrox-team-roster-db.test.mjs`: testes locais de roster, proteção do vínculo, autorização da sincronização, opt-out e upgrades que preservam os dados existentes.
- `components/hyrox-team-model.js`: modelo puro de sugestões, embutido pelo frontend como função global.
- `tests/hyrox-team-model.test.cjs`: testes do modelo de sugestões e sua compatibilidade com o contrato do backend.
- `components/hyrox-teams-ui.js`: componentes `HyroxTeams` e `HyroxTeamPlanEditor`, conversão explícita do resultado selecionado para snapshot e chamada autenticada da Edge Function.
- `components/hyrox-teams.css`: estilos da interface de equipes.
- `scripts/embed-hyrox-teams.py`: incorporação do modelo, interface e estilos no `index.html` distribuído pelo aplicativo.
- `tests/hyrox-teams-ui.test.cjs`: testes de comportamento da interface, consentimento, isolamento de sessão, roster e edição de estratégias.

## Chamada

`POST /functions/v1/hyrox-teams`, com `Content-Type: application/json`, `Authorization: Bearer <token da sessão autenticada>` e a chave pública do projeto no cabeçalho `apikey` quando exigida pelo gateway.

A função verifica a sessão em `GET /auth/v1/user`. Depois chama `POST /rest/v1/rpc/hyrox_team_action`, transmitindo a mesma chave pública e o mesmo JWT. Nenhuma operação utiliza `service_role`. O corpo da RPC é `{ "p_input": <ação> }`.

O usuário efetivo é sempre `auth.uid()`. Um treinador que estiver visualizando o perfil de um aluno deve voltar ao próprio perfil antes de usar a interface de equipes; o backend não aceita um ID de aluno para criar, entrar ou compartilhar no lugar dele. Contas anônimas não participam.

### Ações

| Ação | Campos adicionais | Regra | Resposta |
|---|---|---|---|
| `list` | — | Somente equipes do usuário atual | `{ userId, teams }` |
| `create` | `name`, `format`, `displayName` | Cria equipe e participação própria, sem resumo | Detalhe |
| `join` | `code`, `displayName` | Aceita convite disponível com a própria identidade | Detalhe |
| `detail` | `teamId` | Participantes atuais | Detalhe |
| `roster` | `teamId` | Administrador; somente vínculos atuais autorizados | `{ userId, teamId, scope, candidates }` |
| `addMember` | `teamId`, `userId` | Administrador seleciona um candidato elegível; entrada sem código | Detalhe |
| `syncProfile` | `teamId`, `enabled`; `consent: true` para habilitar | Somente o próprio usuário autenticado | Detalhe |
| `invite` | `teamId` | Administrador, com vaga | `{ teamId, code, expiresAt }` |
| `revokeInvites` | `teamId` | Administrador | `{ teamId, revoked: true }` |
| `share` | `teamId`, `consent: true`, `performance` | Substitui apenas o próprio resumo compartilhado | Detalhe |
| `unshare` | `teamId` | Remove o próprio resumo e desativa sua sincronização automática nesta equipe | Detalhe |
| `plan` | `teamId`, `title`, `dataVersion`, `strategy`; `id` e `version` ao editar | Cria estratégia própria ou edita a própria versão | Detalhe |
| `deletePlan` | `teamId`, `id`, `version` | Autor da estratégia | Detalhe |
| `removeMember` | `teamId`, `userId` | Administrador; não pode remover a si mesmo por esta ação | Detalhe |
| `leave` | `teamId` | Retira a própria participação | `{ teamId, left: true }` |

`name`, `displayName` e `title` são textos de até 80 caracteres. IDs são UUIDs. Campos desconhecidos são rejeitados, inclusive numa chamada direta à RPC que ignore a Edge Function.

O convite é um código hexadecimal aleatório de 32 caracteres, válido por sete dias, consumido uma única vez. O banco armazena apenas SHA-256. A resposta de `invite` é a única oportunidade de copiar o código; não há envio de e-mail, mensagem ou busca de contato. Para três convidados no quarteto, gere três códigos. Novas pessoas aceitas passam a ver os resumos que os participantes decidiram compartilhar com a equipe.

### Resposta de listagem

```js
{
  userId: 'uuid autenticado',
  teams: [{
    id, name, format, capacity, ownerId, memberCount, dataVersion, updatedAt
  }]
}
```

### Resposta de detalhe

```js
{
  userId: 'uuid autenticado',
  team: {
    id, name, format, capacity, ownerId, dataVersion, createdAt, updatedAt,
    members: [{ userId, displayName, joinedAt, performance, sharedAt, sync }],
    plans: [{
      id, authorId, title, strategy, version, dataVersion, stale, createdAt, updatedAt
    }]
  }
}
```

Após criação ou aceite por código, `performance` e `sharedAt` ficam `null` até o próprio participante compartilhar ou habilitar a sincronização. A adição gerenciada por treinador pode preenchê-los automaticamente, respeitando a autorização e o opt-out descritos abaixo. O criador é o primeiro administrador. Ao sair, a administração passa ao participante restante que entrou primeiro, e todos os convites pendentes são revogados. Quando a última pessoa sai, a equipe é excluída. Sair ou ser removido também exclui o próprio resumo e as estratégias que essa pessoa criou. Outras estratégias ficam desatualizadas e podem conter referências ao antigo participante até serem revisadas. Se a conta do administrador for excluída diretamente no Auth, a equipe é excluída por cascata.

Ao remover um participante, o administrador também revoga todos os convites pendentes na mesma transação. Assim, a pessoa removida não recupera acesso com outro código copiado anteriormente. Um novo convite emitido depois da remoção pode autorizar uma nova entrada deliberada.

## Selecionar atletas existentes e sincronizar o resumo

Não existe diretório global. O servidor determina o vínculo atual a partir de `public.profiles` e `public.athlete_data`, sem modificar suas políticas. Grupos de treino são opcionais e não filtram a seleção HYROX:

- `coach_roster`: o administrador tem `profiles.role='coach'`; aparecem somente atletas cujo `athlete_data.coach_id` aponta atualmente para ele.
- `coach_roster_peers`: o administrador é aluno; aparecem todos os atletas com o mesmo `coach_id` atual, desde que esse perfil seja de um treinador. A v3 impede a autoatribuição de `coach_id` pelo aluno antes de habilitar esse escopo. Não é necessário pertencer ao mesmo grupo de treino.
- `none`: nenhum vínculo permite listar candidatos. Convites externos continuam disponíveis.

```js
// { action: 'roster', teamId }
{
  userId, teamId,
  scope: 'coach_roster', // 'coach_roster' | 'coach_roster_peers' | 'none'
  candidates: [{ userId, displayName, alreadyMember, canSyncProfile }]
}
```

`addMember` aceita somente `teamId` e o `userId` selecionado. O servidor revalida o vínculo, a lotação e o limite de equipes do alvo. O nome vem do cadastro existente; o cliente não envia um perfil, resumo ou identidade substituta. O treinador pode habilitar o resumo automático de um atleta sob sua gestão. Um atleta do mesmo treinador pode adicioná-lo sem código, mas não recebe acesso ao seu perfil privado: o resumo fica pendente até uma ação autorizada do titular. A autorização de compartilhar em outra equipe não é reutilizada.

Não há limite de cinco pessoas na lista. O backend retorna todos os candidatos elegíveis, inclusive os já adicionados com `alreadyMember: true`; a interface remove os já participantes do seletor. Ausência de tempos HYROX, payload esportivo vazio e opt-out não ocultam um cadastro elegível. O próprio usuário, contas anônimas, cadastros sem conta/registro esportivo e pessoas vinculadas a outro treinador não entram nesse seletor. Um treinador que tenha registro esportivo próprio no mesmo vínculo também pode aparecer como candidato para o aluno, sempre sem sincronização automática de seus dados.

Cada participante recebe metadados de origem, separados dos tempos:

```js
sync: {
  mode: 'coach', // 'manual' | 'self' | 'coach' | 'pending' | 'off'
  status: 'shared', // 'shared' | 'pending' | 'paused' | 'unavailable'
  managedBy: 'uuid do treinador ou null',
  managedByName: 'nome do treinador ou null',
  sourceVersion: 12, // versão de origem; null sem sincronização
  sourceKind: 'history', // 'history' | 'registered' | null
  recordId: 'id do resultado ou null'
}
```

A projeção automática escolhe o resultado individual válido mais recente de `payload.hyrox._history`, ignorando `excludeFromEstimate: true` e resultados coletivos. Sem essa referência, utiliza apenas os tempos esportivos registrados em `payload.hyrox`. Dados parciais permanecem parciais; não são inventados tempos ausentes. Sem fonte utilizável, o estado é `pending`. Sem perfil ou autorização atual, é `unavailable`.

A lista permitida contém média das oito corridas de 1 km quando completas, oito tempos de estação, categoria, evento/data/ID da fonte e total/penalidade conhecidos. Não copia recuperação, lesões, observações privadas, histórico Strava, contatos ou o restante do perfil. O campo `context` é sempre vazio na sincronização automática. A referência de tempos registrados usa `basis: 'manual'`, origem identificada e categoria desconhecida quando o cadastro não permite comprová-la.

`syncProfile({ teamId, enabled: true, consent: true })` habilita a fonte do próprio `auth.uid()`. Não aceita `userId` de terceiro. `enabled: false` ou `unshare` limpa o resumo e grava uma preferência privada por equipe; ela sobrevive à saída/remoção e reentrada. Um treinador não consegue reativar a sincronização contra essa preferência. Compartilhar manualmente também desativa a sincronização para não sobrescrever os dados escolhidos. Somente o titular pode habilitá-la novamente.

`detail` e as operações que devolvem o detalhe atualizam fontes já habilitadas. A sincronização gerenciada exige que o treinador continue administrador/participante da equipe e mantenha o vínculo atual com o atleta; se perder essa condição, o resumo gerenciado é retirado. Somente mudança material no resumo ou na participação altera `dataVersion`. Alterações privadas no perfil que deixam os tempos projetados iguais não alteram `dataVersion`, `updatedAt` da equipe ou `sharedAt`. Antes de salvar um plano, o servidor atualiza as fontes autorizadas e então verifica a versão, recusando `PT409` se o cliente trabalhou com uma referência anterior.

## Resumo compartilhado

```js
{
  schema: 1,
  basis: 'individual', // 'individual' | 'team' | 'manual'; obrigatório
  runPaceSec: 300,     // segundos por km; null se desconhecido
  stationSeconds: {
    ski: 240, sled_push: null, sled_pull: null, burpee: null,
    row: null, farmers: null, lunge: null, wallball: null
  },
  source: {
    kind: 'race',      // 'manual' | 'race'
    event: 'Nome do evento', date: '2025-11-01',
    category: 'Individual', sourceId: 'id opcional da prova'
  },
  officialTotalSec: 5400,
  penaltySec: 120,    // null significa desconhecida; 0 significa confirmada sem penalidade
  adjustedTotalSec: 5280, // calculado pelo servidor; valor recebido é ignorado
  context: 'Observação que escolhi compartilhar'
}
```

O ajuste é `officialTotalSec - penaltySec` apenas quando ambos são conhecidos. A penalidade precisa ser menor que o tempo oficial. O tempo oficial permanece preservado. Não se cria desconto automático por fadiga, ultramaratona anterior ou outra observação.

Um resultado de dupla/quarteto usa `basis: 'team'` e permanece identificado como coletivo. A interface deve usar apenas `individual` ou `manual` quando estimar capacidade individual ou distribuir esforço. A escolha manual é declarada pelo usuário; o backend não transforma uma declaração em resultado oficial verificado.

Estações desconhecidas e tempos ausentes retornam `null`. Não transformar ausência em zero. Um resumo manual é uma cópia explícita escolhida para a equipe e exige novo compartilhamento para mudar. Resumos com sincronização habilitada seguem as fontes e permissões descritas acima; o histórico completo nunca é transmitido à equipe.

Limites: ritmo entre 60 e 1.800 segundos/km; estação até 21.600 segundos; total/penalidade até 86.400 segundos; contexto até 500 caracteres; evento até 120; categoria até 80; ID de origem até 200. Números são JSON numéricos e arredondados a três casas. Contexto e observações aceitam quebras de linha. Renderizar todo texto como texto, nunca como HTML.

## Estratégias e alternativas

```js
{
  action: 'plan',
  teamId: 'uuid',
  title: 'Plano A',
  dataVersion: 5, // versão exata do detalhe usado para preparar o plano
  // id: 'uuid', version: 2, // necessários para editar uma estratégia existente
  strategy: {
    schema: 1, status: 'draft', // 'draft' | 'ready'
    targetSec: null,
    runPaceSec: 300,
    roxzoneSec: null,          // valor manual em segundos, se conhecido
    transitionSec: null,      // valor manual em segundos, se conhecido
    notes: 'Alternativa proposta pelo participante',
    stations: [{
      key: 'ski', targetSec: 240,
      allocations: [
        { userId: 'uuid do participante 1', share: 60 },
        { userId: 'uuid do participante 2', share: 40 }
      ]
    }]
  }
}
```

Cada participante pode criar alternativas próprias, e todos os membros veem essas alternativas. Somente o autor edita ou exclui sua estratégia. `version` evita sobrescrever mudanças de outro dispositivo. `dataVersion` evita salvar como atual um plano calculado antes de uma mudança de participante ou resumo.

Uma mudança no quadro de participantes ou em qualquer resumo incrementa `team.dataVersion`. Estratégias salvas antes disso retornam `stale: true`, mesmo que antes estivessem `ready`. A interface deve destacar a necessidade de revisão. Um erro HTTP 409 exige recarregar a equipe e revisar; não reaplicar automaticamente a mesma alteração com uma versão mais nova.

Regras validadas no banco, além da validação da Edge Function:

- Cada estação aparece no máximo uma vez; só os oito identificadores definidos no resumo são aceitos.
- Alocações só podem referenciar participantes atuais e não podem repetir a mesma pessoa numa estação.
- A distribuição de cada estação preenchida soma 100%, com tolerância numérica de 0,001.
- Duplas permitem percentuais por estação. O formato considera que as corridas são feitas em conjunto; os percentuais representam o trabalho nas estações.
- Quartetos exigem uma única pessoa com 100% em cada bloco preenchido de corrida mais estação. A estação não é fracionada entre quatro pessoas.
- `ready` exige a equipe completa (duas ou quatro pessoas), oito estações preenchidas e, no quarteto, exatamente dois blocos completos por participante.
- `draft` pode ser incompleto e permite começar antes que todos aceitem o convite. Uma alocação preenchida ainda precisa respeitar o formato.
- Metas numéricas são opcionais, inclusive para `ready`; o status confirma uma distribuição válida, não uma previsão de desempenho validada.

O backend persiste a meta total informada, sem inferir que ela contém Roxzone ou transições e sem somar esses tempos automaticamente. A interface deve explicar as parcelas utilizadas no cálculo. As observações têm até 1.000 caracteres. Metas de estações, Roxzone e transições têm limite de 21.600 segundos.

### Modelo de sugestões

`components/hyrox-team-model.js` declara a função global pura `hyroxTeamSuggestions(team)`, sem `export`. O modelo é embutido no script existente pelo processo de publicação do frontend. Não altera `team` nem acessa armazenamento, rede ou dados privados do aplicativo.

```js
const { plans, warnings } = hyroxTeamSuggestions({
  ...team,
  comparabilityConfirmed: true // checkbox da UI; não enviar nem persistir no SQL
});
// plans: [{ title, strategy, subtotalSec }]
// warnings: string[]
```

Sem confirmação explícita de categoria/cargas/distâncias, equipe completa, ritmo válido ou os oito tempos de cada pessoa, o modelo devolve `plans: []` com uma explicação. Somente snapshots `basis: 'individual'` ou `'manual'` são utilizáveis. Conflitos identificáveis Open × Pro ou masculino × feminino/misto são bloqueados mesmo com o checkbox. Categoria ausente/genérica pode ser usada com confirmação manual e um aviso; a UI deve mostrar a origem dos dados para essa decisão.

As duas sugestões de dupla são a divisão 50/50 e uma divisão por afinidade. Na segunda, o percentual de A é `100 × tempoB / (tempoA + tempoB)`, limitado a 25–75%. O tempo simulado da estação é a soma dos tempos integrais multiplicados pelas frações de trabalho. A corrida soma oito quilômetros no maior ritmo em segundos/km dos dois participantes. Essa aproximação proporcional não modela fadiga, recuperação, detalhes das trocas nem diferenças de técnica.

Para quartetos, o primeiro plano alterna os quatro participantes. O segundo busca todas as atribuições viáveis por DFS e escolhe o menor subtotal matemático, com exatamente dois blocos completos por pessoa. Cada bloco custa o ritmo individual para um quilômetro mais o tempo integral da estação. Nenhuma estação é dividida. Como todos fazem duas corridas, o tempo total de corrida é duas vezes a soma dos quatro ritmos, qualquer que seja a distribuição.

O modelo retorna `strategy.status: 'draft'` e mantém `targetSec`, `roxzoneSec` e `transitionSec` nulos. `subtotalSec` fica fora de `strategy`: é uma simulação de corrida mais estações, não um resultado previsto com parcelas desconhecidas preenchidas. Para relay, `strategy.runPaceSec` contém a média dos quatro ritmos para representar o subtotal agregado; as observações explicam que cada pessoa foi calculada pelo próprio ritmo. As sugestões não descontam penalidades de splits nem inventam ajustes por ultramaratona/fadiga. O frontend pode permitir revisão e preenchimento das parcelas antes de salvar uma meta total.

## Autorização e concorrência

As tabelas ficam em `hyrox_private`, com RLS habilitada e sem privilégios diretos para `anon` ou `authenticated`. A v2 acrescenta `profile_sync_preferences` às quatro tabelas originais. A função pública `hyrox_team_action` é `SECURITY INVOKER`; chama um único ponto de entrada privado `SECURITY DEFINER`, com `search_path=''`. Esse dispatcher verifica a identidade, conta existente não anônima, participação e autoria antes de cada operação. As regras v1 permanecem num helper privado sem execução pelos clientes. Todos os objetos usados são qualificados. Helpers privados não recebem `EXECUTE` dos clientes.

O trigger v3 `hyrox_protect_coach_assignment` executa a função privada `guard_coach_assignment` como `SECURITY INVOKER`, com `search_path=''`. Uma mudança de `coach_id` exige um treinador autenticado ou um papel PostgreSQL administrativo com `rolsuper`/`rolbypassrls`; alegar esse papel no JSON do JWT não altera o papel efetivo do banco. As políticas existentes continuam determinando quais linhas podem ser alteradas. O trigger original `protect_training` permanece intacto. Qualquer futuro writer privilegiado que altere vínculos deve validar a autorização no próprio endpoint, pois operações administrativas legítimas são preservadas.

Os limites de participantes e o consumo do convite são verificados e gravados na mesma transação, sob bloqueio da linha da equipe. Um bloqueio por usuário serializa criação/aceite para aplicar o limite de 12 equipes por conta. O limite é de dez estratégias por autor/equipe, dez convites por hora/equipe e até dez convites ativos. A Edge Function também limita rajadas a 40 solicitações/minuto/usuário por instância; essa limitação não é global e não substitui os limites do banco.

Na inclusão direta, os bloqueios de usuário do administrador e do alvo são adquiridos em ordem de UUID antes do bloqueio da equipe. A mesma ordem de usuário antes de equipe é preservada no aceite por código. Isso protege o limite de 12 equipes do alvo e evita inverter os bloqueios entre `join` e `addMember`.

Convites consumidos/revogados e códigos incorretos não revelam dados da equipe. O aceite repetido pelo mesmo participante que já consumiu um convite é idempotente enquanto ele continuar na equipe. Se o cliente perder a resposta de uma criação ou gravação, deve recarregar a lista/equipe antes de tentar de novo: um timeout não prova que o banco deixou de concluir a operação.

## Aplicação e configuração

1. A base, o primeiro upgrade e a correção da lista constam como `20261204215910_add_hyrox_shared_teams`, `20261204230002_add_hyrox_roster_profile_sync` e `20261205014747_include_all_coach_linked_hyrox_members`. Preservar esses registros. Em outro projeto ainda na v2, aplicar somente o trecho incremental v3 completo como uma nova migração, sem reaplicar os anteriores.
2. Os quatro arquivos de `supabase/functions/hyrox-teams` compõem a função `hyrox-teams` v2 já publicada. O gateway está configurado com `verify_jwt: true`; o handler também verifica a sessão diretamente com o serviço Auth.
3. Usar as variáveis padrão `SUPABASE_URL` e a chave pública: `SUPABASE_PUBLISHABLE_KEYS` quando disponível, com fallback para `SUPABASE_ANON_KEY`. Nenhum segredo de Apify ou chave de serviço é necessário para equipes.
4. CORS aceita `https://ultrahybrid.com.br`, `https://www.ultrahybrid.com.br` e `https://leone970-cmyk.github.io`. Se houver outro domínio autorizado, configurar `APP_URL` ou `APP_ORIGINS` (lista separada por vírgulas, somente HTTPS).
5. O frontend integra `HyroxTeams` nas áreas HYROX e Pace. Ao atualizar os componentes, usar `scripts/embed-hyrox-teams.py` e publicar o `index.html` resultante. A interface mostra consentimento, resumo compartilhado, código copiado, estratégia desatualizada e mensagens de sucesso/erro.

O SQL depende de `pgcrypto` em `extensions` e de `auth.users.is_anonymous`, ambos conferidos nos metadados do projeto de destino. A v3 acrescenta somente o guard de vínculo em `athlete_data` e substitui as funções privadas de roster/dispatcher; preserva os dados, as políticas, os grants e a validação existente dos salvamentos.

### Verificação após o upgrade v2

A checagem foi restrita a catálogos e metadados do banco, sem consulta a equipes, participantes, perfis ou resumos reais:

- Migração `20261204230002_add_hyrox_roster_profile_sync` confirmada no histórico.
- As cinco tabelas privadas, incluindo `profile_sync_preferences`, pertencem a `postgres`, têm RLS habilitada e não concedem acesso direto de leitura/escrita a `anon` ou `authenticated`.
- O wrapper público continua `SECURITY INVOKER`, com execução para `authenticated` e sem execução para `anon`.
- O dispatcher v2 é `SECURITY DEFINER`, tem `search_path=''` e contém as rotas `roster`, `syncProfile`, atualização das fontes e delegação às regras v1.
- `team_action_v1` e os demais helpers privados têm execução revogada para `anon` e `authenticated`. Somente o dispatcher atual é executável pelo cliente no schema privado.
- `anon` não tem `USAGE` de `hyrox_private`; todos os helpers e dispatchers usam `search_path` vazio.

Nenhuma seleção de atleta ou sincronização de um perfil real foi executada nessa verificação. O fluxo real deve ocorrer pela sessão autenticada e pela seleção explícita na interface.

### Verificação da base v1 após a migração

A checagem em produção foi somente de leitura, sem criação de equipes, convites, participantes, snapshots, estratégias ou usuários fictícios:

- As quatro tabelas `teams`, `members`, `invites` e `plans` existem em `hyrox_private`, pertencem a `postgres` e têm RLS habilitada.
- `anon` e `authenticated` não possuem privilégios diretos de `SELECT`, `INSERT`, `UPDATE` ou `DELETE` nessas tabelas.
- O wrapper público `hyrox_team_action(jsonb)` é `SECURITY INVOKER`; o dispatcher privado `team_action(jsonb)` é `SECURITY DEFINER`. Ambos usam `search_path=''` e permitem execução a `authenticated`, sem execução para `anon`.
- Os nove helpers privados não concedem execução aos clientes. `anon` não possui `USAGE` do schema privado.
- O trigger `hyrox_member_change` está habilitado.
- A chamada de leitura `list` à RPC sem identidade autenticada foi recusada com o código esperado `PT401`.

O `get_issues` retornou cobertura completa de segurança, desempenho e saúde, sem achado crítico. Os achados relacionados ao novo esquema são informativos e compatíveis com o desenho adotado:

| Verificação | Resultado e decisão |
|---|---|
| [RLS sem política](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy) | Quatro tabelas privadas. Intencional: clientes não têm grants diretos; autorização e operações passam pelo dispatcher verificado. |
| [Índices ainda sem uso](https://supabase.com/docs/guides/database/database-linter?lint=0005_unused_index) | Sete índices do esquema recém-criado. Mantidos para filtros, limites, autoria e chaves estrangeiras; não removê-los com base na ausência inicial de tráfego. |

Também permanecem achados em objetos preexistentes, fora desta migração: [proteção contra senhas vazadas desabilitada](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection), [expiração longa de OTP](https://supabase.com/docs/guides/platform/going-into-prod#security), [13 políticas com chamadas Auth por linha](https://supabase.com/docs/guides/database/database-linter?lint=0003_auth_rls_initplan) e [sete chaves estrangeiras sem índice de cobertura](https://supabase.com/docs/guides/database/database-linter?lint=0001_unindexed_foreign_keys). Nenhum desses objetos ou ajustes foi alterado nesta checagem.

## Verificação local

Sem dependências extras:

```sh
node --test tests/hyrox-teams.test.mjs
node --test tests/hyrox-team-model.test.cjs
node --test tests/hyrox-teams-ui.test.cjs
```

Para executar o SQL real numa instância local e descartável de PostgreSQL, instalar a dependência de teste fora da aplicação:

```sh
npm install --prefix /tmp/hyrox-db-test --no-save --ignore-scripts @electric-sql/pglite@0.6.1
HYROX_PGLITE_ROOT=/tmp/hyrox-db-test/node_modules/@electric-sql/pglite node --test tests/hyrox-teams-db.test.mjs
HYROX_PGLITE_ROOT=/tmp/hyrox-db-test/node_modules/@electric-sql/pglite node --test tests/hyrox-team-roster-db.test.mjs
```

São 19 testes de handler/validação e 19 casos de SQL/permissões dentro de uma suíte (20 entradas no contador do Node). Os testes de SQL criam `auth.users` fictícios somente no PostgreSQL local em memória; nunca se conectam ao Supabase. Conferem permissões efetivas, isolamento, consentimento, hashes/consumo/expiração/revogação de convites, lotação, escrita por autoria, conflitos de versão, dados coletivos, relay, saída e cascatas de exclusão. O SQL foi executado nesse ambiente antes da aplicação da migração real.

O modelo tem mais dez testes: confirmação/completude, bloqueio de resultados coletivos, categorias incompatíveis, divisão 50/50, pesos por afinidade e limites, dois blocos por pessoa, ótimo conhecido de relay, subtotal sem parcelas inventadas, imutabilidade dos dados e validação dos planos pelo backend.

A suíte de interface cobre perfil próprio e carregamento sob demanda, bloqueio de operações duplicadas/respostas tardias, consentimento renovado após mudanças, natureza coletiva dos resultados, CAS original, limpeza ao trocar conta, edição de alocações/tempos desconhecidos, recusa de tempos inválidos, roster e sincronização própria. Os testes de UI são mantidos junto aos componentes do frontend.

A suíte de roster atual tem 25 entradas passantes: 22 casos de vínculo/sincronização dentro de uma suíte e dois testes independentes de upgrade. Verifica a inclusão de alunos sem grupo, seleção revalidada, ausência de diretório global, whitelist esportiva, referências excluídas/coletivas ignoradas, fallback registrado, pendência de peers, opt-out persistente, perdas de vínculo, limites do alvo, ausência de mudanças materiais por notas/saúde e CAS antes do salvamento. Também comprova que aluno não altera vínculo, ID ou papel por UPDATE/INSERT/UPSERT, que alegar `service_role` no JWT não concede o papel real do banco e que administradores/serviço legítimos continuam funcionando. O `protect_training` original é reproduzido literalmente nas fixtures locais: salvamentos normais funcionam, versões inválidas e mudanças indevidas de treino continuam recusadas.

Os testes de upgrade criam somente dados fictícios locais. Um parte da v1; outro parte da v2 e aplica apenas o trecho incremental v3. Confirmam preservação dos participantes, preferências, convites, `dataVersion`, `updatedAt`, `sharedAt`, resumos, conteúdo/versões/estado dos planos, RLS, grants e trigger original. Handler e duas suítes de banco totalizam **64 entradas passantes**, sem falhas ou skips; essa contagem não inclui modelo, UI ou demais testes HYROX/Strava.

PGlite opera numa única conexão. Os testes comprovam as regras transacionais e de autorização, mas não simulam duas sessões concorrentes do PostgreSQL de produção. A proteção de concorrência depende dos bloqueios explícitos revisados no SQL. Nenhum teste escreve fixtures ou cria usuários no projeto real.

Referências técnicas: [funções PostgreSQL no Supabase](https://supabase.com/docs/guides/database/functions), [RLS](https://supabase.com/docs/guides/database/postgres/row-level-security) e [códigos HTTP personalizados do PostgREST](https://docs.postgrest.org/en/stable/references/errors.html#raise-errors-with-http-status-codes).

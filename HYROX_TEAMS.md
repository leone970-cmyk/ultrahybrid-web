# Equipes HYROX — contrato e operação

Backend para duplas (`doubles`, duas pessoas) e quartetos (`relay`, quatro pessoas). Cada pessoa participa com a própria conta e escolhe o resumo de desempenho que deseja compartilhar. Os participantes veem os resumos compartilhados e as estratégias salvas na equipe. A criação ou o aceite não consulta nem copia `athlete_data`, contatos, histórico completo ou dados de saúde.

## Estado da publicação — 04/12/2026

- Projeto Supabase: `yijsgmunsqlqnvbincsy`.
- Migração aplicada: `add_hyrox_shared_teams`, versão real `20261204215910`, confirmada no histórico do banco.
- Edge Function `hyrox-teams`: publicada, estado `ACTIVE`, versão `1`.
- Hash do bundle publicado: `3942e6b6940bcd37731134050e18bece4e0446fce3fea07734afc98ee20b40ea`.
- Interface, modelo e estilos presentes nos componentes e embutidos no `index.html` preparado para a publicação do frontend.

O SQL deste repositório é a fonte da migração já aplicada. Não reaplicar esse arquivo de criação como se o esquema ainda não existisse; evoluções devem usar novas migrações.

## Arquivos

- `supabase/schema/hyrox_teams.sql`: fonte da migração `add_hyrox_shared_teams`, já aplicada no projeto.
- `supabase/functions/hyrox-teams/index.ts`: entrada da Edge Function.
- `supabase/functions/hyrox-teams/handler.mjs`: autenticação, CORS, limites e chamada da RPC com o JWT do usuário.
- `supabase/functions/hyrox-teams/validation.mjs`: validação dos contratos.
- `tests/hyrox-teams.test.mjs`: testes do handler e dos contratos.
- `tests/hyrox-teams-db.test.mjs`: testes de SQL/permissões em PostgreSQL local descartável, via PGlite.
- `components/hyrox-team-model.js`: modelo puro de sugestões, embutido pelo frontend como função global.
- `tests/hyrox-team-model.test.cjs`: testes do modelo de sugestões e sua compatibilidade com o contrato do backend.
- `components/hyrox-teams-ui.js`: componentes `HyroxTeams` e `HyroxTeamPlanEditor`, conversão explícita do resultado selecionado para snapshot e chamada autenticada da Edge Function.
- `components/hyrox-teams.css`: estilos da interface de equipes.
- `scripts/embed-hyrox-teams.py`: incorporação do modelo, interface e estilos no `index.html` distribuído pelo aplicativo.
- `tests/hyrox-teams-ui.test.cjs`: nove testes de comportamento da interface, consentimento, isolamento de sessão e edição de estratégias.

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
| `invite` | `teamId` | Administrador, com vaga | `{ teamId, code, expiresAt }` |
| `revokeInvites` | `teamId` | Administrador | `{ teamId, revoked: true }` |
| `share` | `teamId`, `consent: true`, `performance` | Substitui apenas o próprio resumo compartilhado | Detalhe |
| `unshare` | `teamId` | Remove o próprio resumo imediatamente | Detalhe |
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
    members: [{ userId, displayName, joinedAt, performance, sharedAt }],
    plans: [{
      id, authorId, title, strategy, version, dataVersion, stale, createdAt, updatedAt
    }]
  }
}
```

`performance` e `sharedAt` são `null` até o participante compartilhar. O criador é o primeiro administrador. Ao sair, a administração passa ao participante restante que entrou primeiro, e todos os convites pendentes são revogados. Quando a última pessoa sai, a equipe é excluída. Sair ou ser removido também exclui o próprio resumo e as estratégias que essa pessoa criou. Outras estratégias ficam desatualizadas e podem conter referências ao antigo participante até serem revisadas. Se a conta do administrador for excluída diretamente no Auth, a equipe é excluída por cascata.

Ao remover um participante, o administrador também revoga todos os convites pendentes na mesma transação. Assim, a pessoa removida não recupera acesso com outro código copiado anteriormente. Um novo convite emitido depois da remoção pode autorizar uma nova entrada deliberada.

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

Estações desconhecidas e tempos ausentes retornam `null`. Não transformar ausência em zero. O resumo é uma cópia explícita escolhida para a equipe, sem sincronização automática do histórico pessoal. Mudanças posteriores no histórico precisam ser compartilhadas novamente.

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

As quatro tabelas ficam em `hyrox_private`, com RLS habilitada e sem privilégios diretos para `anon` ou `authenticated`. A função pública `hyrox_team_action` é `SECURITY INVOKER`; chama um único dispatcher privado `SECURITY DEFINER`, com `search_path=''`. Esse dispatcher verifica a identidade, conta existente não anônima, participação e autoria antes de cada operação. Todos os objetos usados são qualificados. Helpers privados não recebem `EXECUTE` dos clientes.

Os limites de participantes e o consumo do convite são verificados e gravados na mesma transação, sob bloqueio da linha da equipe. Um bloqueio por usuário serializa criação/aceite para aplicar o limite de 12 equipes por conta. O limite é de dez estratégias por autor/equipe, dez convites por hora/equipe e até dez convites ativos. A Edge Function também limita rajadas a 40 solicitações/minuto/usuário por instância; essa limitação não é global e não substitui os limites do banco.

Convites consumidos/revogados e códigos incorretos não revelam dados da equipe. O aceite repetido pelo mesmo participante que já consumiu um convite é idempotente enquanto ele continuar na equipe. Se o cliente perder a resposta de uma criação ou gravação, deve recarregar a lista/equipe antes de tentar de novo: um timeout não prova que o banco deixou de concluir a operação.

## Aplicação e configuração

1. A migração já consta no banco como `20261204215910_add_hyrox_shared_teams`. Manter esse registro real e criar uma nova migração para qualquer evolução de esquema.
2. Os quatro arquivos de `supabase/functions/hyrox-teams` compõem a função `hyrox-teams` já publicada. O handler faz autenticação própria com o serviço Auth; se o gateway usar `verify_jwt: false`, essa verificação interna continua obrigatória.
3. Usar as variáveis padrão `SUPABASE_URL` e a chave pública: `SUPABASE_PUBLISHABLE_KEYS` quando disponível, com fallback para `SUPABASE_ANON_KEY`. Nenhum segredo de Apify ou chave de serviço é necessário para equipes.
4. CORS aceita `https://ultrahybrid.com.br`, `https://www.ultrahybrid.com.br` e `https://leone970-cmyk.github.io`. Se houver outro domínio autorizado, configurar `APP_URL` ou `APP_ORIGINS` (lista separada por vírgulas, somente HTTPS).
5. O frontend integra `HyroxTeams` nas áreas HYROX e Pace. Ao atualizar os componentes, usar `scripts/embed-hyrox-teams.py` e publicar o `index.html` resultante. A interface mostra consentimento, resumo compartilhado, código copiado, estratégia desatualizada e mensagens de sucesso/erro.

O SQL depende de `pgcrypto` em `extensions` e de `auth.users.is_anonymous`, ambos conferidos nos metadados do projeto de destino. A implementação não altera tabelas ou políticas existentes do aplicativo.

### Verificação após a migração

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
```

São 17 testes de handler/validação e 19 casos de SQL/permissões dentro de uma suíte (20 entradas no contador do Node). Os testes de SQL criam `auth.users` fictícios somente no PostgreSQL local em memória; nunca se conectam ao Supabase. Conferem permissões efetivas, isolamento, consentimento, hashes/consumo/expiração/revogação de convites, lotação, escrita por autoria, conflitos de versão, dados coletivos, relay, saída e cascatas de exclusão. O SQL foi executado nesse ambiente antes da aplicação da migração real.

O modelo tem mais dez testes: confirmação/completude, bloqueio de resultados coletivos, categorias incompatíveis, divisão 50/50, pesos por afinidade e limites, dois blocos por pessoa, ótimo conhecido de relay, subtotal sem parcelas inventadas, imutabilidade dos dados e validação dos planos pelo backend. Backend e modelo totalizam 47 entradas de testes passantes, contando a suíte de banco.

A suíte de interface acrescenta nove casos presentes na versão de publicação: perfil próprio e carregamento sob demanda; bloqueio de operações duplicadas e respostas tardias de outra conta; consentimento explícito e renovação após mudanças manuais; preservação da natureza coletiva do resultado; CAS original durante edição; limpeza de formulário ao trocar conta; renovação de consentimento após mudança no resultado selecionado; edição de alocações com tempos desconhecidos nulos; e recusa de tempos inválidos antes de salvar. O conjunto de equipes contém 56 entradas de testes, incluindo a suíte de banco. Essa contagem é específica de equipes, sem somar os demais testes HYROX/Strava do aplicativo.

PGlite opera numa única conexão. Os testes comprovam as regras transacionais e de autorização, mas não simulam duas sessões concorrentes do PostgreSQL de produção. A proteção de concorrência depende dos bloqueios explícitos revisados no SQL. Nenhum teste escreve fixtures ou cria usuários no projeto real.

Referências técnicas: [funções PostgreSQL no Supabase](https://supabase.com/docs/guides/database/functions), [RLS](https://supabase.com/docs/guides/database/postgres/row-level-security) e [códigos HTTP personalizados do PostgREST](https://docs.postgrest.org/en/stable/references/errors.html#raise-errors-with-http-status-codes).

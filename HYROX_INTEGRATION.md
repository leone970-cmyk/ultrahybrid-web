# Integração de resultados HYROX

## O que foi implementado

### Consultar outras pessoas

A seção **Consultar atletas HYROX**, acima do importador, permite procurar qualquer nome público ou colar o link individual oficial em `results.hyrox.com`. A pessoa pesquisada não precisa ter conta no UltraHybrid nem fazer parte de uma equipe do aplicativo. A cobertura continua sendo a dos perfis e resultados publicados no HYRESULT, com os limites da busca descritos abaixo; a consulta não garante encontrar toda participação oficial.

A lista identifica participantes, evento, divisão, data publicada e tempo final. **Ver tempos** abre o detalhe público com total oficial, colocações, faixa etária, oito corridas, oito estações, Roxzone e penalidades quando informados. Campos ausentes são exibidos como não informados. Nas provas coletivas, a interface identifica que os tempos pertencem à equipe.

Esse componente tem somente ações de leitura (`status`, `search`, `detail`). Não recebe callbacks de salvamento ou navegação para o histórico, não cria um registro de importação, não anexa recuperação/Strava e não envia dados para equipes. Mesmo que a identidade da prova já exista no histórico, **Ver tempos** busca o detalhe público selecionado. O formulário para importar uma prova própria continua em uma seção separada.

Uma comparação opcional usa uma prova já existente no histórico da mesma categoria. Ela lê os tempos sem modificar nenhum dos resultados. A diferença é **tempo do atleta consultado − tempo da referência do histórico**; ausência de uma das parciais não gera diferença, e zero publicado é preservado. A tabela usa o total oficial, enquanto o total sem penalidades verificadas aparece separado para análise. Divisão, percurso e condições podem variar entre as provas.

As respostas são descartadas após troca de sessão/perfil ou desmontagem do componente. O campo começa vazio, a busca é explícita e não há salvamento automático de consultas. O frontend reutiliza o backend `hyrox-results` v6, sem nova migração ou função de escrita.

### Importar uma prova própria

O formulário **Importar resultado da HYROX** preenche o nome do perfil e busca automaticamente ao abrir a seção, depois de verificar a conexão. Também permite pesquisar outro nome ou colar o link individual oficial. A pessoa escolhe a prova, confere os tempos e salva no histórico. Resultados já salvos podem ser abertos diretamente. A leitura de texto colado continua disponível. Há confirmação visível durante a busca, após a leitura e depois que o salvamento termina; erros preservam o rascunho para nova tentativa.

A função Supabase `hyrox-results` autentica a sessão e oferece estes caminhos:

- **Link oficial:** consulta pública direta no HYRESULT, com o identificador da página oficial. Confere temporada, evento e resultado antes de aceitar os dados. Aceita tanto `/season-8/` quanto `/season-8/index.php`, incluindo os parâmetros extras de navegação. Esse caminho funciona sem uma coleta Apify.
- **Nome, fonte Automática:** lê a pesquisa pública do HYRESULT e os perfis publicados que correspondem ao nome. Não exige coleta Apify. Confere nome e vínculo do atleta a cada resultado; ao abrir a seleção, deriva o link oficial da identidade publicada e confere a prova. Homônimos permanecem para escolha explícita.
- **Apify, opção avançada:** procura em uma coleta existente do ator `maximedupre/hyrox-race-results` (ID `h6rO9Y744eNYMv0WT`). A adaptação segue o contrato público do build `2.0.1`. Essa opção continua limitada aos dados coletados na conta.

As consultas são somente de leitura: não iniciam coletas pagas nem criam assinaturas. O usuário salva o resultado pelo fluxo de histórico do aplicativo. A leitura do HYRESULT usa origem fixa, não executa JavaScript da página e não encaminha credenciais do usuário ou do Apify.

O tempo oficial, a penalidade confirmada e o tempo sem penalidades para análise são campos separados. O desconto não é aplicado novamente aos splits e não modifica a classificação. Recuperação e atividades anteriores são descritas em [HYROX_RECOVERY.md](HYROX_RECOVERY.md); equipes, em [HYROX_TEAMS.md](HYROX_TEAMS.md).

## Ativação no Supabase

No projeto `yijsgmunsqlqnvbincsy`, configure os segredos de Edge Functions:

| Segredo | Necessidade | Valor |
| --- | --- | --- |
| `APIFY_TOKEN` | Para a opção Apify | Token da conta Apify que contém a coleta. Nunca colocar em `config.js`, no HTML, em commits ou no chat. Também serve como fallback do segredo de assinatura das referências. |
| `HYROX_REFERENCE_SECRET` | Recomendado; obrigatório para leitura direta se não houver `APIFY_TOKEN` | Segredo estável, somente no servidor, para assinar a seleção de resultados. Não é enviado às fontes consultadas. |
| `APIFY_HYROX_DATASET_ID` | Opcional | ID de uma coleta específica desse ator, contendo resultados HYROX. Se ausente, a função consulta a última execução `SUCCEEDED` desse ator na conta conectada. |
| `APIFY_HYROX_MAX_SCAN` | Opcional | Máximo de linhas lidas em uma busca; padrão 5.000, intervalo 100–20.000. Não é teto de cobrança de uma execução. |
| `APP_ORIGINS` | Opcional | Origens HTTPS adicionais, separadas por vírgula. Os domínios atuais do UltraHybrid já são aceitos. |

Para o primeiro teste, prefira uma coleta fixa com token de leitura:

1. No Apify, abra **Storage → Datasets** e identifique a coleta da prova. Ela precisa conter resultados detalhados do ator HYROX, incluindo o atleta procurado.
2. Em **Settings → API & Integrations → Personal API tokens → Create a new token**, use a descrição `UltraHybrid`.
3. Ative **Limit token permissions** e conceda **Read** especificamente àquela coleta. Nesse modo, o app não precisa de permissão de escrita nem de execução de atores.
4. Copie o token na criação, quando seu valor completo é exibido, e salve diretamente em **Supabase → Edge Functions → Secrets**, com o nome `APIFY_TOKEN`.
5. Salve também `APIFY_HYROX_DATASET_ID` com o identificador da coleta escolhida. Esse campo é necessário quando o token está limitado a um dataset; o modo automático de última execução precisa de acesso adicional às execuções.

O endereço `/v2/users/<nome>` contém dados públicos de usuário e não substitui o token. A criação do token também não executa o ator nem produz dados.

Dê um nome à coleta que será mantida para consultas. A documentação atual do Apify informa que datasets sem nome expiram por padrão após sete dias; datasets nomeados são preservados. As configurações de retenção da conta continuam relevantes.

As variáveis automáticas `SUPABASE_URL` e `SUPABASE_PUBLISHABLE_KEYS` (ou `SUPABASE_ANON_KEY`) são usadas para validar a sessão. Esta integração não usa chave de serviço para consultar ou gravar atletas.

O deployment deve manter `verify_jwt: true`. O corpo da função também valida o usuário no serviço de autenticação antes de consultar qualquer resultado.

Uma resposta `401` ou `403` do serviço de autenticação recusa a sessão. Falhas temporárias, incluindo `429` e `503`, retornam indisponibilidade `503`, sem informar erroneamente que a sessão expirou e sem consultar o Apify.

## Preparar a coleta Apify

O ator não recebe nome, URL individual ou ID de atleta como filtro de entrada. Recebe temporada, nome exato do evento e formato da corrida. Depois da execução, o UltraHybrid procura o nome ou a identidade oficial dentro das linhas coletadas.

Use `detailLevel: "detailed"` para obter as oito corridas e oito estações quando publicadas. As entradas atuais do ator são `seasons`, `events`, `raceFormats`, `genders`, `raceDays`, `ageGroups`, `standings`, `detailLevel`, `includeNonFinishers` e `maxItems`. `ageGroups` limita apenas Youngstars; não serve para escolher faixa etária adulta.

Temporadas usam os números da fonte: `"7"` = 24/25; `"8"` = 25/26; `"9"` = 26/27. Não informar ano civil em `seasons`. Copie os nomes de eventos e dias exatamente como publicados no portal. O schema antigo indexado com `divisions` e anos civis não corresponde ao build verificado.

O preço anunciado e retornado pela API de metadados em 04/12/2026 é **US$ 0,0009 por entrada salva**, equivalente a US$ 0,90 por mil. Consulte o painel de cobrança antes de executar. Um `maxItems` baixo pode encerrar a coleta antes de alcançar o atleta procurado. Uma futura execução pela API deve combinar limite de linhas com `maxTotalChargeUsd`, além de timeout e build fixo; esta versão não inicia execuções.

## Dados e validação

- A identidade para reconhecer uma prova já importada é a combinação temporada + código da corrida + código do resultado. O nome do atleta sozinho não é uma identidade.
- A classificação é preservada dentro da divisão publicada. Não são calculadas posições, número de atletas ou parceiros.
- Total, Roxzone, corridas, estações, penalidades e bônus são campos separados. Tempos ausentes e data ausente permanecem vazios para conferência; não se inventa um total ou uma Roxzone pela diferença.
- DNF, desclassificação e resultados sem situação conhecida não podem ser importados como provas concluídas.
- A referência de seleção é assinada, vinculada ao usuário autenticado e expira em uma hora. O cliente não pode selecionar um dataset arbitrário.
- A busca pública informa que cobre os perfis encontrados, e a busca Apify informa que cobre a coleta disponível. Uma ausência não é apresentada como prova de inexistência do resultado oficial.
- A paginação conserva entradas vazias (`skipEmpty=false`), para que a linha selecionada continue correspondendo ao detalhe consultado.

## API do aplicativo

Todas as ações usam `POST /functions/v1/hyrox-results` com sessão Supabase válida:

| Ação | Entrada | Saída |
| --- | --- | --- |
| `status` | `{action:"status"}` | Fontes disponíveis e configuração, sem segredos. |
| `search` | `{action:"search",provider:"auto",name:"Leone William"}` ou `url` oficial | Lista limitada de correspondências e referências assinadas. |
| `detail` | `{action:"detail",provider:"apify",reference:"..."}` ou `provider:"hyresult"` com sua referência | Rascunho para a conferência no aplicativo. |

Não há ação de execução paga. A busca inicial do perfil ocorre ao abrir a seção; ela não salva uma prova sem conferência e não executa continuamente com o app fechado. Para nomes, a fonte automática usa HYRESULT. Apify permanece acessível em **Opções da busca**.

O fluxo por nome faz no máximo seis GETs públicos (pesquisa e até cinco perfis), retorna até 30 resultados e tem orçamento global de 24 segundos. Cada GET tem limite de 12 segundos e 2 MB. Não deduz URLs de perfil a partir do nome: usa somente endereços publicados. Nenhuma página recebe tokens do app. A referência de seleção continua assinada e vinculada à sessão. Resultados de perfil são resumos; os splits são conferidos na página individual do resultado.

## Verificação e limites

Execute os testes locais com:

```sh
node --test tests/hyrox-normalize.test.mjs tests/hyrox-handler.test.mjs tests/hyrox-import.test.cjs
```

Para a consulta independente e sua separação do histórico:

```sh
node --test tests/hyrox-lookup.test.cjs tests/hyrox-import.test.cjs
```

Os 12 testes da consulta usam histórico congelado e callbacks que falham caso haja tentativa de salvar ou abrir o registro local. Cobrem campos ausentes, zero publicado, comparação, cliques repetidos, URLs e troca de sessão/perfil, inclusive a troca de conta com a mesma chave de perfil.

Os testes usam respostas controladas para verificar tempos, campos ausentes, autenticação, CORS, referências, seleção, duplicados e falhas. Eles não são uma execução real do ator. Somente a opção Apify depende de uma coleta da prova. Os dois caminhos exigem sessão válida do aplicativo. Não inserir resultados de teste no histórico real.

Além dos testes, o adaptador direto foi executado contra os resultados públicos de São Paulo 2026 e Rio de Janeiro 2025. O teste de São Paulo incluiu exatamente o endereço longo com `index.php` enviado pelo atleta. A Edge Function `hyrox-results` foi publicada como versão 5 em 04/12/2026; o reparo do caminho consta no commit `325853a6ac4ce61b5182d4d57e3f08034fd76020`.

A busca pública por nome foi publicada na **versão 6** em 04/12/2026. O teste real de “Leone William” encontrou as três provas do perfil, e a seleção de Rio preservou total oficial 1:10:47, penalidade 3:00 e tempo de análise 1:07:47. Os testes de UI também verificam consulta automática uma vez, troca de perfil durante a requisição e navegação para um resultado já salvo.

Limites: o HYRESULT é uma fonte independente; disponibilidade e formato público podem mudar. A função recusa identidade ambígua ou dados malformados e mantém o fluxo de texto para conferência. A busca por nome não é uma varredura de todas as provas: cobre os perfis publicados encontrados na consulta, com limites explícitos. A opção Apify cobre somente sua coleta.

## Outras fontes avaliadas

- **mika:timing:** anuncia APIs configuradas para prestadores externos. Acesso específico aos resultados HYROX para o UltraHybrid ainda não confirmado; nenhum contato foi enviado.
- **RoxAPI:** documenta busca por nome, detalhe e parciais com Bearer token. É independente da HYROX e anuncia planos mensais. O contrato completo OpenAPI de parciais não pôde ser lido neste ambiente, então não foi criado um adaptador com campos presumidos. Não está ativada nesta versão.
- **Zepp:** a documentação HYROX está identificada como “Upcoming”; não foi tratada como serviço disponível.

## Fontes verificadas

- https://apify.com/maximedupre/hyrox-race-results
- https://api.apify.com/v2/acts/h6rO9Y744eNYMv0WT
- https://api.apify.com/v2/actor-builds/50vTZ3i5ioIqdM9pn
- https://docs.apify.com/api/v2/actors-runs-post
- https://docs.apify.com/api/v2/dataset-items-get
- https://docs.apify.com/integrations/api
- https://docs.apify.com/account/collaboration/list-of-permissions
- https://docs.apify.com/storage/dataset
- https://supabase.com/docs/guides/functions/secrets
- https://supabase.com/docs/guides/functions/auth-headers
- https://www.mikatiming.com/services/timing-result-service/result-service
- https://roxapi.dev/llms.txt
- https://devopen.zepp.com/docs/data-apis/hyrox-race-api

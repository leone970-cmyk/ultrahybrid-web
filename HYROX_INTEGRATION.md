# Integração de resultados HYROX

## O que foi implementado

O formulário **Importar resultado oficial da HYROX**, em Métricas Ultra, permite buscar por nome ou pelo link individual oficial, escolher a prova, conferir os tempos e salvar no histórico. A leitura de texto colado continua disponível.

A função Supabase `hyrox-results` autentica a sessão do aplicativo e consulta uma coleta existente do ator Apify `maximedupre/hyrox-race-results` (ID `h6rO9Y744eNYMv0WT`). A adaptação segue o contrato público do build `2.0.1`.

Esta versão executa somente leituras da API Apify. Ela **não inicia coletas**, não cria assinaturas e não altera o banco de dados. O usuário salva o resultado pelo fluxo de histórico já existente no aplicativo.

## Ativação no Supabase

No projeto `yijsgmunsqlqnvbincsy`, configure os segredos de Edge Functions:

| Segredo | Necessidade | Valor |
| --- | --- | --- |
| `APIFY_TOKEN` | Obrigatório | Token da conta Apify que contém a coleta. Nunca colocar em `config.js`, no HTML, em commits ou no chat. |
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
- A busca informa que cobre a coleta disponível. Uma ausência não é apresentada como prova de inexistência do resultado oficial.
- A paginação conserva entradas vazias (`skipEmpty=false`), para que a linha selecionada continue correspondendo ao detalhe consultado.

## API do aplicativo

Todas as ações usam `POST /functions/v1/hyrox-results` com sessão Supabase válida:

| Ação | Entrada | Saída |
| --- | --- | --- |
| `status` | `{action:"status"}` | Fontes disponíveis e configuração, sem segredos. |
| `search` | `{action:"search",provider:"auto",name:"Leone William"}` ou `url` oficial | Lista limitada de correspondências e referências assinadas. |
| `detail` | `{action:"detail",provider:"apify",reference:"..."}` | Rascunho para a conferência no aplicativo. |

Não há ação de execução paga nem sincronização periódica nesta versão.

## Verificação e limites

Execute os testes locais com:

```sh
node --test tests/hyrox-normalize.test.mjs tests/hyrox-handler.test.mjs tests/hyrox-import.test.cjs
```

Os testes usam respostas controladas para verificar tempos, campos ausentes, autenticação, CORS, referências, seleção, duplicados e falhas. Eles não são uma execução real do ator. O teste completo com o nome de Leone depende de token configurado, coleta da prova e sessão válida do aplicativo. Não inserir resultados de teste no histórico real.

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

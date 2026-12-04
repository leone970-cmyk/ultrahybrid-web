# Contexto automático de atividades e confiança

## Comportamento no aplicativo

Ao abrir HYROX ou Pace no próprio perfil, `HyroxRecoverySync` consulta automaticamente o Strava para as seis provas mais recentes do histórico que ainda não tenham contexto atualizado. Cada consulta cobre os 28 dias completos anteriores à prova. São consideradas todas as modalidades retornadas, incluindo musculação, workout, corrida, ciclismo e remo. A janela organiza os dados; não representa uma recomendação de tempo de recuperação.

O resultado é um resumo por modalidade dos últimos sete e 28 dias. Ele fica no campo `trainingContext` da prova, com origem, data da consulta e cobertura parcial explícita. Uma consulta válida tem cache de 24 horas no histórico. Consultas simultâneas da mesma conta e data compartilham a mesma requisição por até dois minutos. Ao abrir um resultado específico, o contexto também é atualizado automaticamente quando necessário. O botão de atualização manual continua disponível.

A atualização ocorre enquanto a tela correspondente está aberta. Não há um processo em segundo plano executando quando o aplicativo está fechado. A conexão Strava precisa estar autorizada e o histórico precisa estar disponível para a integração. Falhas não viram uma contagem de zero nem um diagnóstico de descanso.

## O que entra na confiança

`estimateRace(...).confidenceRecovery` descreve o contexto das referências efetivamente utilizadas, separadamente da confiança geral do modelo. Pode indicar recuperação relatada como insuficiente, parcial, suficiente ou contexto incerto. A quantidade de treinos e o tempo em movimento, isoladamente, não classificam recuperação fisiológica.

Relatos do atleta ficam identificados como `recoveryReport`, com fonte, data e indicação de relato retrospectivo. O campo `recoveryMin` registra apenas um intervalo entre provas; não comprova recuperação. Uma atividade pode ser vinculada opcionalmente para detalhar a observação, mas isso não é requisito para a busca automática.

Nenhum relato, intervalo ou contagem de atividades gera desconto automático em segundos, bônus por fadiga ou percentual de correção da previsão. Foram removidos os percentuais fixos de recuperação antes usados em corridas, estações e referências de treinamento. A faixa do modelo é ilustrativa: não é um intervalo estatístico calibrado com cobertura garantida.

O atleta pode excluir explicitamente uma prova das referências. O registro continua no histórico, mas deixa de entrar na estimativa, calibração, população de referência, backtest e referências do timer. Alterações relevantes invalidam as previsões salvas por versão do modelo, identidade dos dados e população. Callbacks atrasados não reintroduzem uma população antiga.

## Limites dos dados de atividade

- A consulta atual retorna no máximo 200 atividades; atingir o limite gera aviso de possível truncamento.
- Dias sem registros não demonstram que o atleta descansou. Atividades privadas ou fora da cobertura disponível podem estar ausentes.
- `duration` do contrato Strava atual representa tempo em movimento. Ele não é convertido em duração total da sessão, horário de término ou horas de descanso.
- Uma atividade sem distância, como um workout, continua sendo válida para o resumo.
- Nenhum tempo, intensidade ou frequência cardíaca ausente é inventado.
- O resumo pertence à conta autenticada. Ao visualizar outro atleta, as atividades do treinador não entram na análise desse atleta. Respostas atrasadas após troca de conta ou perfil são descartadas.

## Esforço percebido opcional

Quando o atleta informa explicitamente esforço de 0 a 10 e duração total da sessão em minutos, o aplicativo pode registrar `esforço × minutos` como carga percebida em unidades arbitrárias. Os campos permanecem opcionais e identificados como relato posterior. Tempo em movimento do Strava não preenche automaticamente os minutos da sessão.

Esse registro não é um índice de recuperação e não estima dias de descanso ou minutos perdidos no HYROX.

## Garmin

O caminho disponível para atividades é Garmin Connect → Strava → UltraHybrid. Depois da autorização entre Garmin e Strava e da conexão Strava no aplicativo, as atividades disponíveis seguem a atualização automática descrita acima. A área Ferramentas inclui um guia de conexão e mantém a importação de arquivos Garmin em FIT, TCX, GPX, ZIP e CSV.

A conexão nativa Garmin não está ativada. Sono, HRV e Body Battery não são anunciados como sincronizados pelo caminho Strava. Para um aplicativo com vários usuários, o caminho oficial é cadastrar o UltraHybrid no Garmin Connect Developer Program Business e configurar as credenciais, entrega de dados e autorização de cada usuário conforme o contrato concedido. O acesso Starter publicado não inclui histórico; não prometer retroatividade automática. A API Personal é para os próprios dados, não substitui o cadastro Business de um aplicativo comercial com vários usuários.

## Evidências e interpretação

- [Foster et al., 2001](https://pubmed.ncbi.nlm.nih.gov/11708692/): método de carga por esforço percebido da sessão e duração. Fundamenta o registro opcional de carga; não fornece correção universal de desempenho.
- [Morán-Navarro et al., 2017](https://pubmed.ncbi.nlm.nih.gov/28965198/): a recuperação após musculação variou conforme o protocolo, incluindo séries até a falha. Sustenta considerar workouts e musculação, sem impor um número fixo de horas para todos.
- [Millet et al., 2011](https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0017059): acompanhamento de recuperação neuromuscular após ultramaratona de montanha em uma amostra específica. Não convertemos seus resultados em um fator percentual para HYROX.
- [Hoffman et al., 2017](https://pubmed.ncbi.nlm.nih.gov/27167683/): indicadores subjetivos e desempenho não se recuperaram necessariamente no mesmo ritmo após 161 km. Não é uma regra individual de recuperação.
- [Garmin e Strava — instruções oficiais](https://support.strava.com/pt/articles/15401903-garmin-e-strava).
- [Garmin Connect Developer Program](https://developer.garmin.com/gc-developer-program/overview/) e [limites da API Personal](https://developer.garmin.com/gc-developer-program/personal/personal-faq/).

## Implementação e verificação

O código fonte editável está em `components/hyrox-recovery-context.js`. Execute `python scripts/embed-hyrox-teams.py` após modificá-lo para atualizar o bundle do `index.html`. O estimador existente e suas guardas permanecem no script principal.

Os testes de contexto cobrem janela de calendário, modalidades sem distância, ausência de inferências sobre pausas, sessão percebida opcional, coalescência de consultas, atualização automática, cache e troca de conta. Os testes de estimativa cobrem preservação dos segundos, exclusões e invalidação de caches. `tests/hyrox-activity-ownership.test.cjs` cobre o isolamento entre o atleta e o treinador.

Esses testes não comprovam que uma atividade específica já foi sincronizada na conta real. A identificação de uma ultramaratona exige que ela seja retornada pela conexão do próprio atleta ou que ele forneça seu link/arquivo. Relatos permanecem identificados como relatos até essa verificação.

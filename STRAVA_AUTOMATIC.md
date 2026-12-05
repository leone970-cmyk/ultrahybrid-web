# Recebimento automático do Strava

O fluxo novo recebe notificações do Strava mesmo com o aplicativo fechado. Uma fila persistente consulta a atividade e mantém uma cópia temporária para consulta do próprio atleta. A tela **Relógio e Strava** mostra o estado real do serviço e essa lista separada.

Esse fluxo cobre atividades criadas, alteradas ou excluídas após a ativação da assinatura. Não promete recuperar o histórico completo. O código existente de sincronização ao abrir o app e de importação manual permanece independente.

## Limite de uso dos dados

O cache novo tem `source: "strava_api"` e `displayOnly: true`. Ele não entra em `actsAll`, `athlete_data`, estimativas HYROX, calibração, IA nem no painel de outro usuário. A lista do navegador existe somente em memória e elimina itens vencidos.

Essa separação atende ao limite do fluxo implementado; não constitui uma revisão de conformidade dos fluxos legados. Antes de ampliar o uso da API, conferir a [política oficial do Strava](https://www.strava.com/legal/api_policy), especialmente as regras de exibição, análises, IA e retenção. Integração automática para alimentar análises com outra fonte exige implementação e autorização próprias dessa fonte.

## Ativação

1. Aplicar `supabase/schema/automatic_strava_sync.sql` como migração. Ela cria apenas tabelas e funções de transporte; `enabled` começa em `false`.
2. Publicar `athlete-integrations` com `index.ts`, `race-metadata.mjs` e `background-sync.mjs`. A função mantém autenticação própria: sessão para ações do usuário, segredo específico para o worker e segredo/assinatura para o webhook. O callback OAuth continua funcionando sem JWT de navegador.
3. Aplicar `supabase/schema/automatic_strava_schedule.sql`. O agendamento executa a limpeza de dados vencidos mesmo enquanto o transporte estiver desativado.
4. Definir `integration_sync_config.endpoint` com a URL HTTPS da função no mesmo projeto e ativar `enabled`. Os segredos são gerados no banco e nunca devem ser copiados para arquivos, respostas, navegador ou comandos do cron.
5. Conferir `registration_state`, `last_tick_at` e `last_tick_summary`. `active` confirma a assinatura; um recebimento real é confirmado somente depois de um evento e de `last_success_at` na conexão.

O worker usa as credenciais de ambiente já existentes: `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET`, `SUPABASE_URL`, chaves de servidor e a configuração de criptografia já usada pelos tokens. Não é necessário pedir ao atleta para enviar arquivos nem refazer a autorização somente para habilitar notificações de uma conexão válida.

Conexões antigas são identificadas pelo servidor em lotes pequenos. Se outra assinatura já estiver cadastrada no Strava, o serviço marca `conflict` e preserva essa assinatura. Nunca a substitui automaticamente.

## Operação e recuperação

- O cron executa a cada minuto. A confirmação do webhook ocorre somente depois do registro durável do evento.
- Eventos repetidos são deduplicados; entregas fora de ordem não restauram uma atividade excluída.
- Cada trabalho tem uma concessão temporária de execução. Um processo interrompido é retomado por outra execução, e a concessão antiga não pode gravar resultados.
- Renovação de token usa exclusão mútua e atualização condicional. Uma renovação em andamento não recria uma conexão revogada nem sobrescreve uma autorização nova.
- Revogação remove tokens e, em cascata, conexão, fila, cache e concessões. Reconexão inicia uma geração nova.
- Respostas de limite do Strava pausam novas consultas e reagendam trabalhos. Não são tratadas como ausência de treino.
- O cache e os eventos vencem em sete dias. O banco e a tela impedem leitura após o prazo; o agendamento remove as linhas vencidas.
- Para pausar o transporte, definir apenas `enabled=false`. A limpeza periódica continua ativa.

Consultas operacionais devem selecionar somente campos de estado e contagens. Não consultar ou imprimir credenciais, segredos do callback, corpo de atividades ou dados de localização para diagnosticar o serviço.

O callback registrado usa `/athlete-integrations/strava-webhook/<segredo>`, sem parâmetros de consulta. O Strava acrescenta `?hub.*` na confirmação inicial; um callback que já contivesse `?` produzia uma consulta inválida. O roteamento aceita os caminhos externo e interno do gateway, preservando a validação do segredo, da assinatura e do dono do evento.

## Histórico de estimativas

A alteração de interface também corrige o histórico que descartava toda segunda previsão de uma modalidade no mesmo dia. Capturas novas registram hora, versão, parcelas e chaves das entradas, preservando revisões significativas. Elas não alimentam a fórmula. Registros antigos incompletos são identificados como tal; a tela não inventa a causa de uma alteração.

## Validação local

```bash
node --test tests/strava-background.test.mjs tests/strava-adapter.test.mjs tests/strava-automatic-ui.test.cjs tests/hyrox-estimate-history.test.cjs
```

A suíte de PostgreSQL usa dados sintéticos com PGlite 0.6.1 instalado fora do repositório:

```bash
HYROX_PGLITE_ROOT=/caminho/temporario/node_modules/@electric-sql/pglite node --test tests/strava-background-db.test.mjs
```

Testes locais demonstram regras de autenticação, isolamento, deduplicação, expiração e concorrência simulada. Não substituem a confirmação operacional da assinatura nem um recebimento real após a implantação.

## Implantação conferida em 5 de dezembro de 2026

As duas migrações foram aplicadas e `athlete-integrations` foi publicada na versão 12. O Strava confirmou a criação da assinatura com HTTP 201; o estado passou a `active`. O cron está habilitado e as conexões preexistentes foram identificadas pelo servidor. No momento dessa conferência ainda não havia evento de atividade processado: a entrega de um treino real permanece uma verificação posterior, sem necessidade de fabricar ou modificar uma atividade do atleta.

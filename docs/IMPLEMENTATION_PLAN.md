# DOMÍNIO FINANCEIRO — Plano de Implementação

13 fases sequenciais. Cada fase só é concluída com `lint`, `typecheck`,
`test` e `build` passando, status registrado aqui (✅/⚠️ com pendências
reais — nunca esconder incompletudes). **Execução contínua autorizada pelo
proprietário em 2026-07-12: as fases seguem uma a uma, com aviso de
conclusão ao fim de cada uma, sem novo pedido de autorização.**

Status geral: ✅ Fases 1–13 concluídas. Pendências reais de cada fase
listadas no registro abaixo — itens que dependem de ambiente (projeto
Supabase real, chave OpenAI, Storage, provedor de e-mail) estão marcados
e entram na configuração de deploy (DEPLOYMENT.md).

---

## Fase 1 — Fundação

**Depende de:** — (planejamento aprovado)

Escopo: scaffold Next.js (App Router, TS estrito) + Tailwind + shadcn/ui +
Lucide + tema claro/escuro persistente (tokens da identidade visual);
ESLint/Prettier/Vitest/Playwright configurados; estrutura de pastas do
CLAUDE.md; projeto Supabase + clientes (`server`, `browser`, middleware);
Auth completo (cadastro, login, confirmação de e-mail, recuperação,
redefinição, logout); proteção de rotas; layout base responsivo (menu
lateral desktop, navegação inferior mobile) com páginas placeholder
explícitas ("em construção" — sem dados falsos).

Aceite: usuário cria conta, confirma e-mail, entra, recupera senha, navega
pelo shell autenticado nos 3 tamanhos de tela, alterna tema com persistência;
rotas privadas bloqueadas sem sessão; 4 comandos de validação verdes.

## Fase 2 — Espaços e acessos

**Depende de:** 1

Escopo: migrations de profiles, workspaces, workspace_members,
workspace_invitations, role_permissions, user_preferences,
workspace_settings, audit_logs; funções `app.is_member/is_owner/
has_permission`; RLS completa; `bootstrap_workspace` (perfil → workspace →
owner → categorias padrão → configurações → preferências → conta opcional →
onboarding); fluxo de convite (token hash, validade, aceite com/sem conta,
estados) e revogação imediata; página Membros; auditoria ativa.

Aceite: os 10 testes de segurança de `SECURITY.md` §9 (itens 1–6) passando
contra Postgres real; convite ponta-a-ponta; revogação bloqueia na hora.

## Fase 3 — Categorias e contas

**Depende de:** 2

Escopo: financial_accounts (CRUD, arquivar, cores/ícones), categories/
subcategories (16 padrão via seed, personalizadas, reordenação, arquivamento
sem apagar lançamentos), payment_methods; view `account_balances`.

Aceite: CRUD completo com RLS; arquivar categoria preserva vínculos; seeds
idempotentes.

## Fase 4 — Transações (núcleo)

**Depende de:** 3

Escopo: transactions + transaction_series + transaction_installments +
payment_instructions (mascaramento + cópia Pix/boleto/dados); áreas Receitas
(4 classes, bruto/descontos/líquido) e Despesas (hierarquia visual, ações:
pagar, parcial, adiar, sem demanda, duplicar, excluir c/ confirmação);
recorrências e parcelamentos (materialização idempotente, edição só
esta/próximas/série, antecipação, cancelamento futuro); status + job diário
de atrasos; views `monthly_cashflow` e `income_statement`.

Aceite: testes unitários de receita líquida, parcelas (soma = total),
recorrência, parcial, "sem demanda", proteção de dados de pagamento;
planejado nunca sobrescrito.

## Fase 5 — Investimentos

**Depende de:** 4

Escopo: investments + investment_contributions (aporte = transação
sincronizada 1:1); grupos padrão; reserva de emergência (meta manual ou
calculada); metas de aporte básicas.

Aceite: aporte reduz conta, aumenta investimento, não conta como despesa;
reserva calcula alvo/percentual/recomendação; sem dupla contabilização.

## Fase 6 — Financiamentos e Dívidas

**Depende de:** 4

Escopo: liabilities + liability_payments; finalidade obrigatória
(`purpose_classification`); página Financiamentos (consumo) e página Dívidas;
pagamento atualiza saldo/pago/parcelas/passivos; metas de quitação +
simulação de antecipação.

Aceite: pagamento de dívida não altera valor do bem; só consumo próprio
entra nos 20%; progresso e vencimentos corretos.

## Fase 7 — Patrimônio

**Depende de:** 6

Escopo: assets + asset_valuations + net_worth_snapshots; eventos; venda com
preservação de histórico; `net_worth_current`; snapshot mensal (cron) +
manual; página Patrimônio com evolução.

Aceite: bruto/passivos/líquido corretos com % de propriedade e dívida
vinculada; snapshots idempotentes; histórico nunca reconstruído do valor
atual.

## Fase 8 — Metas e Planejamento

**Depende de:** 5, 6, 7

Escopo: motor central de metas (12 tipos, ritmo, marcos derivados, direção
maximize/minimize); página Planejamento consolidada com filtros; alertas de
meta.

Aceite: fórmulas de ritmo (CALCULATIONS §7) testadas; sem duplicação por
marco; status corretos nos limites.

## Fase 9 — Negócios e Projetos

**Depende de:** 7

Escopo: business_projects + stages + documents + members + project_assets;
custos/receitas/aportes via transactions com project_id; presets de custo
(construção, veículos); `project_financials`; página com detalhe por projeto.

Aceite: margem/ROI corretos; anti-dupla-contabilização testada; ativos e
dívidas de projeto integram patrimônio/passivos.

## Fase 10 — Nylo

**Depende de:** 8 (lê tudo), 9

Escopo: chat com streaming + histórico + sugestões; 18 ferramentas
(AI_NYLO §3); Structured Outputs para gráficos/relatórios/rascunhos; fluxo
rascunho→confirmação; permissões, isolamento, rate limiting, auditoria,
custos; mercado educativo com disclaimers; configurações da Nylo.

Aceite: testes de AI_NYLO §8; nenhuma escrita sem confirmação; isolamento
comprovado.

## Fase 11 — Dashboard

**Depende de:** 8 (mínimo); enriquecido por 9–10

Escopo: cards de resumo, filtros de período, gráficos (entradas×saídas,
previsto×realizado, evolução, distribuição, rosca 50/20/30), vencimentos,
patrimônio, projetos, metas, alertas (22 regras, `recompute_alerts`),
insights/pergunta rápida da Nylo, botão de privacidade.

Aceite: regra do 100% e igualdades do 50/20/30 respeitadas em todos os
componentes; dashboard consome só agregações do banco.

## Fase 12 — Relatórios

**Depende de:** 11

Escopo: relatórios (mensal, anual, personalizado, por área, 50/20/30,
previsto×realizado); filtros/ordenação; cards+tabela+gráficos; CSV;
impressão; resumo descritivo da Nylo.

Aceite: números batem com o Dashboard (mesmas views); CSV íntegro.

## Fase 13 — Qualidade e entrega

**Depende de:** 12

Escopo: varredura de responsividade e acessibilidade (labels, teclado,
contraste, foco, redução de movimento, resumo textual de gráficos); suíte
E2E completa (17 fluxos de PROJECT_SPEC/testes); revisão de segurança
(10 casos); performance (índices, paginação, carregamento progressivo);
documentação final; checklist de deploy (DEPLOYMENT.md).

Aceite: os 33 critérios de aceite do projeto verificados um a um.

---

## Registro de conclusão

| fase                         | status | concluído em | pendências reais                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------- | ------ | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Planejamento                 | ✅     | 2026-07-11   | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 1 — Fundação                 | ✅     | 2026-07-11   | (a) E2E de fluxo completo de autenticação (cadastro→confirmação→login, redefinição real) exigem projeto Supabase configurado — cobertos por smoke tests agora e por suíte completa nas Fases 2/13; (b) tema persiste via next-themes/localStorage — persistência em `user_preferences` entra na Fase 2; (c) e-mails do Supabase ainda com templates padrão (traduzir no setup do projeto, ver DEPLOYMENT.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 2 — Espaços e acessos        | ✅     | 2026-07-12   | (a) Convite entregue por link copiável gerado pelo owner (token exibido uma única vez; hash sha256 no banco) — envio automático por e-mail fica para quando um provedor de e-mail for configurado (DEPLOYMENT.md); (b) testes RLS (12 casos, itens 1–6 de SECURITY.md §9) rodam contra PostgreSQL 16 real via `npm run test:rls` com shim do schema auth idêntico ao Supabase — reexecutar contra Supabase local no CI quando disponível; (c) tema segue no dispositivo (next-themes); espelhar em `user_preferences.theme` quando houver ganho real; (d) preferências avançadas do espaço (início do mês, tolerância, categorias essenciais) têm colunas prontas e UI nas fases dos módulos que as usam.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 3 — Categorias e contas      | ✅     | 2026-07-12   | (a) Saldo calculado das contas (view `account_balances` sobre transações) chega na Fase 4 — a página de Contas exibe hoje o saldo inicial, rotulado como tal; (b) rota `/contas` e `/categorias` adicionadas ao menu secundário (a lista de rotas da especificação não previa página própria de contas — decisão documentada); (c) gestão de contas é exclusiva do proprietário (contas não fazem parte do catálogo de 10 permissões concedíveis da especificação); (d) categorias de receita não têm padrão semeado — o usuário cria as suas (16 padrões da especificação são de despesa); (e) UI de payment_methods (cartões salvos) entra na Fase 4 junto com dados de pagamento.                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 4 — Transações (núcleo)      | ✅     | 2026-07-12   | (a) Edição de séries com escopo "só esta / esta e as próximas / toda a série" tem a base pronta no banco (função idempotente + chave única preserva realizadas); a UI de edição de série entra junto com Financiamentos (Fase 6), onde parcelas são o caso dominante; (b) recorrência "personalizada" (intervalo em dias) suportada no banco, ainda sem UI; (c) job diário de atrasos (`mark_overdue_transactions`) pronto e restrito a service_role — agendamento via cron da Vercel na Fase 13 (DEPLOYMENT.md); (d) detalhamento de descontos REALIZADOS de receita suportado pela action, UI usa valor líquido no recebimento; (e) recorrências geram 12 meses à frente na criação — extensão automática do horizonte entra no cron diário.                                                                                                                                                                                                                                                                                                                                                                               |
| 5 — Investimentos            | ✅     | 2026-07-12   | (a) Rentabilidade automática não é calculada — o saldo cresce por aportes; atualização de valor de mercado entra com avaliações de ativos (Fase 7, `asset_valuations`); (b) resgates saem como transferência/ajuste manual por enquanto — natureza dedicada de resgate pode ser adicionada se houver demanda real; (c) metas de aporte completas (ritmo/marcos) entram no motor central da Fase 8 — hoje há meta de valor com barra de progresso.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 6 — Financiamentos e Dívidas | ✅     | 2026-07-12   | (a) Amortização simples: saldo = original − pago (juros embutidos no valor total/parcelas — documentado); tabela Price/SAC com separação juros×principal tem colunas prontas (`interest_type`, `principal/interest_amount` em liability_payments) e cálculo pode ser adicionado sem migração; (b) simulação de antecipação usa parcela fixa + extra (sem recálculo de juros) — coerente com (a); (c) metas de quitação completas (valor alvo/data/ritmo) entram no motor central da Fase 8; (d) vínculo de dívida a bem (`asset_id`) ativa na Fase 7 com a tabela assets.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 7 — Patrimônio               | ✅     | 2026-07-12   | (a) Snapshot mensal automático (`create_monthly_snapshots`, service_role) pronto no banco — agendamento via cron da Vercel na Fase 13 (DEPLOYMENT.md); botão manual disponível na página; (b) gráfico de evolução patrimonial (Recharts) entra no Dashboard (Fase 11) — a página exibe a série em tabela; (c) cotação automática de bens (FIPE/imóveis) fora do escopo: avaliações são manuais com fonte registrada, por decisão da especificação (Nylo não inventa cotações); (d) `project_id` em assets ativa na Fase 9 com business_projects.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 8 — Metas e Planejamento     | ✅     | 2026-07-12   | (a) Meta tipo `project` fica com valor 0 até a Fase 9 ligar `project_financials` — o tipo existe no enum e o formulário o oculta até lá; (b) coluna `status` de metas não é armazenada: sempre derivada por `goal_progress` (fonte única, sem risco de divergência) — desvio documentado de DATABASE.md; (c) alertas de meta aparecem como status/badges na página; alertas persistentes (`alerts` + `recompute_alerts`, 22 regras) e `category_limits` entram na Fase 11 como especificado; (d) definição precisa de "meses" (índice de calendário) registrada em CALCULATIONS.md §7; (e) edição completa de meta (nome/prazo/alvo) pela UI fica para quando houver demanda — hoje há criar, arquivar e atualizar progresso manual (só `custom`).                                                                                                                                                                                                                                                                                                                                                                           |
| 9 — Negócios e Projetos      | ✅     | 2026-07-12   | (a) Upload de documentos/fotos depende do bucket do Supabase Storage configurado no deploy — tabela `project_documents` pronta com RLS, UI de upload entra com o Storage (DEPLOYMENT.md); (b) `project_members` criada com RLS; gestão fina por projeto (responsáveis por etapa) fica para demanda real — hoje o acesso é o do workspace; (c) vínculo de ativos a projetos usa `assets.project_id` (a associativa `project_assets` foi descartada — decisão em DATABASE.md §8); (d) venda de ativo de projeto via `sell_asset` entra no caixa como `asset_sale` pessoal — receita de venda DO PROJETO deve ser lançada como receita do projeto (documentado na UI); (e) meta tipo `project` ligada ao resultado líquido via `project_financials`.                                                                                                                                                                                                                                                                                                                                                                            |
| 10 — Nylo                    | ✅     | 2026-07-12   | (a) Funciona apenas com `OPENAI_API_KEY` configurada — sem chave, a página declara indisponibilidade honestamente (sem mock) e a API responde 503; teste ponta-a-ponta com o modelo real só no deploy; (b) 19 ferramentas (18 da tabela AI_NYLO §3 + `consultar_cotacoes` do §6, que declara ausência de provedor — `MarketDataProvider` plugável por env); (c) rascunho→confirmação implementado com endpoint normal fora do loop da IA (`origin='nylo_draft'`, auditado); rascunho v1 cobre receita/despesa/financiamento/aporte/pagamento de dívida; (d) cron de expiração de conversas (`purge_expired_ai_conversations`) pronto — agendamento na Fase 13; (e) superfícies extras (botão flutuante, painel lateral, card no Dashboard) entram na Fase 11; feedback 👍/👎 tem tabela pronta, UI fica com as superfícies; (f) tom configurável (`nylo_prefs`) fica para a tela de configurações da Nylo (Fase 11/13).                                                                                                                                                                                                      |
| 11 — Dashboard               | ✅     | 2026-07-12   | (a) Motor de alertas cobre 21 regras recomputáveis + `nylo_insight` reservada (inserida pela Nylo em versão futura); recomputação manual pelo botão do painel — agendamento diário via cron entra na Fase 13; (b) `category_limits` criada com motor e testes; a UI de definição de limites por categoria entra na página Categorias quando priorizada (hoje só via banco); (c) filtros de período do Dashboard: navegação mensal (padrão do app) — visões anual/5/10/15 anos ficam para Relatórios (Fase 12); (d) card da Nylo leva ao chat (pergunta rápida inline embarca quando houver demanda); (e) botão de privacidade borra valores via CSS e persiste no dispositivo.                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 12 — Relatórios              | ✅     | 2026-07-12   | (a) Relatórios cobrem resumo do período, demonstrativo de receitas, despesas por categoria (ordenável), evolução mensal, resumo mês a mês e 50/20/30 — mesmas funções SQL do Dashboard (consistência testada: Σ meses = resumo do período); (b) CSV com BOM + `;` (Excel pt-BR) em dois formatos (categorias e mensal) via endpoint autenticado; (c) impressão via stylesheet dedicada (esconde a moldura do app); (d) resumo descritivo da Nylo pelo chat (ferramenta `gerar_relatorio` já disponível) — resumo inline na página quando a chave estiver configurada em produção; (e) relatórios por área adicional (investimentos/dívidas/patrimônio em tabela própria) podem ser adicionados sob demanda — as fontes SQL já existem.                                                                                                                                                                                                                                                                                                                                                                                       |
| 13 — Qualidade e entrega     | ✅     | 2026-07-12   | (a) Cron completo: `run_daily_maintenance` (atrasos + horizonte de recorrências + alertas de todos os workspaces + expiração de conversas) e `create_monthly_snapshots` corrigido — sob service_role gravava ZEROS; agora impersona o dono de cada workspace (bug pego por teste novo); endpoints `/api/cron/*` + `vercel.json` autenticados por `CRON_SECRET`; (b) middleware corrigido: rotas `/api` não são mais redirecionadas para /login (o redirect quebraria os crons da Vercel e devolvia HTML em vez de 401 — pego pelo E2E novo); (c) E2E ampliado de 10 para 54 execuções (proteção de TODAS as rotas privadas, APIs negando sem sessão, cron exigindo segredo, acessibilidade das páginas públicas: idioma, labels, teclado, erros anunciados); (d) fluxos E2E autenticados (17 fluxos completos) exigem projeto Supabase real — roteiro em SECURITY.md §9/PROJECT_SPEC, executar contra staging no go-live (checklist em DEPLOYMENT.md); (e) suítes finais: 43 unitários + 80 testes de banco real + 54 E2E; itens dependentes de ambiente (OpenAI, Storage, e-mail, staging) listados no checklist de deploy. |     |

## Melhorias pós-entrega (2026-11-29)

- Despesa pode ser criada já paga (em séries, vale para a 1ª ocorrência).
- No pagamento, o usuário escolhe quitar (mesmo abaixo do previsto) ou manter
  em aberto; quitar após parciais soma ao já pago.
- Relatórios incorporado ao Dashboard (abas Resumo, Relatórios, Patrimônio e
  metas); `/relatorios` redireciona. A API de CSV não mudou.
- Observação e subcategoria saíram da interface de despesas (e a gestão de
  subcategorias saiu de Categorias). Colunas e dados antigos permanecem no
  banco; editar uma despesa antiga remove o vínculo de subcategoria dela. Isto
  substitui o que PROJECT_SPEC descreve sobre subcategorias na interface.

Pendências reais: fluxos autenticados (criar já paga, quitar, abas do
Dashboard) não foram exercitados contra um Supabase real; quitar após parciais
usa duas escritas (se a segunda falhar, basta quitar de novo com valor 0).

- Lista de despesas compactada (duas linhas de texto por lançamento).
- Parciais sobrevivem a adiar/reativar (migração 0022; precisa ser aplicada
  no Supabase de produção, e corrige os registros já afetados).
- A rosca 50/20/30 citada em PROJECT_SPEC §6 e §12 virou barras com a marca
  do limite no Dashboard.
- 50/20/30 continua contando aportes em projetos (CALCULATIONS §4 ajustado e
  aviso no Dashboard).
- Contas, Categorias e Membros viraram abas de Configurações (rotas antigas
  redirecionam); "Contas" passou a "Contas e Cartões".
- Cartões de crédito em `payment_methods` (migração 0023), com dia de
  fechamento e de vencimento. Despesa no cartão recebe o vencimento da fatura;
  o tipo de conta "Cartão de crédito" não é mais oferecido para novas contas.
- Cartão com conta de saída padrão (usa a coluna `payment_methods.account_id`
  da migração 0003, sem migração nova): escolher o cartão na despesa preenche
  a conta.
- "Editar despesa inteira" (menu ⋮ de parcelas/recorrentes): refaz a série
  com novos dados, substituindo a antiga. Só vale para séries sem pagamento
  (reabrir as pagas antes). Migração 0024 (`remove_series_for_rebuild`),
  precisa ser aplicada no Supabase de produção antes do deploy.
- "Pagar fatura" em Despesas: quita de uma vez as despesas em aberto de um
  cartão no mês (parciais entram pelo restante). "Reabrir fatura" desfaz o
  lote inteiro. Sem migração.

Pendências reais: editar uma despesa não troca o cartão; não há tela de
fatura detalhada (só o resumo e o pagamento em lote); fluxo logado não testado.

## Auditoria geral (2026-12-12)

Acesso e segurança

- Membros eram tratados com o papel do proprietário: as consultas de espaço
  ativo não filtravam por usuário.
- Referências a registros de outro espaço são recusadas no banco; visões ficam
  somente leitura; funções de escrita não rodam sem sessão (migração 0025).
- Removido o endpoint de diagnóstico da Nylo; erros internos não vão mais para
  o cliente; CSV neutraliza fórmulas e exige `export_reports`; redirecionamento
  pós-login recusa endereços disfarçados.

Regras financeiras

- "Hoje" e "mês atual" usam America/Recife (antes UTC).
- Valor já pago não some mais ao cancelar ou marcar "sem demanda"; só
  lançamentos em aberto aceitam pagamento, edição e adiamento.
- Parcelas de dívidas passam a aparecer no cartão da dívida (antes não havia
  onde dar baixa); custos, aportes e receitas de projeto ganharam ações.
- Próximos pagamentos ignoram receitas e mostram o restante; adiar tira o
  atraso; séries no dia 31 não "escorregam" para o dia 28.
- Excluir investimento/projeto encerra a programação em aberto.
- Receita parcelada não aceita bruto/descontos (multiplicava o total).
- Edições reabrem com os valores atuais (investimento sobrescrevia o saldo).

Nylo e demais

- Rascunho confirmado não pode ser lançado duas vezes, respeita o espaço de
  origem e permite escolher a categoria; limite diário vale por usuário.
- Metas filtram categorias pelo tipo; aquisição sem investimento escolhido soma
  todos; alertas críticos aparecem primeiro; convite sobrevive ao cadastro.

Validação: lint, typecheck, 56 unitários, build, 94 testes de banco e 60 E2E.

Pendências reais:

- Migração 0025 aplicada no Supabase de produção em 2026-12-12.
- Fluxos logados não foram exercitados contra um Supabase real.
- Sem tela para editar/excluir dívida ou bem, nem para definir limites por
  categoria; `month_start_day` não é usado; patrimônio líquido não inclui o
  saldo das contas nem dos investimentos.
- Cadastro é público; o limite mensal da Nylo não é atômico.

## Dívida com juros e quitação antecipada (2026-12-12)

- Parcelas abatem do saldo só a parte sem juros; amortizações abatem inteiras
  (CALCULATIONS §5.3). O cadastro passa a pedir o valor sem juros.
- O pagamento avulso tem três tipos: parcela do mês (dívida sem cronograma),
  amortizar e quitar. Quitar (ou zerar o saldo) encerra as parcelas em aberto;
  desfazer a quitação as devolve.
- Migração 0026 (precisa ser aplicada no Supabase antes do deploy).
- Validação: lint, typecheck, 56 unitários, build, 100 testes de banco, 60 E2E.

Pendências reais: telas de dívida não foram exercitadas com login; amortização
reduz o prazo (não recalcula o valor das parcelas).

## IA como assistente financeiro (2026-12-13)

- Conector MCP em `/api/mcp` para Claude, ChatGPT e outras IAs, com login
  OAuth do Supabase, tela de autorização e tela **Conexões com IA**
  (desconectar e desfazer). Detalhes em `AI_CONNECTOR.md`.
- A Nylo passou a gravar direto, pelos mesmos comandos, com **Desfazer** na
  conversa (antes: rascunho + confirmação).
- Migração 0027: limites da IA no banco, histórico e desfazer. Precisa ser
  aplicada no Supabase **antes** do deploy.
- Validação: lint, typecheck, 65 unitários, build, 121 testes de banco,
  66 E2E.

Pendências reais:

- O fluxo completo com login real (registro da IA, autorização, comando pelo
  conector, comando pela Nylo e desfazer) **não foi testado**: roteiro em
  `AI_CONNECTOR.md` §8.
- Falta ligar o servidor OAuth 2.1 no Supabase.
- IA não cria nem edita investimentos, dívidas, bens, metas, projetos, contas,
  cartões e categorias, e não faz transferências.
- ChatGPT para contas pessoais exigiria publicação no diretório da OpenAI.
- WhatsApp descartado pelo proprietário.

## IA faz tudo o que a pessoa faz (2026-12-13)

- Novos comandos: cadastros (contas, cartões, categorias, dívidas,
  investimentos, reserva, bens, metas, projetos), arquivar/excluir, membros,
  perfil, alertas, duplicar, editar série e ver dados de pagamento.
- Migração 0028: libera essas escritas, amplia histórico e desfazer e
  desconecta as IAs já autorizadas. Precisa ser aplicada no Supabase **antes**
  do deploy.
- Riscos aceitos pelo proprietário: IA gerencia membros e vê Pix e dados
  bancários (`AI_CONNECTOR.md` §3). Substitui a pendência "IA não cria nem
  edita cadastros" da seção anterior.
- Fora: excluir a conta, senha e e-mail, acesso das IAs, preferências,
  transferências (não há tela).

Pendências reais: nenhum comando novo foi testado com login real e Supabase de
verdade (roteiro em `AI_CONNECTOR.md` §8).

## Queda das IAs e exclusão de dívida (2026-12-14)

- **Sair** passa a encerrar só o aparelho; o padrão do Supabase encerrava
  também o login das IAs. O conector recusa sessão encerrada (antes os
  comandos falhavam como "sem permissão").
- Excluir dívida, na tela e pela IA (migração 0029, aplicar no Supabase). Sai o
  que não foi pago; pagamentos feitos ficam.
- Pendências reais: a causa da queda foi deduzida do código do Supabase Auth,
  sem acesso aos registros de login; bens seguem sem exclusão.

## Cobertura completa para a IA (2026-12-14)

Revisão tela por tela do que a pessoa vê e faz, contra o que a IA alcança.

- Ações que o site não tinha e a IA passa a ter: editar e excluir bem, editar
  projeto, etapas e categorias de custo, reativar meta, limite mensal de
  categoria, transferência entre contas e edição de dívida paga, custo de
  projeto, financiamento e transferência em aberto.
- Campos e consultas que faltavam: observação e dados de pagamento, renda
  bruta e descontos, saldo das contas, faturas, CSV dos relatórios, painel,
  evolução mensal, totais de dívidas, busca de lançamentos com os filtros das
  telas e paginação sem corte.
- Correções: a tela de Membros vinha sem os membros; alterar a descrição de um
  aporte pela IA era ignorado sem aviso.
- Revisão independente do código, corrigida com testes: refazer série podia
  transformar receita ou parcela de dívida em despesa; reabrir parcela
  encerrada na quitação apagava o pagamento; o nome parcial podia acertar
  outro cadastro ("Ana" em "Mariana"); mudar um dado de pagamento apagava os
  outros; campos ignorados sem aviso; pagamento aceito em dívida quitada;
  assistente sem permissão de ver dados de pagamento não conseguia gravá-los
  (também na tela); IA de somente consulta não via convites; editar
  investimento na tela apagava a descrição.
- Migração 0030 (aplicar no Supabase antes do deploy). Não desconecta IAs.

Pendências reais:

- Nenhum comando foi executado contra um Supabase real com login: os testes do
  banco conferem as regras e o desfazer, e os unitários usam um Supabase falso.
- As operações novas sem tela só podem ser feitas pela IA.

## Identidade Grupo Mota (2026-12-18)

- Azul-marinho e branco nos temas claro e escuro; logo completa só nas telas de entrada,
  símbolo no restante. Verde segue indicando dinheiro positivo e itens concluídos.
- Fora do código: conferir a identidade dos e-mails de autenticação no Supabase.

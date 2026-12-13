# Conector de IA (MCP)

Permite que cada pessoa use a própria IA (Claude, ChatGPT e outras) como
assistente financeiro: consultar, lançar, editar, excluir e pagar, sempre
com o login e as permissões dela.

- Endereço: `https://<seu-domínio>/api/mcp`
- Protocolo: MCP (Model Context Protocol) sobre HTTP, sem sessão
- Login: OAuth 2.1 do próprio Supabase (a pessoa usa o e-mail e a senha de
  sempre; a IA nunca os vê)

## 1. Como a pessoa conecta

1. Copia o endereço em **Configurações → Conexões com IA**.
2. Na IA, adiciona um conector personalizado e cola o endereço.
3. O navegador abre o sistema: entra com e-mail e senha.
4. Na tela **Conectar uma IA**, escolhe o espaço e o acesso (consultar e
   lançar, ou somente consultar) e toca em **Autorizar**.

Para cortar o acesso: **Desconectar** na mesma tela. O dono do espaço também
vê e desconecta as IAs dos outros membros.

A Nylo tem os mesmos comandos sem precisar conectar nada.

## 2. Como funciona

```
IA ──(1) POST /api/mcp sem token ─────────► 401 + onde fazer login
IA ──(2) /.well-known/oauth-protected-resource/api/mcp
IA ──(3) registro do aplicativo e login ──► Supabase Auth (OAuth 2.1 + PKCE)
                                             └─► /oauth/consent (pessoa autoriza)
IA ──(4) POST /api/mcp com o token ───────► comandos ► server actions ► RLS
```

| parte                         | arquivo                                     |
| ----------------------------- | ------------------------------------------- |
| Endereço do conector          | `src/app/api/mcp/route.ts`                  |
| Sessão e lista de ferramentas | `src/server/ai/connector.ts`                |
| Comandos (compartilhados)     | `src/server/ai/commands.ts`                 |
| Execução, histórico e limite  | `src/server/ai/execute.ts`                  |
| Manual que a IA consulta      | `src/lib/ai/manual.ts`                      |
| Tela de autorização           | `src/app/(public)/oauth/consent/page.tsx`   |
| Conexões e histórico (tela)   | `src/app/(app)/configuracoes/ia/`           |
| Regras de banco e desfazer    | `supabase/migrations/0027_ai_connector.sql` |

Os comandos que gravam chamam **as mesmas server actions das telas**: mesmas
validações, mesmas regras de negócio, mesma auditoria.

## 3. Segurança

O que vale é o banco. O token de uma IA carrega a claim `client_id`, e a
migração 0027 usa essa claim para:

- limitar a IA ao **espaço** escolhido na autorização;
- recusar gravação em conexão **somente leitura** ou **desconectada**
  (a desconexão vale na hora);
- deixar a IA gravar por conta própria **só** o que o desfazer alcança:
  lançamentos, repetições, pagamentos parciais e a linha de auditoria. O resto
  (contas, cartões, categorias, investimentos, dívidas, bens, metas,
  projetos, perfil, espaço, membros, convites, preferências, dados de
  pagamento, conversas) é recusado. Saldos que mudam como consequência de um
  lançamento continuam atualizando normalmente;
- esconder da IA dados de pagamento, convites, auditoria e conversas;
- manter as permissões da pessoa (quem não pode excluir no site não exclui
  pela IA).

Valem mesmo que a IA chame a API do Supabase direto, por fora do conector.
Pelo código do Supabase Auth, um token de aplicativo não troca senha nem
e-mail e não gerencia autorizações. Isso não é testado neste repositório:
conferir na §8.

Ao criar uma tabela nova com `workspace_id`, a migração precisa ligar nela o
trigger `aa_guard_ai_write` (um teste de banco falha se faltar).

Na tela de autorização, só são aceitos aplicativos que devolvem o login para
`claude.ai`, `claude.com`, `chatgpt.com`, `chat.openai.com`, `agent.meta.ai`
(Muse) ou o próprio computador (`localhost`). Outros domínios: variável
`AI_ALLOWED_REDIRECT_HOSTS`. A tela não pode ser embutida em outro site.

Riscos que continuam existindo:

- a IA pode entender errado um pedido (por isso o histórico e o desfazer);
- o que a IA consulta é enviado à empresa dona dela;
- textos gravados em lançamentos podem tentar enganar a IA (ela é instruída a
  tratá-los como dados, e não há comando para mexer em acessos ou dinheiro
  real);
- um assistente do espaço pode conectar a própria IA, com as permissões dele.

## 4. Ferramentas

Consulta: `obter_contexto`, `listar_lancamentos`, `historico_de_acoes`,
`consultar_manual`, `obter_resumo_financeiro`, `comparar_previsto_realizado`,
`analisar_receitas`, `analisar_despesas`, `analisar_financiamentos`,
`analisar_regra_50_20_30`, `consultar_investimentos`, `consultar_dividas`,
`consultar_patrimonio`, `consultar_metas`, `consultar_projetos`,
`listar_vencimentos`; conforme a permissão: `gerar_relatorio`,
`simular_meta`, `simular_quitacao`, `simular_aporte`.

Escrita: `lancar_despesa`, `lancar_receita`, `editar_lancamento`,
`excluir_lancamento`, `marcar_como_pago`, `reabrir_lancamento`,
`alterar_situacao`, `pagar_fatura_cartao`, `reabrir_fatura_cartao`,
`registrar_aporte`, `pagar_divida`, `desfazer`.

Parâmetros e descrições de cada uma vão para a IA pelo próprio protocolo
(`tools/list`), gerados dos schemas em `commands.ts` e `tools.ts`. As regras
do produto vão pelo manual: ao mudar uma regra, atualize `manual.ts`.

## 5. Histórico e desfazer

Cada comando de escrita vira uma linha em `ai_actions`, com o antes e o depois
de cada lançamento em `ai_action_changes` (gravados por trigger na hora da
mudança, a IA não os altera). Uma ação fechada não recebe mais nada. A tela
lista o que mudou de fato, lido desse histórico, e não apenas o resumo.
**Desfazer** está na tela de conexões, nos cartões da conversa com a Nylo e
como ferramenta.

Não dá para desfazer se o lançamento foi alterado depois. Ao desfazer uma
despesa que se repete, saem também as contas geradas depois pela rotina
diária; se alguma delas já foi paga, o desfazer é recusado. Limite: 300
alterações por pessoa por hora (conta o que passa pelos comandos; quem usar o
token direto na API do Supabase não é limitado, mas continua no histórico).

## 6. Configuração

No painel do Supabase:

1. Rodar `0027_ai_connector.sql` no SQL Editor.
2. **Authentication → OAuth Server**: ligar o servidor OAuth 2.1, permitir
   registro dinâmico de aplicativos e definir o caminho de autorização
   `/oauth/consent`.
3. **Authentication → URL Configuration**: o _Site URL_ precisa ser o
   endereço público do sistema.
4. Deixar a vinculação manual de identidades (_manual linking_) desligada,
   que é o padrão.

O servidor OAuth do Supabase está em beta. Se o login da IA falhar com erro
de assinatura de token, ative chaves assimétricas (**Project Settings → JWT
Keys**).

## 7. Fora do conector

Criar ou editar contas, cartões, categorias, investimentos, dívidas, bens,
metas e projetos; transferências; membros; dados de pagamento. A IA orienta a
usar as telas.

ChatGPT: conectores que gravam dados só existem hoje nos planos Business,
Enterprise e Edu; para os demais seria preciso publicar no diretório da
OpenAI (verificação e revisão).

## 8. Conferência depois de publicar

O fluxo com login real ainda não foi exercitado de ponta a ponta. Roteiro:

1. Conectar o Claude e autorizar com acesso de consulta e lançamento.
2. "Quais são minhas contas e cartões?"
3. "Gastei R$ 1 de teste hoje" → conferir em Despesas.
4. "Desfaz" → conferir que sumiu.
5. Pedir o mesmo para a Nylo e usar o botão **Desfazer**.
6. Desconectar e conferir que o Claude perde o acesso.
7. Reconectar como **somente consultar** e pedir um lançamento (deve recusar).
8. Conferência técnica: com o token de uma IA, `PUT /auth/v1/user` (trocar
   senha) e `GET /auth/v1/user/oauth/grants` devem ser recusados.

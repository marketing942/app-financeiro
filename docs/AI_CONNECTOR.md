# Conector de IA (MCP)

Permite que cada pessoa use a própria IA (Claude, ChatGPT, Muse) como
assistente financeiro: tudo o que ela faz no site, sempre com o login e as
permissões dela.

- Endereço: `https://<seu-domínio>/api/mcp`
- Protocolo: MCP (Model Context Protocol) sobre HTTP, sem sessão
- Login: OAuth 2.1 do próprio Supabase (a pessoa usa o e-mail e a senha de
  sempre; a IA nunca os vê)

## 1. Como a pessoa conecta

1. Copia o endereço em **Configurações → Conexões com IA**.
2. Na IA, adiciona um conector personalizado e cola o endereço.
3. O navegador abre o sistema: entra com e-mail e senha.
4. Na tela **Conectar uma IA**, escolhe o espaço e o acesso (fazer tudo o que
   faz no site, ou somente consultar) e toca em **Autorizar**.

A conexão **não tem prazo**: o token dura 1 hora e a IA o renova sozinha. Ela
só termina se a pessoa desconectar, trocar a senha ou se o Supabase encerrar a
sessão. **Sair** do site encerra só aquele aparelho (antes encerrava todas as
sessões e derrubava as IAs). Se a sessão for encerrada, o conector responde
401 para a IA pedir login de novo.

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

| parte                         | arquivo                                   |
| ----------------------------- | ----------------------------------------- |
| Endereço do conector          | `src/app/api/mcp/route.ts`                |
| Sessão e lista de ferramentas | `src/server/ai/connector.ts`              |
| Comandos (compartilhados)     | `src/server/ai/commands.ts`               |
| Comandos de cadastro          | `src/server/ai/commands-cadastros.ts`     |
| Execução, histórico e limite  | `src/server/ai/execute.ts`                |
| Manual que a IA consulta      | `src/lib/ai/manual.ts`                    |
| Tela de autorização           | `src/app/(public)/oauth/consent/page.tsx` |
| Conexões e histórico (tela)   | `src/app/(app)/configuracoes/ia/`         |
| Regras de banco e desfazer    | `supabase/migrations/0027` e `0028`       |

Os comandos que gravam chamam **as mesmas server actions das telas**: mesmas
validações, mesmas regras de negócio, mesma auditoria.

## 3. Segurança

O que vale é o banco. O token de uma IA carrega a claim `client_id`, e as
migrações 0027 e 0028 usam essa claim para:

- limitar a IA ao **espaço** escolhido na autorização;
- recusar gravação em conexão **somente leitura** ou **desconectada**
  (a desconexão vale na hora);
- deixar a IA gravar por conta própria **só** nas tabelas que o histórico
  registra. Preferências, conversas e as tabelas de conexão e de histórico da
  própria IA são recusadas, e a auditoria ela só acrescenta;
- impedir que a IA apague de vez o que o sistema só esconde;
- manter as permissões da pessoa (quem não pode excluir no site não exclui
  pela IA).

Valem mesmo que a IA chame a API do Supabase direto, por fora do conector.
Pelo código do Supabase Auth, um token de aplicativo não troca senha nem
e-mail e não gerencia autorizações. Isso não é testado neste repositório:
conferir na §8.

**Riscos aceitos pelo proprietário em 2026-12-13:** a IA vê chaves Pix, dados
bancários e linhas digitáveis salvos (também em conexão somente leitura) e,
podendo alterar, convida e remove membros e muda permissões, limitada ao que a
própria pessoa pode. A migração 0028 desconecta quem já estava conectado, para
cada um autorizar de novo lendo o novo aviso.

Ao criar uma tabela nova com `workspace_id`, a migração precisa ligar nela o
trigger `aa_guard_ai_write` e, se a IA puder gravar nela, os triggers do
histórico (um teste de banco falha se faltar).

Na tela de autorização, só são aceitos aplicativos que devolvem o login para
`claude.ai`, `claude.com`, `chatgpt.com`, `chat.openai.com`, `agent.meta.ai`
(Muse) ou o próprio computador (`localhost`). Outros domínios: variável
`AI_ALLOWED_REDIRECT_HOSTS`. A tela não pode ser embutida em outro site.

Riscos que continuam existindo:

- a IA pode entender errado um pedido (por isso o histórico e o desfazer);
- o que a IA consulta é enviado à empresa dona dela, e isso não se desfaz;
- textos gravados em lançamentos ou cadastros podem tentar enganar a IA. Ela é
  instruída a tratá-los como dados e a confirmar antes de mexer em membros, mas
  isso é instrução, não trava: um engano pode dar acesso a um estranho. O
  convite desfeito é revogado, e a alteração de membro volta ao que era, mas
  o que foi visto nesse intervalo continua visto;
- um assistente do espaço pode conectar a própria IA, com as permissões dele.

## 4. Ferramentas

Consulta: `obter_contexto`, `listar_lancamentos`, `historico_de_acoes`,
`consultar_manual`, `obter_resumo_financeiro`, `comparar_previsto_realizado`,
`analisar_receitas`, `analisar_despesas`, `analisar_financiamentos`,
`analisar_regra_50_20_30`, `consultar_investimentos`, `consultar_dividas`,
`consultar_patrimonio`, `consultar_metas`, `consultar_projetos`,
`listar_vencimentos`, `ver_cadastros`, `ver_dados_de_pagamento`,
`consultar_faturas`, `evolucao_mensal`; conforme a
permissão: `gerar_relatorio`, `exportar_relatorio`,
`simular_meta`, `simular_quitacao`, `simular_aporte`.

Escrita: `lancar_despesa`, `lancar_receita`, `editar_lancamento`,
`excluir_lancamento`, `marcar_como_pago`, `reabrir_lancamento`,
`alterar_situacao`, `pagar_fatura_cartao`, `reabrir_fatura_cartao`,
`registrar_aporte`, `pagar_divida`, `duplicar_lancamento`,
`editar_serie_de_despesa`, `transferir_entre_contas`, `desfazer`.

Cadastros: `salvar_conta`, `salvar_cartao`, `salvar_categoria`,
`salvar_divida`, `salvar_investimento`, `registrar_rendimento`,
`configurar_reserva`, `cadastrar_bem`, `editar_bem`, `avaliar_bem`,
`vender_bem`,
`registrar_foto_do_patrimonio`, `salvar_meta`, `cadastrar_projeto`,
`alterar_projeto`, `lancar_no_projeto`, `arquivar_ou_excluir`,
`gerenciar_membros`, `alterar_perfil`, `gerenciar_alertas`.

Parâmetros e descrições de cada uma vão para a IA pelo próprio protocolo
(`tools/list`), gerados dos schemas em `commands.ts`, `commands-cadastros.ts`
e `tools.ts`. As regras
do produto vão pelo manual: ao mudar uma regra, atualize `manual.ts`.

## 5. Histórico e desfazer

Cada comando de escrita vira uma linha em `ai_actions`, com o antes e o depois
de cada registro em `ai_action_changes` (gravados por trigger na hora da
mudança, a IA não os altera). Uma ação fechada não recebe mais nada. A tela
lista o que mudou de fato, lido desse histórico, e não apenas o resumo.
**Desfazer** está na tela de conexões, nos cartões da conversa com a Nylo e
como ferramenta.

Não dá para desfazer se o registro foi alterado depois, se um cadastro novo já
foi usado, ou se um convite já foi aceito. Contas, espaço, membros e convites
só o dono desfaz. Ao desfazer uma
despesa que se repete, saem também as contas geradas depois pela rotina
diária; se alguma delas já foi paga, o desfazer é recusado. Limite: 300
alterações por pessoa por hora (conta o que passa pelos comandos; quem usar o
token direto na API do Supabase não é limitado, mas continua no histórico).

## 6. Configuração

No painel do Supabase:

1. Rodar `0027_ai_connector.sql` e `0028_ai_full_access.sql` no SQL Editor.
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

Excluir a conta, trocar senha ou e-mail, conectar uma IA ou mudar o acesso
dela, trocar o espaço da conexão, aceitar convite, escolher o tema e a
preferência de histórico da Nylo. Pagamentos reais no banco não existem no
sistema. Transferências entre contas não têm tela: só a IA as registra.

`src/server/ai/coverage.test.ts` falha quando uma função nova do site fica sem
comando e sem motivo registrado. Ele confere funções, não cada campo.

ChatGPT: conectores que gravam dados só existem hoje nos planos Business,
Enterprise e Edu; para os demais seria preciso publicar no diretório da
OpenAI (verificação e revisão).

## 8. Conferência depois de publicar

O fluxo com login real ainda não foi exercitado de ponta a ponta. Roteiro:

1. Conectar o Claude e autorizar com acesso de consulta e lançamento.
2. "Quais são minhas contas e cartões?"
3. "Gastei R$ 1 de teste hoje" → conferir em Despesas.
   Depois "cadastre uma meta de teste de R$ 100" → conferir em Metas → "desfaz".
4. "Desfaz" → conferir que sumiu.
5. Pedir o mesmo para a Nylo e usar o botão **Desfazer**.
6. Desconectar e conferir que o Claude perde o acesso.
7. Reconectar como **somente consultar** e pedir um lançamento (deve recusar).
8. Conferência técnica: com o token de uma IA, `PUT /auth/v1/user` (trocar
   senha) e `GET /auth/v1/user/oauth/grants` devem ser recusados.

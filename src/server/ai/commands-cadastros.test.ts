import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

import { aiActor } from "@/lib/ai/actor";
import { AI_COMMANDS } from "@/server/ai/commands";

// Cada comando passa pelas server actions de verdade (e suas validações).
// Só o banco é de mentira: ele anota o que seria gravado.

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const ID = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

const ROWS: Record<string, Record<string, unknown>[]> = {
  financial_accounts: [
    { id: ID, name: "Carteira", type: "checking", initial_balance: 10 },
  ],
  payment_methods: [
    {
      id: ID,
      label: "Nubank",
      institution: "Nu",
      closing_day: 1,
      due_day: 10,
      account_id: null,
    },
  ],
  categories: [{ id: ID, name: "Casa", kind: "expense", sort_order: 1 }],
  investments: [
    {
      id: ID,
      name: "Tesouro",
      investment_group: "long_term",
      current_balance: 100,
    },
  ],
  liabilities: [
    {
      id: ID,
      name: "Carro",
      purpose_classification: "personal_consumption",
      original_amount: 1000,
      current_balance: 800,
      paid_amount: 200,
      installment_amount: 100,
      status: "active",
    },
  ],
  assets: [{ id: ID, name: "Lote" }],
  goals: [
    {
      id: ID,
      name: "Viagem",
      type: "custom",
      target_value: 1000,
      initial_value: 0,
      start_date: "2027-01-01",
      end_date: "2027-12-31",
    },
  ],
  business_projects: [{ id: ID, name: "Obra" }],
  project_stages: [{ id: ID, project_id: ID, name: "Fundação" }],
  project_cost_categories: [{ id: ID, project_id: ID, name: "Material" }],
  workspace_members: [
    {
      id: OTHER,
      role: "assistant",
      status: "active",
      permissions: {},
      profile: { full_name: "Bia" },
    },
  ],
  workspace_invitations: [{ id: ID, email: "bia@x.com", status: "pending" }],
  workspace_settings: [
    { workspace_id: ID, essential_category_ids: [], reserve_target_months: 6 },
  ],
  transactions: [
    {
      id: ID,
      nature: "investment_contribution",
      description: "Aporte",
      status: "planned",
      planned_amount: 50,
      due_date: "2027-03-10",
    },
  ],
};

type Write = { table: string; op: string; values: unknown };

function fakeSupabase(writes: Write[], tables: typeof ROWS): SupabaseClient {
  const from = (table: string) => {
    let single = false;
    const builder: Record<string, unknown> = new Proxy(
      {},
      {
        get(_target, key: string) {
          if (key === "then") {
            const rows = tables[table] ?? [{ id: ID }];
            return (resolve: (value: unknown) => void) =>
              resolve({
                data: single ? rows[0] : rows,
                error: null,
                count: 1,
              });
          }
          return (values: unknown) => {
            if (["insert", "update", "delete", "upsert"].includes(key)) {
              writes.push({ table, op: key, values });
            }
            if (key === "single" || key === "maybeSingle") single = true;
            return builder;
          };
        },
      }
    );
    return builder;
  };
  return {
    from,
    rpc: async (name: string, values: unknown) => {
      writes.push({ table: name, op: "rpc", values });
      return { data: true, error: null };
    },
    auth: {
      getUser: async () => ({
        data: { user: { id: ID, email: "dono@x.com" } },
      }),
    },
  } as unknown as SupabaseClient;
}

async function run(
  name: string,
  args: Record<string, unknown>,
  writes: Write[] = [],
  tables: typeof ROWS = ROWS
) {
  const supabase = fakeSupabase(writes, tables);
  const workspace = {
    id: ID,
    name: "Casa",
    role: "owner" as const,
    permissions: {},
  };
  const command = AI_COMMANDS.find((c) => c.name === name)!;
  const result = await aiActor.run({ supabase, workspace }, () =>
    command.run(
      { supabase, workspace, userId: ID, canWrite: true, actionId: ID },
      args
    )
  );
  return { result, writes: writes.filter((w) => w.table !== "audit_logs") };
}

const CASES: [string, Record<string, unknown>, string][] = [
  [
    "salvar_conta",
    { nome: "Nova", saldo_inicial: "-10" },
    "financial_accounts",
  ],
  ["salvar_conta", { conta: "Carteira", nome: "Outra" }, "financial_accounts"],
  [
    "salvar_cartao",
    { nome: "Inter", banco: "Inter", dia_fechamento: 1, dia_vencimento: 8 },
    "payment_methods",
  ],
  [
    "salvar_cartao",
    { cartao: "Nubank", dia_vencimento: 12 },
    "payment_methods",
  ],
  ["salvar_categoria", { nome: "Pets", tipo: "despesa" }, "categories"],
  ["salvar_categoria", { categoria: "Casa", nome: "Lar" }, "categories"],
  [
    "salvar_divida",
    {
      nome: "Terreno",
      finalidade: "projeto_comercial",
      valor_original: "1000",
      parcelas: 10,
      valor_parcela: "100",
      primeiro_vencimento: "2027-01-10",
    },
    "liabilities",
  ],
  ["salvar_divida", { divida: "Carro", credor: "Banco" }, "liabilities"],
  [
    "salvar_investimento",
    { nome: "CDB", grupo: "longo_prazo", valor_inicial: "10" },
    "investments",
  ],
  [
    "salvar_investimento",
    { investimento: "Tesouro", valor_atual: "200" },
    "set_investment_balance",
  ],
  [
    "registrar_rendimento",
    { investimento: "Tesouro", mes: "2027-03", valor: "-5,50" },
    "investment_yields",
  ],
  ["configurar_reserva", { meses: 8 }, "workspace_settings"],
  [
    "cadastrar_bem",
    { nome: "Carro", tipo: "veiculo", valor_de_compra: "5000" },
    "assets",
  ],
  ["avaliar_bem", { bem: "Lote", novo_valor: "900" }, "asset_valuations"],
  ["vender_bem", { bem: "Lote", valor_da_venda: "900" }, "sell_asset"],
  ["registrar_foto_do_patrimonio", {}, "create_net_worth_snapshot"],
  [
    "salvar_meta",
    { nome: "Reserva", tipo: "reserva", valor_alvo: "10", fim: "2099-01-01" },
    "goals",
  ],
  ["salvar_meta", { meta: "Viagem", valor_atual: "300" }, "goals"],
  [
    "cadastrar_projeto",
    { nome: "Casa 2", tipo: "construcao_para_venda", orcamento: "10" },
    "business_projects",
  ],
  [
    "alterar_projeto",
    {
      projeto: "Obra",
      situacao: "pausado",
      etapa: "Fundação",
      situacao_da_etapa: "concluida",
    },
    "project_stages",
  ],
  [
    "lancar_no_projeto",
    {
      projeto: "Obra",
      tipo: "custo",
      descricao: "Cimento",
      valor: "10",
      categoria_de_custo: "Material",
    },
    "transactions",
  ],
  [
    "arquivar_ou_excluir",
    { tipo: "conta", acao: "excluir", nome: "Carteira" },
    "soft_delete_account",
  ],
  [
    "arquivar_ou_excluir",
    { tipo: "cartao", acao: "arquivar", nome: "Nubank" },
    "payment_methods",
  ],
  [
    "arquivar_ou_excluir",
    { tipo: "categoria", acao: "excluir", nome: "Casa" },
    "delete_category",
  ],
  [
    "arquivar_ou_excluir",
    { tipo: "meta", acao: "arquivar", nome: "Viagem" },
    "goals",
  ],
  [
    "arquivar_ou_excluir",
    { tipo: "divida", acao: "excluir", nome: "Carro" },
    "soft_delete_liability",
  ],
  [
    "arquivar_ou_excluir",
    { tipo: "rendimento", acao: "excluir", id: ID },
    "soft_delete_yield",
  ],
  [
    "gerenciar_membros",
    { acao: "convidar", email: "novo@x.com" },
    "workspace_invitations",
  ],
  [
    "gerenciar_membros",
    { acao: "remover", membro: "Bia" },
    "workspace_members",
  ],
  [
    "gerenciar_membros",
    {
      acao: "mudar_permissoes",
      membro: "Bia",
      permissoes: ["editar_metas"],
    },
    "workspace_members",
  ],
  [
    "gerenciar_membros",
    { acao: "cancelar_convite", email: "bia@x.com" },
    "workspace_invitations",
  ],
  ["alterar_perfil", { nome: "Ana Souza", nome_do_espaco: "Lar" }, "profiles"],
  ["gerenciar_alertas", { acao: "atualizar" }, "recompute_alerts"],
  ["editar_lancamento", { id: ID, valor: "60" }, "transactions"],
];

describe("comandos de cadastro da IA", () => {
  it.each(CASES)("%s %j grava pelo site", async (name, args, table) => {
    const { writes } = await run(name, args);
    expect(writes.map((w) => w.table)).toContain(table);
  });

  it("não deixa excluir o que o sistema não exclui", async () => {
    await expect(
      run("arquivar_ou_excluir", {
        tipo: "meta",
        acao: "excluir",
        nome: "Viagem",
      })
    ).rejects.toThrow(/só permite/);
  });

  it("consulta todos os cadastros", async () => {
    for (const tipo of [
      "contas",
      "cartoes",
      "categorias",
      "investimentos",
      "dividas",
      "bens_e_patrimonio",
      "metas",
      "projetos",
      "membros_e_convites",
      "reserva",
      "alertas",
    ]) {
      const { writes } = await run("ver_cadastros", { tipo });
      expect(writes).toEqual([]);
    }
  });
});

// Recusa com explicação, e sem gravar nada antes.
async function refusal(
  name: string,
  args: Record<string, unknown>,
  tables: Partial<typeof ROWS> = {}
) {
  const writes: Write[] = [];
  const error = await run(name, args, writes, {
    ...ROWS,
    ...(tables as typeof ROWS),
  }).then(
    () => "aceitou",
    (e: Error) => e.message
  );
  return { error, writes: writes.filter((w) => w.table !== "audit_logs") };
}

const entry = (values: Record<string, unknown>) => ({
  transactions: [
    {
      id: ID,
      nature: "consumer_expense",
      description: "Luz",
      status: "planned",
      planned_amount: 100,
      due_date: "2027-03-10",
      category_id: ID,
      ...values,
    },
  ],
});

describe("o que a IA recusa sem gravar nada", () => {
  it.each<[string, Record<string, unknown>, RegExp]>([
    ["salvar_divida", { divida: "Carro", parcelas: 12 }, /não muda/],
    [
      "salvar_investimento",
      { investimento: "Tesouro", valor_inicial: "5" },
      /valor inicial não muda/,
    ],
    [
      "lancar_no_projeto",
      {
        projeto: "Obra",
        tipo: "receita",
        descricao: "Sinal",
        valor: "10",
        categoria_de_custo: "Material",
      },
      /só vale para custo/,
    ],
    [
      "alterar_projeto",
      { projeto: "Obra", situacao: "pausado", remover_etapa: true },
      /Informe a etapa/,
    ],
    [
      "salvar_meta",
      { meta: "Viagem", tipo: "reserva", valor_atual: "10" },
      /personalizada/,
    ],
    [
      "salvar_meta",
      { meta: "Viagem", tipo_de_vinculo: "divida", vinculo: "Carro" },
      /não aceita esse vínculo/,
    ],
    ["gerenciar_membros", { acao: "remover", membro: "Bi" }, /Não existe/],
    [
      "gerenciar_membros",
      { acao: "cancelar_convite", email: "a@x.com" },
      /Não existe/,
    ],
  ])("%s %j", async (name, args, message) => {
    const { error, writes } = await refusal(name, args);
    expect(error).toMatch(message);
    expect(writes).toEqual([]);
  });

  it("não refaz como despesa uma série de receita", async () => {
    const { error, writes } = await refusal(
      "editar_serie_de_despesa",
      { id: ID, valor: "10" },
      {
        ...entry({ nature: "income", series_id: ID }),
        transaction_series: [{ id: ID, nature: "income" }],
      }
    );
    expect(error).toMatch(/Só uma despesa/);
    expect(writes).toEqual([]);
  });

  it.each<[string, Record<string, unknown>]>([
    ["reabrir_lancamento", { id: ID }],
    ["alterar_situacao", { id: ID, acao: "reativar" }],
  ])("não mexe em parcela encerrada na quitação (%s)", async (name, args) => {
    const { error, writes } = await refusal(
      name,
      args,
      entry({
        nature: "debt_payment",
        status: "canceled",
        closed_by_payoff: true,
      })
    );
    expect(error).toMatch(/quitação/);
    expect(writes).toEqual([]);
  });

  it("não lança pagamento em dívida quitada", async () => {
    const { error, writes } = await refusal(
      "pagar_divida",
      { divida: "Carro", valor: "10", tipo: "amortizacao" },
      { liabilities: [{ ...ROWS.liabilities![0]!, status: "settled" }] }
    );
    expect(error).toMatch(/já está quitada/);
    expect(writes).toEqual([]);
  });

  it("muda só o dado de pagamento informado", async () => {
    const writes: Write[] = [];
    await run(
      "editar_lancamento",
      { id: ID, dados_de_pagamento: { chave_pix: "nova@x.com" } },
      writes,
      {
        ...ROWS,
        ...entry({ payment_instruction_id: ID }),
        payment_instructions: [
          {
            method: "pix",
            payee: "Maria",
            pix_key: "velha",
            bank_name: "Inter",
          },
        ],
      }
    );
    const saved = writes.find((w) => w.table === "payment_instructions");
    expect(saved?.values).toMatchObject({
      method: "pix",
      payee: "Maria",
      pix_key: "nova@x.com",
      bank_name: "Inter",
    });
  });
});

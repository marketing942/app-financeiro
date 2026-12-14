import { z } from "zod";

import { summarizeInvoices } from "@/lib/finance/invoices";
import { decimalToCents } from "@/lib/finance/money";
import { todayISO } from "@/lib/finance/today";
import { resolvePermission } from "@/lib/permissions";
import { command, date, type AiCommand } from "@/server/ai/command";
import {
  CommandError,
  describeRow,
  fetchAll,
  findByName,
  namesOf,
  normalizeName,
  OPEN_STATUSES,
  statusLabel,
  TRANSACTION_COLUMNS,
  type AiContext,
  type TransactionRecord,
} from "@/server/ai/context";
import { buildReport } from "@/server/reports/export";
import { listTransactionsByMonth } from "@/server/transactions/queries";

// Consultas: a lista de lançamentos com os mesmos filtros das telas, as
// faturas do mês e o CSV dos relatórios.

export const month = z
  .string()
  .regex(/^\d{4}-\d{2}$/, "Use o mês no formato yyyy-MM.");

const NATURES = {
  despesa: ["consumer_expense", "consumer_financing"],
  receita: ["income"],
  aporte: ["investment_contribution"],
  divida: ["debt_payment"],
  transferencia: ["transfer"],
} as const;

// Cadastros por que se filtra: argumento → tabela, coluna do nome e coluna do
// lançamento.
const LINKS = {
  categoria: ["categories", "name", "category_id"],
  conta: ["financial_accounts", "name", "account_id"],
  cartao: ["payment_methods", "label", "payment_method_id"],
  investimento: ["investments", "name", "investment_id"],
  divida: ["liabilities", "name", "liability_id"],
  projeto: ["business_projects", "name", "project_id"],
} as const;

type Link = keyof typeof LINKS;
const LINK_KEYS = Object.keys(LINKS) as Link[];

// Vale a data do vencimento; sem ela (lançado já pago), a do pagamento.
function periodFilter(from?: string, to?: string): string {
  const bounds = (column: string, start = from) =>
    [
      ...(start ? [`${column}.gte.${start}`] : []),
      ...(to ? [`${column}.lte.${to}`] : []),
    ].join(",");
  return [
    `and(${bounds("due_date")})`,
    `and(due_date.is.null,${bounds("realized_date")})`,
    `and(due_date.is.null,realized_date.is.null,${bounds(
      "competence_month",
      from && `${from.slice(0, 7)}-01`
    )})`,
  ].join(",");
}

async function loadNames(ctx: AiContext) {
  const lists = await Promise.all(
    LINK_KEYS.map((key) => namesOf(ctx, LINKS[key][0], LINKS[key][1]))
  );
  const costCategories = await namesOf(ctx, "project_cost_categories");
  return {
    byKind: Object.fromEntries(
      LINK_KEYS.map((key, index) => [key, lists[index]!])
    ) as Record<Link, { id: string; nome: string }[]>,
    byId: new Map(
      [...lists.flat(), ...costCategories].map((i) => [i.id, i.nome])
    ),
  };
}

const listarLancamentos = command({
  name: "listar_lancamentos",
  title: "Buscar lançamentos",
  description:
    "Lista lançamentos (despesas, receitas, aportes, dívidas, projetos, transferências) com o id e todos os dados de cada um. Sem filtros, mostra o mês atual, como as telas; com busca ou com dívida, projeto ou investimento, procura em todos os meses. Há mais páginas quando tem_mais=true. Não some os valores você mesmo: para totais use as ferramentas de análise.",
  schema: z.object({
    tipo: z
      .enum([
        "despesa",
        "receita",
        "aporte",
        "divida",
        "projeto",
        "transferencia",
        "todos",
      ])
      .default("todos"),
    busca: z
      .string()
      .max(100)
      .optional()
      .describe("Parte da descrição, da categoria ou do nome do cartão"),
    mes: month.optional().describe("Mês como nas telas (yyyy-MM)"),
    de: date.optional().describe("Vencimento a partir de"),
    ate: date.optional().describe("Vencimento até"),
    situacao: z.enum(["em_aberto", "pago", "todos"]).default("todos"),
    categoria: z.string().optional(),
    conta: z.string().optional(),
    cartao: z.string().optional().describe("Nome do cartão"),
    investimento: z.string().optional(),
    divida: z.string().optional(),
    projeto: z.string().optional(),
    pagina: z.number().int().min(1).default(1),
    limite: z.number().int().min(1).max(100).default(50),
  }),
  write: false,
  async run(ctx, args) {
    const names = await loadNames(ctx);
    const chosen = LINK_KEYS.flatMap((key) => {
      const input = args[key];
      if (!input) return [];
      // O mesmo nome pode estar em dois cadastros (despesa e receita, ativo
      // e arquivado): o filtro traz os dois.
      const same = names.byKind[key].filter(
        (item) => normalizeName(item.nome) === normalizeName(input)
      );
      const ids = same.length
        ? same.map((item) => item.id)
        : [findByName(names.byKind[key], input, key).id];
      return [{ key, ids }];
    });
    const wide = args.busca || args.divida || args.projeto || args.investimento;
    const mes =
      args.mes ??
      (!args.de && !args.ate && !wide ? todayISO().slice(0, 7) : undefined);

    const build = (count?: "exact") => {
      let query = ctx.supabase
        .from("transactions")
        .select(TRANSACTION_COLUMNS, count ? { count } : undefined)
        .eq("workspace_id", ctx.workspace.id)
        .is("deleted_at", null);
      if (args.tipo === "projeto") {
        query = query
          .not("project_id", "is", null)
          .in("nature", [
            "project_cost",
            "project_income",
            "investment_contribution",
            "income",
          ]);
      } else if (args.tipo !== "todos") {
        query = query.in("nature", [...NATURES[args.tipo]]);
      }
      if (args.situacao === "em_aberto") {
        query = query.in("status", OPEN_STATUSES);
      }
      if (args.situacao === "pago") query = query.eq("status", "realized");
      for (const { key, ids } of chosen) {
        query =
          key === "conta"
            ? query.or(
                `account_id.in.(${ids.join(",")}),counter_account_id.in.(${ids.join(",")})`
              )
            : query.in(LINKS[key][2], ids);
      }
      if (mes) query = query.eq("competence_month", `${mes}-01`);
      if (args.de || args.ate) {
        query = query.or(periodFilter(args.de, args.ate));
      }
      return query
        .order("due_date", { ascending: !args.busca, nullsFirst: false })
        .order("created_at", { ascending: true })
        .order("id", { ascending: true });
    };

    const start = (args.pagina - 1) * args.limite;
    let rows: TransactionRecord[];
    let total: number;
    if (args.busca) {
      // Como na tela: sem diferença de acento, também por categoria e cartão.
      const needle = normalizeName(args.busca);
      const found = (
        await fetchAll<TransactionRecord>((from, to) => build().range(from, to))
      ).filter((row) =>
        normalizeName(
          [
            row.description,
            names.byId.get(row.category_id as string),
            names.byId.get(row.payment_method_id as string),
          ]
            .filter(Boolean)
            .join(" ")
        ).includes(needle)
      );
      total = found.length;
      rows = found.slice(start, start + args.limite);
    } else {
      const { data, error, count } = await build("exact").range(
        start,
        start + args.limite - 1
      );
      if (error) throw new CommandError("Não foi possível listar.");
      rows = (data ?? []) as unknown as TransactionRecord[];
      total = count ?? rows.length;
    }

    const name = (id: unknown) => names.byId.get(id as string) ?? null;
    const extra = (label: string, id: unknown) =>
      id ? { [label]: name(id) } : {};

    return {
      summary: `${rows.length} de ${total} lançamento(s)`,
      data: {
        periodo: mes
          ? { mes }
          : args.de || args.ate
            ? { de: args.de ?? null, ate: args.ate ?? null }
            : "todos",
        total_encontrado: total,
        pagina: args.pagina,
        tem_mais: start + rows.length < total,
        lancamentos: rows.map((row) => ({
          ...describeRow(row),
          categoria: name(row.category_id),
          conta: name(row.account_id),
          cartao: name(row.payment_method_id),
          ...extra("conta_de_destino", row.counter_account_id),
          ...extra("investimento", row.investment_id),
          ...extra("divida", row.liability_id),
          ...extra("projeto", row.project_id),
          ...extra("categoria_de_custo", row.project_cost_category_id),
          ...(row.payment_instruction_id
            ? { tem_dados_de_pagamento: true }
            : {}),
        })),
      },
    };
  },
});

const consultarFaturas = command({
  name: "consultar_faturas",
  title: "Ver as faturas dos cartões",
  description:
    "Faturas de um mês (o do VENCIMENTO), como na tela de Despesas: por cartão, total, quanto falta pagar e as compras. Para pagar use pagar_fatura_cartao.",
  schema: z.object({
    mes: month.optional().describe("Padrão: o mês atual"),
    cartao: z.string().optional(),
  }),
  write: false,
  async run(ctx, args) {
    const mes = args.mes ?? todayISO().slice(0, 7);
    const [expenses, cards] = await Promise.all([
      listTransactionsByMonth(ctx.workspace.id, mes, ["consumer_expense"]),
      namesOf(ctx, "payment_methods", "label"),
    ]);
    const only = args.cartao
      ? findByName(cards, args.cartao, "cartão").id
      : null;
    const decimal = (cents: bigint) => (Number(cents) / 100).toFixed(2);

    const invoices = summarizeInvoices(expenses)
      .filter((invoice) => !only || invoice.cardId === only)
      .map((invoice) => {
        const rows = expenses.filter(
          (row) =>
            row.cardId === invoice.cardId &&
            !["no_demand", "canceled"].includes(row.status)
        );
        return {
          cartao: invoice.name,
          situacao: invoice.openRows.length === 0 ? "paga" : "em aberto",
          total_da_fatura: decimal(
            rows.reduce(
              (acc, row) => acc + decimalToCents(row.plannedAmount ?? "0"),
              0n
            )
          ),
          falta_pagar: decimal(invoice.remainingCents),
          despesas_em_aberto: invoice.openRows.length,
          despesas: rows.map((row) => ({
            id: row.id,
            descricao: row.description,
            valor: row.plannedAmount,
            vencimento: row.dueDate,
            categoria: row.categoryName,
            situacao: statusLabel("consumer_expense", row.status),
          })),
        };
      });
    return {
      summary: `Faturas de ${mes}`,
      data: { mes, faturas: invoices },
    };
  },
});

const exportarRelatorio = command({
  name: "exportar_relatorio",
  title: "Gerar o CSV de um relatório",
  description:
    "O mesmo CSV dos relatórios: despesas por categoria ou resumo mês a mês. Entregue o conteúdo à pessoa como arquivo, sem alterar os valores.",
  schema: z.object({
    tipo: z.enum(["categorias", "mensal"]),
    de: month.describe("Primeiro mês (yyyy-MM)"),
    ate: month.describe("Último mês (yyyy-MM)"),
  }),
  write: false,
  async run(ctx, args) {
    if (
      !resolvePermission(
        ctx.workspace.role,
        ctx.workspace.permissions,
        "export_reports"
      )
    ) {
      throw new CommandError(
        "Você não tem permissão para exportar relatórios."
      );
    }
    const { filename, csv } = await buildReport(
      ctx.workspace.id,
      args.tipo,
      args.de,
      args.ate
    );
    return {
      summary: `CSV ${args.tipo} de ${args.de} a ${args.ate}`,
      data: { nome_do_arquivo: filename, csv },
    };
  },
});

export const listingCommand = listarLancamentos;
export const REPORT_COMMANDS: AiCommand[] = [
  consultarFaturas,
  exportarRelatorio,
];

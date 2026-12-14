import type { SupabaseClient } from "@supabase/supabase-js";

import {
  EXPENSE_STATUS_LABELS,
  INCOME_STATUS_LABELS,
  type TransactionStatus,
} from "@/lib/finance/labels";
import { parseMoneyInput } from "@/lib/finance/money";
import { resolvePermission } from "@/lib/permissions";
import type { WorkspaceSummary } from "@/server/workspaces/queries";

// Base compartilhada pelos comandos de IA (conector externo e Nylo).

export type AiContext = {
  supabase: SupabaseClient;
  workspace: WorkspaceSummary;
  userId: string;
  canWrite: boolean;
  // Só em comandos de escrita: identifica a ação no histórico.
  actionId?: string;
};

// Erro com mensagem que a IA deve repassar ou usar para corrigir o pedido.
export class CommandError extends Error {}

export const OPEN_STATUSES = [
  "planned",
  "pending",
  "overdue",
  "partially_realized",
];

export const NATURE_LABELS: Record<string, string> = {
  income: "receita",
  consumer_expense: "despesa",
  consumer_financing: "financiamento",
  debt_payment: "pagamento de dívida",
  investment_contribution: "aporte",
  project_cost: "custo de projeto",
  project_income: "receita de projeto",
  transfer: "transferência",
  asset_sale: "venda de bem",
  adjustment: "ajuste",
};

export function statusLabel(nature: string, status: string): string {
  const labels =
    nature === "income" ? INCOME_STATUS_LABELS : EXPENSE_STATUS_LABELS;
  return labels[status as TransactionStatus] ?? status;
}

// Valor vindo do banco (número ou texto) → "1234.56".
export function moneyText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const [int, frac = ""] = String(value).split(".");
  return `${int}.${(frac + "00").slice(0, 2)}`;
}

// Valor informado pela IA ("180", "180,50", "1.234,56" ou número).
export function parseAmount(value: string | number): string {
  const text = typeof value === "number" ? value.toFixed(2) : value;
  const parsed = parseMoneyInput(text.replace(/^R\$\s*/, ""));
  if (parsed === null || parsed.startsWith("-")) {
    throw new CommandError(`Valor inválido: "${value}". Use o formato 180.00.`);
  }
  return parsed;
}

export function normalizeName(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

// Só as palavras do nome, para comparar sem pontuação.
const wordsOf = (value: string) =>
  ` ${normalizeName(value)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .join(" ")} `;

// Localiza um cadastro pelo id ou pelo nome, sem adivinhar quando há dúvida.
// Parte do nome só vale por palavras inteiras ("Ana" não é "Mariana"); com
// `exact`, usado para excluir e mexer em acessos, só o nome inteiro vale.
export function findByName<
  T extends { id: string; nome: string; detalhe?: string },
>(items: T[], input: string, kind: string, options?: { exact?: boolean }): T {
  const byId = items.find((i) => i.id === input);
  if (byId) return byId;

  const wanted = normalizeName(input);
  const same = items.filter((i) => normalizeName(i.nome) === wanted);
  if (same.length === 1) return same[0]!;
  if (same.length > 1) {
    const ids = same
      .map((i) => (i.detalhe ? `${i.id} (${i.detalhe})` : i.id))
      .join(", ");
    throw new CommandError(
      `Há mais de um(a) ${kind} com o nome "${input}": ${ids}. Pergunte qual é e informe o id.`
    );
  }

  const partial = items.filter((i) => wordsOf(i.nome).includes(wordsOf(input)));
  if (partial.length === 1 && !options?.exact) return partial[0]!;

  const names = (partial.length ? partial : items)
    .map((i) => i.nome)
    .join(", ");
  throw new CommandError(
    partial.length > 1
      ? `Há mais de um(a) ${kind} parecido(a) com "${input}": ${names}. Pergunte qual é.`
      : partial.length === 1
        ? `Não há ${kind} com o nome exato "${input}". Parecido: ${names}. Confirme com a pessoa e informe o nome inteiro.`
        : `Não existe ${kind} "${input}". Opções: ${names || "nenhum cadastro"}.`
  );
}

export async function listCategories(
  ctx: AiContext,
  kind: "income" | "expense"
) {
  const { data } = await ctx.supabase
    .from("categories")
    .select("id, name")
    .eq("workspace_id", ctx.workspace.id)
    .eq("kind", kind)
    .is("archived_at", null)
    .order("sort_order", { ascending: true });
  return (data ?? []).map((c) => ({ id: c.id, nome: c.name as string }));
}

export async function listAccounts(ctx: AiContext) {
  const { data } = await ctx.supabase
    .from("financial_accounts")
    .select("id, name")
    .eq("workspace_id", ctx.workspace.id)
    .is("archived_at", null)
    .order("name", { ascending: true });
  return (data ?? []).map((a) => ({ id: a.id, nome: a.name as string }));
}

// Arquivados entram só para pagar ou reabrir faturas antigas.
export async function listCards(
  ctx: AiContext,
  options?: { includeArchived?: boolean }
) {
  const query = ctx.supabase
    .from("payment_methods")
    .select("id, label, closing_day, due_day, account_id, archived_at")
    .eq("workspace_id", ctx.workspace.id)
    .eq("kind", "credit")
    .not("due_day", "is", null)
    .order("label", { ascending: true });
  const { data } = await query;
  const rows = (data ?? []).filter(
    (c) => options?.includeArchived || !c.archived_at
  );
  return rows.map((c) => ({
    id: c.id as string,
    nome: c.label as string,
    dia_fechamento: c.closing_day as number,
    dia_vencimento: c.due_day as number,
    conta_padrao_id: (c.account_id as string | null) ?? null,
  }));
}

export async function listInvestments(ctx: AiContext) {
  const { data } = await ctx.supabase
    .from("investments")
    .select("id, name, current_balance")
    .eq("workspace_id", ctx.workspace.id)
    .is("deleted_at", null)
    .is("archived_at", null)
    .order("name", { ascending: true });
  return (data ?? []).map((i) => ({
    id: i.id as string,
    nome: i.name as string,
    saldo: moneyText(i.current_balance),
  }));
}

export async function listDebts(ctx: AiContext) {
  const { data } = await ctx.supabase
    .from("liabilities")
    .select(
      "id, name, current_balance, installment_amount, installments_remaining, status, next_due_date"
    )
    .eq("workspace_id", ctx.workspace.id)
    .is("deleted_at", null)
    .order("name", { ascending: true });
  return (data ?? []).map((d) => ({
    id: d.id as string,
    nome: d.name as string,
    saldo_devedor: moneyText(d.current_balance),
    valor_parcela: moneyText(d.installment_amount),
    parcelas_restantes: d.installments_remaining as number | null,
    proximo_vencimento: d.next_due_date as string | null,
    situacao: d.status as string,
  }));
}

export function canDelete(ctx: AiContext): boolean {
  return (
    ctx.canWrite &&
    resolvePermission(
      ctx.workspace.role,
      ctx.workspace.permissions,
      "delete_transactions"
    )
  );
}

// Texto comum, não literal: tipar esta lista estoura a memória do typecheck.
export const TRANSACTION_COLUMNS: string =
  "id, nature, description, status, planned_amount, actual_amount, due_date, realized_date, competence_month, purchase_date, category_id, account_id, counter_account_id, payment_method_id, installment_number, installment_count, series_id, income_class, closed_by_payoff, debt_payment_kind, gross_amount_planned, tax_amount_planned, social_security_amount_planned, fee_amount_planned, commission_amount_planned, other_deductions_amount_planned, gross_amount_actual, note, payment_instruction_id, investment_id, liability_id, project_id, project_cost_category_id";

export const INCOME_CLASSES = {
  ativa_fixa: "active_fixed",
  ativa_variavel: "active_variable",
  passiva_fixa: "passive_fixed",
  passiva_variavel: "passive_variable",
} as const;

// Descontos de uma receita: nome para a IA → coluna do banco.
export const DEDUCTIONS = {
  imposto: "tax",
  previdencia: "social_security",
  taxas: "fee",
  comissoes: "commission",
  outros_descontos: "other_deductions",
} as const;

export function incomeBreakdown(row: TransactionRecord) {
  if (row.gross_amount_planned === null) return {};
  return {
    valor_bruto: moneyText(row.gross_amount_planned),
    ...Object.fromEntries(
      Object.entries(DEDUCTIONS)
        .map(([name, column]) => [
          name,
          moneyText(row[`${column}_amount_planned`]),
        ])
        .filter(([, value]) => value && value !== "0.00")
    ),
  };
}

export type TransactionRecord = Record<string, unknown> & {
  id: string;
  nature: string;
  description: string;
  status: string;
};

export type RowDescription = {
  id: string;
  tipo: string;
  descricao: string;
  valor_previsto: string | null;
  valor_pago: string | null;
  vencimento: unknown;
  situacao: string;
  [extra: string]: unknown;
};

export function describeRow(row: TransactionRecord): RowDescription {
  return {
    id: row.id,
    tipo: NATURE_LABELS[row.nature] ?? row.nature,
    descricao: row.description,
    valor_previsto: moneyText(row.planned_amount),
    valor_pago: moneyText(row.actual_amount),
    vencimento: row.due_date ?? null,
    situacao: statusLabel(row.nature, row.status),
    ...(row.closed_by_payoff ? { encerrada_na_quitacao: true } : {}),
    ...(row.debt_payment_kind
      ? {
          tipo_de_pagamento: {
            installment: "parcela",
            extra: "amortização",
            payoff: "quitação",
          }[row.debt_payment_kind as "installment" | "extra" | "payoff"],
        }
      : {}),
    ...(row.realized_date ? { data_do_pagamento: row.realized_date } : {}),
    ...(row.purchase_date ? { data_da_compra: row.purchase_date } : {}),
    ...(row.income_class
      ? {
          tipo_de_renda: Object.entries(INCOME_CLASSES).find(
            ([, value]) => value === row.income_class
          )?.[0],
          ...incomeBreakdown(row),
        }
      : {}),
    ...(row.note ? { observacao: row.note } : {}),
    ...(row.installment_count
      ? { parcela: `${row.installment_number}/${row.installment_count}` }
      : {}),
    ...(row.series_id ? { faz_parte_de_serie: true } : {}),
  };
}

export async function getTransaction(
  ctx: AiContext,
  id: string
): Promise<TransactionRecord> {
  const { data } = await ctx.supabase
    .from("transactions")
    .select(TRANSACTION_COLUMNS)
    .eq("id", id)
    .eq("workspace_id", ctx.workspace.id)
    .is("deleted_at", null)
    .maybeSingle();
  if (!data) {
    throw new CommandError(
      "Lançamento não encontrado. Use listar_lancamentos para obter o id."
    );
  }
  return data as unknown as TransactionRecord;
}

// Todas as linhas de uma tabela do espaço: o banco devolve no máximo 1000 por
// consulta, e uma lista cortada em silêncio faria a IA responder errado.
export async function fetchAll<T = Record<string, unknown>>(
  build: (
    from: number,
    to: number
  ) => PromiseLike<{
    data: unknown;
    error: unknown;
  }>
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; from < 20_000; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw new CommandError("Não foi possível consultar.");
    const page = (data ?? []) as T[];
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return rows;
}

// id → nome de um cadastro, incluindo os arquivados (lançamentos antigos
// continuam apontando para eles).
export async function namesOf(
  ctx: AiContext,
  table: string,
  column = "name"
): Promise<{ id: string; nome: string }[]> {
  const rows = await fetchAll((from, to) =>
    ctx.supabase
      .from(table)
      .select(`id, ${column}` as string)
      .eq("workspace_id", ctx.workspace.id)
      .order("id")
      .range(from, to)
  );
  return rows.map((row) => ({
    id: row.id as string,
    nome: row[column] as string,
  }));
}

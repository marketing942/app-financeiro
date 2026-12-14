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

// Localiza um cadastro pelo id ou pelo nome, sem adivinhar quando há dúvida.
export function findByName<T extends { id: string; nome: string }>(
  items: T[],
  input: string,
  kind: string
): T {
  const wanted = normalizeName(input);
  const exact =
    items.find((i) => i.id === input) ??
    items.find((i) => normalizeName(i.nome) === wanted);
  if (exact) return exact;
  const partial = items.filter((i) => {
    const name = normalizeName(i.nome);
    return name.includes(wanted) || wanted.includes(name);
  });
  if (partial.length === 1) return partial[0]!;

  const options = (partial.length ? partial : items)
    .map((i) => i.nome)
    .join(", ");
  throw new CommandError(
    partial.length
      ? `Há mais de um(a) ${kind} parecido(a) com "${input}": ${options}. Pergunte qual é.`
      : `Não existe ${kind} "${input}". Opções: ${options || "nenhum cadastro"}.`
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

export async function listCards(ctx: AiContext) {
  const { data } = await ctx.supabase
    .from("payment_methods")
    .select("id, label, closing_day, due_day, account_id")
    .eq("workspace_id", ctx.workspace.id)
    .eq("kind", "credit")
    .not("due_day", "is", null)
    .is("archived_at", null)
    .order("label", { ascending: true });
  return (data ?? []).map((c) => ({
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

export const TRANSACTION_COLUMNS =
  "id, nature, description, status, planned_amount, actual_amount, due_date, purchase_date, category_id, account_id, payment_method_id, installment_number, installment_count, series_id, income_class, gross_amount_planned, tax_amount_planned, social_security_amount_planned, fee_amount_planned, commission_amount_planned, other_deductions_amount_planned, note, payment_instruction_id";

export type TransactionRecord = Record<string, unknown> & {
  id: string;
  nature: string;
  description: string;
  status: string;
};

export function describeRow(row: TransactionRecord) {
  return {
    id: row.id,
    tipo: NATURE_LABELS[row.nature] ?? row.nature,
    descricao: row.description,
    valor_previsto: moneyText(row.planned_amount),
    valor_pago: moneyText(row.actual_amount),
    vencimento: row.due_date ?? null,
    situacao: statusLabel(row.nature, row.status),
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
  return data as TransactionRecord;
}

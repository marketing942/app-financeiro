"use server";

import { revalidatePath } from "next/cache";

import { createClient } from "@/lib/supabase/server";
import { cardDueDate } from "@/lib/finance/card";
import { decimalToCents } from "@/lib/finance/money";
import { resolvePermission } from "@/lib/permissions";
import {
  createExpenseSchema,
  createIncomeSchema,
  markRealizedSchema,
  cardInvoiceSchema,
  payCardInvoiceSchema,
  postponeSchema,
  transactionIdSchema,
  transferSchema,
  updateEntrySchema,
  updateExpenseSchema,
  updateIncomeSchema,
} from "@/lib/validation/transactions";
import { getActiveWorkspace } from "@/server/workspaces/queries";
import { todayISO } from "@/lib/finance/today";

const GENERIC_ERROR = "Não foi possível concluir a operação. Tente novamente.";
const PATHS = [
  "/receitas",
  "/despesas",
  "/investimentos",
  "/patrimonio",
  "/dividas",
  "/financiamentos",
  "/",
];

type ActionResult = { error: string } | { success: true };

async function requireMemberContext() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { active } = await getActiveWorkspace();
  if (!active) return null;
  return { supabase, user, workspace: active };
}

function revalidateAll() {
  for (const path of PATHS) revalidatePath(path);
  revalidatePath("/(app)/projetos/[id]", "page");
}

function monthOf(dateISO: string): string {
  return `${dateISO.slice(0, 7)}-01`;
}

function emptyToNull(value: string | undefined | null): string | null {
  return value ? value : null;
}

const FREQUENCY_HORIZON_MONTHS = 12;

// Situações em que o lançamento ainda aceita pagamento, edição ou adiamento.
const OPEN_STATUSES = ["planned", "pending", "overdue", "partially_realized"];
// Sem nenhum valor pago: só estas podem virar "sem demanda" ou "cancelada"
// (senão o que já foi pago sumiria dos totais).
const UNPAID_STATUSES = ["planned", "pending", "overdue"];
const NOT_OPEN_ERROR = "Este lançamento não está em aberto. Atualize a página.";
const CLOSED_BY_PAYOFF =
  "Esta parcela foi encerrada pela quitação da dívida. Para voltar atrás, reabra o pagamento da quitação.";

type SeriesConfig = {
  recurrence: string;
  installmentCount?: number;
};

// Cria série + materializa ocorrências (idempotente no banco).
async function createSeries(
  ctx: NonNullable<Awaited<ReturnType<typeof requireMemberContext>>>,
  base: Record<string, unknown>,
  config: SeriesConfig,
  totalAmount: string | null
): Promise<{ error?: string; seriesId?: string }> {
  const isInstallment = config.recurrence === "installment";

  const { data: series, error } = await ctx.supabase
    .from("transaction_series")
    .insert({
      ...base,
      kind: isInstallment ? "installment" : "recurring",
      frequency: isInstallment ? "monthly" : config.recurrence,
      total_amount: isInstallment ? totalAmount : null,
      installment_count: isInstallment ? config.installmentCount : null,
    })
    .select("id, first_due_date")
    .single();

  if (error || !series) return { error: GENERIC_ERROR };

  const first = new Date(`${series.first_due_date}T12:00:00Z`);
  const horizon = new Date(first);
  if (isInstallment) {
    horizon.setUTCMonth(horizon.getUTCMonth() + (config.installmentCount ?? 1));
  } else {
    horizon.setUTCMonth(horizon.getUTCMonth() + FREQUENCY_HORIZON_MONTHS);
  }

  const { error: genError } = await ctx.supabase.rpc(
    "generate_series_transactions",
    {
      p_series_id: series.id,
      p_until: horizon.toISOString().slice(0, 10),
    }
  );
  if (genError) return { error: GENERIC_ERROR };
  return { seriesId: series.id };
}

// Marca a 1ª ocorrência de uma série recém-criada como paga pelo valor dela.
async function realizeFirstOccurrence(
  ctx: NonNullable<Awaited<ReturnType<typeof requireMemberContext>>>,
  seriesId: string,
  date: string
): Promise<boolean> {
  const { data: first } = await ctx.supabase
    .from("transactions")
    .select("id, planned_amount")
    .eq("series_id", seriesId)
    .eq("workspace_id", ctx.workspace.id)
    .eq("installment_number", 1)
    .maybeSingle();
  if (!first) return false;

  const { error } = await ctx.supabase
    .from("transactions")
    .update({
      status: "realized",
      actual_amount: first.planned_amount,
      realized_date: date,
      updated_by: ctx.user.id,
    })
    .eq("id", first.id);
  if (error) return false;

  await ctx.supabase.from("audit_logs").insert({
    workspace_id: ctx.workspace.id,
    user_id: ctx.user.id,
    action: "transaction.realized",
    entity_type: "transaction",
    entity_id: first.id,
    summary: "Lançamento marcado como realizado na criação",
  });
  return true;
}

type MemberContext = NonNullable<
  Awaited<ReturnType<typeof requireMemberContext>>
>;
type ExpenseData = ReturnType<typeof createExpenseSchema.parse>;
type Inserted =
  { error: string } | { ok: true; seriesId?: string; transactionId?: string };

export async function createExpense(input: unknown): Promise<ActionResult> {
  const parsed = createExpenseSchema.safeParse(input);
  if (!parsed.success) {
    return {
      error:
        parsed.error.issues[0]?.message ?? "Dados inválidos. Revise os campos.",
    };
  }
  const ctx = await requireMemberContext();
  if (!ctx) return { error: GENERIC_ERROR };

  const result = await insertExpense(ctx, parsed.data);
  revalidateAll();
  if ("error" in result) return { error: result.error };
  return { success: true };
}

async function insertPaymentInstruction(
  ctx: MemberContext,
  pi: NonNullable<ExpenseData["paymentInstruction"]>
): Promise<string | null> {
  // O id nasce aqui: quem só pode gravar não consegue ler a linha de volta.
  const id = crypto.randomUUID();
  const { error } = await ctx.supabase.from("payment_instructions").insert({
    id,
    workspace_id: ctx.workspace.id,
    method: pi.method ?? null,
    payee: emptyToNull(pi.payee),
    pix_key_type: pi.pixKeyType ?? null,
    pix_key: emptyToNull(pi.pixKey),
    bank_name: emptyToNull(pi.bankName),
    bank_code: emptyToNull(pi.bankCode),
    branch_number: emptyToNull(pi.branchNumber),
    account_number: emptyToNull(pi.accountNumber),
    digitable_line: emptyToNull(pi.digitableLine),
    payment_link: emptyToNull(pi.paymentLink),
    note: emptyToNull(pi.note),
    created_by: ctx.user.id,
  });
  return error ? null : id;
}

const PAYMENT_COLUMNS = {
  method: "method",
  payee: "payee",
  pixKeyType: "pix_key_type",
  pixKey: "pix_key",
  bankName: "bank_name",
  bankCode: "bank_code",
  branchNumber: "branch_number",
  accountNumber: "account_number",
  digitableLine: "digitable_line",
  paymentLink: "payment_link",
  note: "note",
} as const;

// Muda só o informado: o resto vem dos dados já salvos, que exigem permissão
// para ler. Sem ela, recusa em vez de apagar o que a pessoa não vê.
async function mergePaymentData(
  ctx: MemberContext,
  currentId: string | null | undefined,
  informed: NonNullable<ExpenseData["paymentInstruction"]>
): Promise<
  { error: string } | { data: NonNullable<ExpenseData["paymentInstruction"]> }
> {
  if (!currentId) return { data: informed };
  const columns: string = Object.values(PAYMENT_COLUMNS).join(", ");
  const { data: saved } = await ctx.supabase
    .from("payment_instructions")
    .select(columns)
    .eq("id", currentId)
    .maybeSingle();
  if (!saved) {
    return {
      error:
        "Este lançamento já tem dados de pagamento e você não tem permissão para vê-los, então não dá para alterá-los.",
    };
  }
  const row = saved as unknown as Record<string, string | null>;
  return {
    data: Object.fromEntries(
      Object.entries(PAYMENT_COLUMNS).map(([key, column]) => [
        key,
        informed[key as keyof typeof PAYMENT_COLUMNS] ??
          row[column] ??
          undefined,
      ])
    ) as NonNullable<ExpenseData["paymentInstruction"]>,
  };
}

// Cria a despesa (única, recorrente ou parcelada). `reuseInstructionId`
// mantém a instrução de pagamento de uma série refeita.
async function insertExpense(
  ctx: MemberContext,
  d: ExpenseData,
  reuseInstructionId?: string | null
): Promise<Inserted> {
  // Cartão: o vencimento vem do cadastro lido no servidor, não do cliente.
  let dueDate = d.dueDate;
  if (d.cardId) {
    const { data: card } = await ctx.supabase
      .from("payment_methods")
      .select("closing_day, due_day")
      .eq("id", d.cardId)
      .eq("workspace_id", ctx.workspace.id)
      .eq("kind", "credit")
      .is("archived_at", null)
      .maybeSingle();
    if (!card?.closing_day || !card.due_day) {
      return { error: "Cartão não encontrado. Atualize a página." };
    }
    dueDate = cardDueDate(d.dueDate, card.closing_day, card.due_day);
  }

  // Instrução de pagamento opcional (criada antes, vinculada depois).
  let paymentInstructionId: string | null = reuseInstructionId ?? null;
  const pi = d.paymentInstruction;
  const hasInstruction =
    !reuseInstructionId &&
    pi &&
    Object.values(pi).some((value) => value && value !== "");
  if (hasInstruction) {
    paymentInstructionId = await insertPaymentInstruction(ctx, pi);
    if (!paymentInstructionId) return { error: GENERIC_ERROR };
  }

  const common = {
    workspace_id: ctx.workspace.id,
    nature: "consumer_expense",
    description: d.description,
    category_id: d.categoryId,
    account_id: emptyToNull(d.accountId),
    payment_instruction_id: paymentInstructionId,
    ...(d.cardId ? { payment_method_id: d.cardId } : {}),
    ...(d.note ? { note: d.note } : {}),
    created_by: ctx.user.id,
  };

  const paidDate = d.paidDate || dueDate;
  let createdTransactionId: string | undefined;
  let createdSeriesId: string | undefined;

  if (d.recurrence === "none") {
    const { data, error } = await ctx.supabase
      .from("transactions")
      .insert({
        ...common,
        planned_amount: d.plannedAmount,
        competence_month: monthOf(dueDate),
        due_date: dueDate,
        ...(d.cardId ? { purchase_date: d.dueDate } : {}),
        ...(d.paid
          ? {
              status: "realized",
              actual_amount: d.plannedAmount,
              realized_date: paidDate,
            }
          : { status: "planned" }),
      })
      .select("id")
      .single();
    if (error || !data) return { error: GENERIC_ERROR };
    createdTransactionId = data.id;

    await ctx.supabase.from("audit_logs").insert({
      workspace_id: ctx.workspace.id,
      user_id: ctx.user.id,
      action: "transaction.created",
      entity_type: "transaction",
      entity_id: data.id,
      summary: `Despesa "${d.description}" criada${d.paid ? " já paga" : ""}`,
    });
  } else {
    const result = await createSeries(
      ctx,
      {
        ...common,
        nature: "consumer_expense",
        planned_amount: d.recurrence === "installment" ? null : d.plannedAmount,
        first_due_date: dueDate,
      },
      { recurrence: d.recurrence, installmentCount: d.installmentCount },
      d.plannedAmount
    );
    if (result.error) return { error: result.error };
    createdSeriesId = result.seriesId;

    await ctx.supabase.from("audit_logs").insert({
      workspace_id: ctx.workspace.id,
      user_id: ctx.user.id,
      action: "series.created",
      entity_type: "transaction_series",
      summary: `Série de despesa "${d.description}" criada`,
    });

    // Parcelas compartilham a data da compra; em recorrências, só a 1ª.
    if (d.cardId && result.seriesId) {
      const query = ctx.supabase
        .from("transactions")
        .update({ purchase_date: d.dueDate })
        .eq("series_id", result.seriesId)
        .eq("workspace_id", ctx.workspace.id);
      await (d.recurrence === "installment"
        ? query
        : query.eq("installment_number", 1));
    }

    if (d.paid && result.seriesId) {
      const paid = await realizeFirstOccurrence(ctx, result.seriesId, paidDate);
      if (!paid) {
        return {
          error:
            "A despesa foi criada, mas não foi possível marcá-la como paga. Use o botão Pagar na lista.",
        };
      }
    }
  }

  return {
    ok: true,
    seriesId: createdSeriesId,
    transactionId: createdTransactionId,
  };
}

export type SeriesDraft = {
  description: string;
  categoryId: string;
  accountId: string;
  plannedAmount: string;
  dueDate: string;
  recurrence: string;
  installmentCount: number | null;
  cardId: string;
  note: string;
};

// Dados da série de uma ocorrência, para refazê-la. Só séries sem nenhum
// pagamento podem ser refeitas (senão o histórico seria duplicado).
export async function getExpenseSeriesDraft(
  input: unknown
): Promise<{ error: string } | { success: true; draft: SeriesDraft }> {
  const parsed = transactionIdSchema.safeParse(input);
  if (!parsed.success) return { error: GENERIC_ERROR };
  const ctx = await requireMemberContext();
  if (!ctx) return { error: GENERIC_ERROR };

  const { data: tx } = await ctx.supabase
    .from("transactions")
    .select("series_id")
    .eq("id", parsed.data.transactionId)
    .eq("workspace_id", ctx.workspace.id)
    .is("deleted_at", null)
    .maybeSingle();
  if (!tx?.series_id) return { error: GENERIC_ERROR };

  const loaded = await loadSeries(ctx, tx.series_id);
  if (!loaded.series) return { error: loaded.error ?? GENERIC_ERROR };
  const { series, first } = loaded;

  const cardId = series.payment_method_id ?? "";
  const dueDate =
    cardId && first.purchase_date ? first.purchase_date : series.first_due_date;
  const isInstallment = series.kind === "installment";

  return {
    success: true,
    draft: {
      description: series.description,
      categoryId: series.category_id ?? "",
      accountId: series.account_id ?? "",
      plannedAmount: moneyText(
        isInstallment ? series.total_amount : series.planned_amount
      ),
      dueDate,
      recurrence: isInstallment ? "installment" : series.frequency,
      installmentCount: isInstallment ? series.installment_count : null,
      cardId,
      note: series.note ?? "",
    },
  };
}

// O PostgREST devolve numeric como número JSON: normaliza para "100.50"
// (texto, sem cálculo) que o formulário sabe ler.
function moneyText(value: unknown): string {
  const [int, frac = ""] = String(value ?? "0").split(".");
  return `${int}.${frac.padEnd(2, "0")}`;
}

function deleteSeriesError(message: string): string {
  if (message.includes("not_authorized")) {
    return "Você não tem permissão para refazer esta despesa.";
  }
  if (message.includes("series_has_payments")) {
    return "Esta série já tem pagamentos. Reabra as parcelas pagas para refazê-la inteira.";
  }
  return GENERIC_ERROR;
}

async function loadSeries(ctx: MemberContext, seriesId: string) {
  const { data: series } = await ctx.supabase
    .from("transaction_series")
    .select(
      "id, nature, kind, frequency, description, category_id, account_id, planned_amount, total_amount, installment_count, first_due_date, payment_method_id, payment_instruction_id, note"
    )
    .eq("id", seriesId)
    .eq("workspace_id", ctx.workspace.id)
    .is("deleted_at", null)
    .maybeSingle();
  if (!series) return { error: GENERIC_ERROR };
  // Refazer cria despesas: numa receita ou dívida, trocaria o tipo de tudo.
  if (series.nature !== "consumer_expense") {
    return {
      error:
        "Só uma despesa pode ser refeita inteira. Edite os lançamentos um a um.",
    };
  }

  const { data: rows } = await ctx.supabase
    .from("transactions")
    .select("id, status, purchase_date, due_date")
    .eq("series_id", seriesId)
    .eq("workspace_id", ctx.workspace.id)
    .is("deleted_at", null)
    .order("due_date", { ascending: true });
  if (!rows || rows.length === 0) return { error: GENERIC_ERROR };

  if (
    rows.some(
      (r) => r.status === "realized" || r.status === "partially_realized"
    )
  ) {
    return {
      error:
        "Esta série já tem pagamentos. Reabra as parcelas pagas (menu ⋮ → Reabrir) para refazê-la inteira.",
    };
  }
  return { series, first: rows[0], rows };
}

// Refaz a série inteira: cria a nova programação e remove a antiga (exclusão
// lógica). Se a remoção falhar, a nova é desfeita para não duplicar.
export async function rebuildExpenseSeries(
  input: unknown
): Promise<ActionResult> {
  const raw = (input ?? {}) as { transactionId?: string };
  const idParsed = transactionIdSchema.safeParse({
    transactionId: raw.transactionId,
  });
  const parsed = createExpenseSchema.safeParse({
    ...(input as object),
    paid: false,
    paidDate: "",
  });
  if (!idParsed.success || !parsed.success) {
    return {
      error:
        (!parsed.success && parsed.error.issues[0]?.message) ||
        "Dados inválidos. Revise os campos.",
    };
  }
  const ctx = await requireMemberContext();
  if (!ctx) return { error: GENERIC_ERROR };

  const { data: tx } = await ctx.supabase
    .from("transactions")
    .select("series_id")
    .eq("id", idParsed.data.transactionId)
    .eq("workspace_id", ctx.workspace.id)
    .is("deleted_at", null)
    .maybeSingle();
  if (!tx?.series_id) return { error: GENERIC_ERROR };

  const loaded = await loadSeries(ctx, tx.series_id);
  if (!loaded.series) return { error: loaded.error ?? GENERIC_ERROR };
  const { series } = loaded;

  // Confere permissão e pagamentos antes de criar qualquer coisa.
  const { error: checkError } = await ctx.supabase.rpc(
    "remove_series_for_rebuild",
    {
      p_series_id: series.id,
      p_dry_run: true,
    }
  );
  if (checkError) return { error: deleteSeriesError(checkError.message) };

  // Compra no cartão não leva instrução de pagamento (é paga na fatura).
  // Dados novos substituem os da série; sem eles, os antigos continuam.
  const informed = Object.values(parsed.data.paymentInstruction ?? {}).some(
    (value) => value !== undefined
  );
  let paymentData = parsed.data.paymentInstruction;
  if (informed && paymentData) {
    const merged = await mergePaymentData(
      ctx,
      series.payment_instruction_id,
      paymentData
    );
    if ("error" in merged) return merged;
    paymentData = merged.data;
  }
  const created = await insertExpense(
    ctx,
    {
      ...parsed.data,
      paymentInstruction: paymentData,
      note: parsed.data.note ?? series.note ?? undefined,
    },
    parsed.data.cardId || informed ? null : series.payment_instruction_id
  );
  if ("error" in created) {
    revalidateAll();
    return { error: created.error };
  }

  const { error: deleteError } = await ctx.supabase.rpc(
    "remove_series_for_rebuild",
    {
      p_series_id: series.id,
    }
  );
  if (deleteError) {
    revalidateAll();
    return {
      error:
        "A nova programação foi criada, mas a antiga não pôde ser removida. Exclua a antiga manualmente para não duplicar.",
    };
  }

  await ctx.supabase.from("audit_logs").insert({
    workspace_id: ctx.workspace.id,
    user_id: ctx.user.id,
    action: "series.rebuilt",
    entity_type: "transaction_series",
    entity_id: series.id,
    summary: `Série "${series.description}" refeita`,
  });

  revalidateAll();
  return { success: true };
}

export async function createIncome(input: unknown): Promise<ActionResult> {
  const parsed = createIncomeSchema.safeParse(input);
  if (!parsed.success) {
    return {
      error:
        parsed.error.issues[0]?.message ?? "Dados inválidos. Revise os campos.",
    };
  }
  const ctx = await requireMemberContext();
  if (!ctx) return { error: GENERIC_ERROR };

  const d = parsed.data;
  const usesGross = !!d.grossPlanned;

  const amounts = usesGross
    ? {
        gross_amount_planned: d.grossPlanned,
        tax_amount_planned: d.taxPlanned || "0",
        social_security_amount_planned: d.socialSecurityPlanned || "0",
        fee_amount_planned: d.feePlanned || "0",
        commission_amount_planned: d.commissionPlanned || "0",
        other_deductions_amount_planned: d.otherDeductionsPlanned || "0",
      }
    : { planned_amount: d.plannedAmount };

  const common = {
    workspace_id: ctx.workspace.id,
    nature: "income",
    description: d.description,
    income_class: d.incomeClass,
    category_id: emptyToNull(d.categoryId),
    account_id: emptyToNull(d.accountId),
    note: emptyToNull(d.note),
    created_by: ctx.user.id,
  };

  if (d.recurrence === "none") {
    const { data, error } = await ctx.supabase
      .from("transactions")
      .insert({
        ...common,
        ...amounts,
        competence_month: monthOf(d.dueDate),
        due_date: d.dueDate,
        status: "planned",
      })
      .select("id")
      .single();
    if (error || !data) return { error: GENERIC_ERROR };

    await ctx.supabase.from("audit_logs").insert({
      workspace_id: ctx.workspace.id,
      user_id: ctx.user.id,
      action: "transaction.created",
      entity_type: "transaction",
      entity_id: data.id,
      summary: `Receita "${d.description}" criada`,
    });
  } else {
    const result = await createSeries(
      ctx,
      {
        ...common,
        ...(d.recurrence === "installment" && !usesGross ? {} : amounts),
        first_due_date: d.dueDate,
      },
      { recurrence: d.recurrence, installmentCount: d.installmentCount },
      d.plannedAmount || d.grossPlanned || null
    );
    if (result.error) return { error: result.error };

    await ctx.supabase.from("audit_logs").insert({
      workspace_id: ctx.workspace.id,
      user_id: ctx.user.id,
      action: "series.created",
      entity_type: "transaction_series",
      summary: `Série de receita "${d.description}" criada`,
    });
  }

  revalidateAll();
  return { success: true };
}

// Baixar o previsto até o valor já pago quita o lançamento; sem isto ele
// ficaria "parcial" para sempre, sem nada a pagar.
async function closeIfFullyPaid(
  ctx: MemberContext,
  row: {
    id: string;
    status: string;
    planned_amount: unknown;
    actual_amount: unknown;
  }
): Promise<void> {
  if (row.status !== "partially_realized") return;
  if (row.planned_amount === null || row.actual_amount === null) return;
  const planned = decimalToCents(String(row.planned_amount));
  if (decimalToCents(String(row.actual_amount)) < planned) return;
  await ctx.supabase
    .from("transactions")
    .update({ status: "realized", updated_by: ctx.user.id })
    .eq("id", row.id)
    .eq("workspace_id", ctx.workspace.id);
}

// Edita um lançamento previsto de despesa (a ocorrência informada; séries e
// instruções de pagamento seguem seus próprios fluxos). O realizado, quando já
// registrado, é preservado — só os campos previstos são alterados.
export async function updateExpense(input: unknown): Promise<ActionResult> {
  const parsed = updateExpenseSchema.safeParse(input);
  if (!parsed.success) {
    return {
      error:
        parsed.error.issues[0]?.message ?? "Dados inválidos. Revise os campos.",
    };
  }
  const ctx = await requireMemberContext();
  if (!ctx) return { error: GENERIC_ERROR };

  const d = parsed.data;
  const pi = d.paymentInstruction;
  let paymentInstructionId: string | null = null;
  if (pi && Object.values(pi).some((value) => value !== undefined)) {
    const { data: tx } = await ctx.supabase
      .from("transactions")
      .select("payment_instruction_id")
      .eq("id", d.transactionId)
      .eq("workspace_id", ctx.workspace.id)
      .in("status", OPEN_STATUSES)
      .maybeSingle();
    if (!tx) return { error: NOT_OPEN_ERROR };
    const merged = await mergePaymentData(ctx, tx.payment_instruction_id, pi);
    if ("error" in merged) return merged;
    paymentInstructionId = await insertPaymentInstruction(ctx, merged.data);
    if (!paymentInstructionId) return { error: GENERIC_ERROR };
  }
  const { data, error } = await ctx.supabase
    .from("transactions")
    .update({
      ...(d.note === undefined ? {} : { note: emptyToNull(d.note) }),
      ...(paymentInstructionId
        ? { payment_instruction_id: paymentInstructionId }
        : {}),
      description: d.description,
      category_id: d.categoryId,
      // Subcategoria saiu da interface; limpar evita conflito com a nova
      // categoria (o banco exige que uma pertença à outra).
      subcategory_id: null,
      account_id: emptyToNull(d.accountId),
      planned_amount: d.plannedAmount,
      due_date: d.dueDate,
      competence_month: monthOf(d.dueDate),
      updated_by: ctx.user.id,
    })
    .eq("id", d.transactionId)
    .eq("workspace_id", ctx.workspace.id)
    .eq("nature", "consumer_expense")
    .in("status", OPEN_STATUSES)
    .select("id, status, planned_amount, actual_amount")
    .maybeSingle();
  if (error) return { error: GENERIC_ERROR };
  if (!data) return { error: NOT_OPEN_ERROR };
  await closeIfFullyPaid(ctx, data);

  await ctx.supabase.from("audit_logs").insert({
    workspace_id: ctx.workspace.id,
    user_id: ctx.user.id,
    action: "transaction.updated",
    entity_type: "transaction",
    entity_id: d.transactionId,
    summary: `Despesa "${d.description}" editada`,
  });

  revalidateAll();
  return { success: true };
}

// Edita um lançamento previsto de receita (a ocorrência informada). Aceita o
// líquido direto ou bruto + descontos; o líquido é derivado no banco.
export async function updateIncome(input: unknown): Promise<ActionResult> {
  const parsed = updateIncomeSchema.safeParse(input);
  if (!parsed.success) {
    return {
      error:
        parsed.error.issues[0]?.message ?? "Dados inválidos. Revise os campos.",
    };
  }
  const ctx = await requireMemberContext();
  if (!ctx) return { error: GENERIC_ERROR };

  const d = parsed.data;
  const usesGross = !!d.grossPlanned;

  // Zera explicitamente o modo não usado para trocas líquido↔bruto seguras.
  const amounts = usesGross
    ? {
        gross_amount_planned: d.grossPlanned,
        tax_amount_planned: d.taxPlanned || "0",
        social_security_amount_planned: d.socialSecurityPlanned || "0",
        fee_amount_planned: d.feePlanned || "0",
        commission_amount_planned: d.commissionPlanned || "0",
        other_deductions_amount_planned: d.otherDeductionsPlanned || "0",
      }
    : {
        planned_amount: d.plannedAmount,
        gross_amount_planned: null,
        tax_amount_planned: 0,
        social_security_amount_planned: 0,
        fee_amount_planned: 0,
        commission_amount_planned: 0,
        other_deductions_amount_planned: 0,
      };

  const { data, error } = await ctx.supabase
    .from("transactions")
    .update({
      description: d.description,
      income_class: d.incomeClass,
      category_id: emptyToNull(d.categoryId),
      account_id: emptyToNull(d.accountId),
      due_date: d.dueDate,
      competence_month: monthOf(d.dueDate),
      note: emptyToNull(d.note),
      updated_by: ctx.user.id,
      ...amounts,
    })
    .eq("id", d.transactionId)
    .eq("workspace_id", ctx.workspace.id)
    .eq("nature", "income")
    .in("status", OPEN_STATUSES)
    .select("id, status, planned_amount, actual_amount")
    .maybeSingle();
  if (error) return { error: GENERIC_ERROR };
  if (!data) return { error: NOT_OPEN_ERROR };
  await closeIfFullyPaid(ctx, data);

  await ctx.supabase.from("audit_logs").insert({
    workspace_id: ctx.workspace.id,
    user_id: ctx.user.id,
    action: "transaction.updated",
    entity_type: "transaction",
    entity_id: d.transactionId,
    summary: `Receita "${d.description}" editada`,
  });

  revalidateAll();
  return { success: true };
}

// Marca recebido/pago. `partial` mantém o lançamento em aberto; sem ele o
// lançamento é quitado, mesmo que o total pago fique abaixo do planejado.
// O planejado nunca é alterado.
export async function markRealized(input: unknown): Promise<ActionResult> {
  const parsed = markRealizedSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? GENERIC_ERROR };
  }
  const ctx = await requireMemberContext();
  if (!ctx) return { error: GENERIC_ERROR };

  const d = parsed.data;
  const { data: current } = await ctx.supabase
    .from("transactions")
    .select("status")
    .eq("id", d.transactionId)
    .eq("workspace_id", ctx.workspace.id)
    .maybeSingle();
  if (!current || !OPEN_STATUSES.includes(current.status)) {
    return { error: NOT_OPEN_ERROR };
  }
  const hasAmount = Number(d.amount) > 0;
  const addInstallment = () =>
    ctx.supabase.from("transaction_installments").insert({
      workspace_id: ctx.workspace.id,
      transaction_id: d.transactionId,
      amount: d.amount,
      paid_at: d.date,
      created_by: ctx.user.id,
    });

  if (d.partial) {
    if (!hasAmount) return { error: "Informe um valor maior que zero." };
    const { error } = await addInstallment();
    if (error) return { error: GENERIC_ERROR };
  } else {
    const { count, error: countError } = await ctx.supabase
      .from("transaction_installments")
      .select("id", { count: "exact", head: true })
      .eq("transaction_id", d.transactionId)
      .eq("workspace_id", ctx.workspace.id);
    if (countError) return { error: GENERIC_ERROR };
    if (count && d.grossActual) {
      return {
        error:
          "Já houve recebimento parcial: informe só o valor que falta, sem bruto e descontos.",
      };
    }

    const update: Record<string, unknown> = {
      status: "realized",
      updated_by: ctx.user.id,
    };

    if (count) {
      // Já houve parciais: este valor soma a elas (o total é calculado pelo
      // banco) e a quitação só muda o status.
      if (hasAmount) {
        const { error } = await addInstallment();
        if (error) return { error: GENERIC_ERROR };
      }
    } else {
      update.realized_date = d.date;
      if (d.grossActual) {
        update.gross_amount_actual = d.grossActual;
        update.tax_amount_actual = d.taxActual || "0";
        update.social_security_amount_actual = d.socialSecurityActual || "0";
        update.fee_amount_actual = d.feeActual || "0";
        update.commission_amount_actual = d.commissionActual || "0";
        update.other_deductions_amount_actual = d.otherDeductionsActual || "0";
      } else {
        update.actual_amount = d.amount;
      }
    }

    const { data, error } = await ctx.supabase
      .from("transactions")
      .update(update)
      .eq("id", d.transactionId)
      .eq("workspace_id", ctx.workspace.id)
      .select("id")
      .maybeSingle();
    if (error || !data) return { error: GENERIC_ERROR };
  }

  await ctx.supabase.from("audit_logs").insert({
    workspace_id: ctx.workspace.id,
    user_id: ctx.user.id,
    action: d.partial
      ? "transaction.partially_realized"
      : "transaction.realized",
    entity_type: "transaction",
    entity_id: d.transactionId,
    summary: d.partial
      ? "Recebimento/pagamento parcial registrado"
      : "Lançamento marcado como realizado",
  });

  revalidateAll();
  return { success: true };
}

function centsToDecimal(cents: bigint): string {
  const abs = cents < 0n ? -cents : cents;
  const frac = String(abs % 100n).padStart(2, "0");
  return `${cents < 0n ? "-" : ""}${abs / 100n}.${frac}`;
}

// Paga a fatura: quita todas as despesas em aberto do cartão no mês. O que já
// foi pago em parte entra pelo restante; o planejado nunca muda.
export async function payCardInvoice(
  input: unknown
): Promise<{ error: string } | { success: true; count: number }> {
  const parsed = payCardInvoiceSchema.safeParse(input);
  if (!parsed.success) return { error: GENERIC_ERROR };
  const ctx = await requireMemberContext();
  if (!ctx) return { error: GENERIC_ERROR };
  const { cardId, month, date } = parsed.data;

  const { data: rows, error } = await ctx.supabase
    .from("transactions")
    .select("id, status, planned_amount, actual_amount")
    .eq("workspace_id", ctx.workspace.id)
    .eq("payment_method_id", cardId)
    .eq("competence_month", `${month}-01`)
    .eq("nature", "consumer_expense")
    .is("deleted_at", null)
    .in("status", ["planned", "pending", "overdue", "partially_realized"]);
  if (error) return { error: GENERIC_ERROR };
  if (!rows || rows.length === 0) {
    return { error: "Não há despesas em aberto neste cartão no mês." };
  }

  let paid = 0;
  for (const row of rows) {
    if (row.planned_amount === null) continue;
    const planned = decimalToCents(String(row.planned_amount));
    const done = decimalToCents(String(row.actual_amount ?? "0"));

    if (row.actual_amount !== null && done > 0n) {
      // Já tem pagamentos: soma o restante e só então encerra.
      if (planned > done) {
        const { error: partError } = await ctx.supabase
          .from("transaction_installments")
          .insert({
            workspace_id: ctx.workspace.id,
            transaction_id: row.id,
            amount: centsToDecimal(planned - done),
            paid_at: date,
            created_by: ctx.user.id,
          });
        if (partError) continue;
      }
      const { error: closeError } = await ctx.supabase
        .from("transactions")
        .update({ status: "realized", updated_by: ctx.user.id })
        .eq("id", row.id)
        .eq("workspace_id", ctx.workspace.id);
      if (!closeError) paid += 1;
    } else {
      const { error: payError } = await ctx.supabase
        .from("transactions")
        .update({
          status: "realized",
          actual_amount: row.planned_amount,
          realized_date: date,
          updated_by: ctx.user.id,
        })
        .eq("id", row.id)
        .eq("workspace_id", ctx.workspace.id);
      if (!payError) paid += 1;
    }
  }

  await ctx.supabase.from("audit_logs").insert({
    workspace_id: ctx.workspace.id,
    user_id: ctx.user.id,
    action: "card.invoice_paid",
    entity_type: "payment_method",
    entity_id: cardId,
    summary: `Fatura ${month.slice(5)}/${month.slice(0, 4)} paga (${paid} de ${rows.length} despesas)`,
  });

  revalidateAll();
  if (paid < rows.length) {
    return {
      error: `Só ${paid} de ${rows.length} despesas foram pagas. Confira a lista e tente de novo.`,
    };
  }
  return { success: true, count: paid };
}

// Desfaz uma baixa feita por engano: apaga os pagamentos registrados e devolve
// o lançamento a "previsto" (ou "atrasado", se já venceu). O planejado nunca
// foi alterado, então volta exatamente como estava. Fica no log de auditoria.
export async function reopenTransaction(input: unknown): Promise<ActionResult> {
  const parsed = transactionIdSchema.safeParse(input);
  if (!parsed.success) return { error: GENERIC_ERROR };
  const ctx = await requireMemberContext();
  if (!ctx) return { error: GENERIC_ERROR };

  const result = await reopenOne(ctx, parsed.data.transactionId);
  if ("error" in result) return result;
  revalidateAll();
  return { success: true };
}

// Reabre todas as despesas pagas de um cartão no mês (desfaz "Pagar fatura").
export async function reopenCardInvoice(
  input: unknown
): Promise<{ error: string } | { success: true; count: number }> {
  const parsed = cardInvoiceSchema.safeParse(input);
  if (!parsed.success) return { error: GENERIC_ERROR };
  const ctx = await requireMemberContext();
  if (!ctx) return { error: GENERIC_ERROR };
  const { cardId, month } = parsed.data;

  const { data: rows, error } = await ctx.supabase
    .from("transactions")
    .select("id")
    .eq("workspace_id", ctx.workspace.id)
    .eq("payment_method_id", cardId)
    .eq("competence_month", `${month}-01`)
    .eq("nature", "consumer_expense")
    .is("deleted_at", null)
    .in("status", ["realized", "partially_realized"]);
  if (error) return { error: GENERIC_ERROR };
  if (!rows || rows.length === 0) {
    return { error: "Não há despesas pagas neste cartão no mês." };
  }

  let reopened = 0;
  let firstError: string | undefined;
  for (const row of rows) {
    const result = await reopenOne(ctx, row.id);
    if ("error" in result) firstError ??= result.error;
    else reopened += 1;
  }

  await ctx.supabase.from("audit_logs").insert({
    workspace_id: ctx.workspace.id,
    user_id: ctx.user.id,
    action: "card.invoice_reopened",
    entity_type: "payment_method",
    entity_id: cardId,
    summary: `Fatura ${month.slice(5)}/${month.slice(0, 4)} reaberta (${reopened} de ${rows.length} despesas)`,
  });

  revalidateAll();
  if (reopened < rows.length) {
    return {
      error:
        `Só ${reopened} de ${rows.length} despesas foram reabertas. ${firstError ?? ""}`.trim(),
    };
  }
  return { success: true, count: reopened };
}

async function reopenOne(
  ctx: MemberContext,
  id: string
): Promise<{ error: string } | { success: true }> {
  const { data: tx, error: txError } = await ctx.supabase
    .from("transactions")
    .select(
      "id, status, due_date, realized_date, actual_amount, closed_by_payoff"
    )
    .eq("id", id)
    .eq("workspace_id", ctx.workspace.id)
    .is("deleted_at", null)
    .maybeSingle();
  if (txError || !tx) return { error: GENERIC_ERROR };
  if (tx.closed_by_payoff) return { error: CLOSED_BY_PAYOFF };
  if (tx.status !== "realized" && tx.status !== "partially_realized") {
    return { error: "Só é possível reabrir lançamentos já pagos." };
  }

  const { data: parts, error: partsError } = await ctx.supabase
    .from("transaction_installments")
    .select("id")
    .eq("transaction_id", id)
    .eq("workspace_id", ctx.workspace.id);
  if (partsError) return { error: GENERIC_ERROR };

  if (parts && parts.length > 0) {
    const { data: removed, error } = await ctx.supabase
      .from("transaction_installments")
      .delete()
      .eq("transaction_id", id)
      .eq("workspace_id", ctx.workspace.id)
      .select("id");
    if (error || (removed?.length ?? 0) < parts.length) {
      return {
        error: "Você não tem permissão para desfazer pagamentos registrados.",
      };
    }
  }

  const today = todayISO();
  // Lançado já pago (projeto) não tinha vencimento: fica com a data do
  // pagamento desfeito, para não sumir das listas por período.
  const dueDate: string | null = tx.due_date ?? tx.realized_date;
  const { data, error } = await ctx.supabase
    .from("transactions")
    .update({
      ...(tx.due_date ? {} : { due_date: dueDate }),
      status: dueDate && dueDate < today ? "overdue" : "planned",
      actual_amount: null,
      realized_date: null,
      gross_amount_actual: null,
      tax_amount_actual: 0,
      social_security_amount_actual: 0,
      fee_amount_actual: 0,
      commission_amount_actual: 0,
      other_deductions_amount_actual: 0,
      updated_by: ctx.user.id,
    })
    .eq("id", id)
    .eq("workspace_id", ctx.workspace.id)
    .select("id")
    .maybeSingle();
  if (error || !data) return { error: GENERIC_ERROR };

  await ctx.supabase.from("audit_logs").insert({
    workspace_id: ctx.workspace.id,
    user_id: ctx.user.id,
    action: "transaction.reopened",
    entity_type: "transaction",
    entity_id: id,
    summary: `Baixa desfeita (valor registrado: ${tx.actual_amount ?? "0"})`,
  });

  return { success: true };
}

// A tela esconde os botões inválidos, mas quem vale é o filtro de `from`.
async function setStatus(
  transactionId: string,
  status: string,
  from: string[],
  blockedMessage: string,
  auditAction: string,
  auditSummary: string
): Promise<ActionResult> {
  const ctx = await requireMemberContext();
  if (!ctx) return { error: GENERIC_ERROR };

  const { data, error } = await ctx.supabase
    .from("transactions")
    .update({ status, updated_by: ctx.user.id })
    .eq("id", transactionId)
    .eq("workspace_id", ctx.workspace.id)
    .in("status", from)
    .select("id")
    .maybeSingle();
  if (error) return { error: GENERIC_ERROR };
  if (!data) return { error: blockedMessage };

  await ctx.supabase.from("audit_logs").insert({
    workspace_id: ctx.workspace.id,
    user_id: ctx.user.id,
    action: auditAction,
    entity_type: "transaction",
    entity_id: transactionId,
    summary: auditSummary,
  });

  revalidateAll();
  return { success: true };
}

export async function setNoDemand(input: unknown): Promise<ActionResult> {
  const parsed = transactionIdSchema.safeParse(input);
  if (!parsed.success) return { error: GENERIC_ERROR };
  return setStatus(
    parsed.data.transactionId,
    "no_demand",
    UNPAID_STATUSES,
    "Há um pagamento registrado. Reabra a despesa antes de marcar sem demanda.",
    "transaction.no_demand",
    "Despesa marcada como sem demanda"
  );
}

export async function reactivateTransaction(
  input: unknown
): Promise<ActionResult> {
  const parsed = transactionIdSchema.safeParse(input);
  if (!parsed.success) return { error: GENERIC_ERROR };
  const ctx = await requireMemberContext();
  if (!ctx) return { error: GENERIC_ERROR };
  const { data: tx } = await ctx.supabase
    .from("transactions")
    .select("closed_by_payoff")
    .eq("id", parsed.data.transactionId)
    .eq("workspace_id", ctx.workspace.id)
    .maybeSingle();
  if (tx?.closed_by_payoff) return { error: CLOSED_BY_PAYOFF };
  return setStatus(
    parsed.data.transactionId,
    "planned",
    ["no_demand", "canceled"],
    NOT_OPEN_ERROR,
    "transaction.reactivated",
    "Lançamento reativado"
  );
}

export async function cancelTransaction(input: unknown): Promise<ActionResult> {
  const parsed = transactionIdSchema.safeParse(input);
  if (!parsed.success) return { error: GENERIC_ERROR };
  return setStatus(
    parsed.data.transactionId,
    "canceled",
    UNPAID_STATUSES,
    "Há um pagamento registrado. Reabra o lançamento antes de cancelar.",
    "transaction.canceled",
    "Lançamento cancelado"
  );
}

export async function postponeTransaction(
  input: unknown
): Promise<ActionResult> {
  const parsed = postponeSchema.safeParse(input);
  if (!parsed.success) return { error: GENERIC_ERROR };
  const ctx = await requireMemberContext();
  if (!ctx) return { error: GENERIC_ERROR };

  const { data, error } = await ctx.supabase
    .from("transactions")
    .update({
      due_date: parsed.data.dueDate,
      competence_month: monthOf(parsed.data.dueDate),
      // Se já houver valor pago, o banco mantém "parcialmente paga".
      status: "planned",
      updated_by: ctx.user.id,
    })
    .eq("id", parsed.data.transactionId)
    .eq("workspace_id", ctx.workspace.id)
    .in("status", OPEN_STATUSES)
    .select("id")
    .maybeSingle();
  if (error) return { error: GENERIC_ERROR };
  if (!data) return { error: NOT_OPEN_ERROR };

  await ctx.supabase.from("audit_logs").insert({
    workspace_id: ctx.workspace.id,
    user_id: ctx.user.id,
    action: "transaction.postponed",
    entity_type: "transaction",
    entity_id: parsed.data.transactionId,
    summary: `Vencimento adiado para ${parsed.data.dueDate}`,
  });

  revalidateAll();
  return { success: true };
}

export async function duplicateTransaction(
  input: unknown
): Promise<ActionResult> {
  const parsed = transactionIdSchema.safeParse(input);
  if (!parsed.success) return { error: GENERIC_ERROR };
  const ctx = await requireMemberContext();
  if (!ctx) return { error: GENERIC_ERROR };

  const { data: original } = await ctx.supabase
    .from("transactions")
    .select(
      `workspace_id, nature, description, category_id, subcategory_id,
       account_id, income_class, purpose_classification, planned_amount,
       gross_amount_planned, tax_amount_planned, social_security_amount_planned,
       fee_amount_planned, commission_amount_planned,
       other_deductions_amount_planned, competence_month, due_date,
       payment_method_id, payment_instruction_id, note, purchase_date,
       counter_account_id, investment_id, liability_id, asset_id, project_id,
       project_cost_category_id, series_id, debt_payment_kind`
    )
    .eq("id", parsed.data.transactionId)
    .eq("workspace_id", ctx.workspace.id)
    .maybeSingle();
  if (!original) return { error: GENERIC_ERROR };

  // A cópia sai da série; sem isto a cópia de uma parcela viraria amortização.
  const { series_id: seriesId, ...fields } = original;

  const { data, error } = await ctx.supabase
    .from("transactions")
    .insert({
      ...fields,
      debt_payment_kind:
        fields.debt_payment_kind ??
        (seriesId && fields.nature === "debt_payment" ? "installment" : null),
      description: `${original.description} (cópia)`,
      status: "planned",
      origin: "manual",
      created_by: ctx.user.id,
    })
    .select("id")
    .single();
  if (error || !data) return { error: GENERIC_ERROR };

  await ctx.supabase.from("audit_logs").insert({
    workspace_id: ctx.workspace.id,
    user_id: ctx.user.id,
    action: "transaction.duplicated",
    entity_type: "transaction",
    entity_id: data.id,
    summary: `Lançamento duplicado de ${parsed.data.transactionId}`,
  });

  revalidateAll();
  return { success: true };
}

export async function deleteTransaction(input: unknown): Promise<ActionResult> {
  const parsed = transactionIdSchema.safeParse(input);
  if (!parsed.success) return { error: GENERIC_ERROR };
  const ctx = await requireMemberContext();
  if (!ctx) return { error: GENERIC_ERROR };

  const { data, error } = await ctx.supabase.rpc("soft_delete_transaction", {
    p_id: parsed.data.transactionId,
  });

  if (error) {
    if (error.message.includes("not_authorized")) {
      return {
        error: "Você não tem permissão para excluir lançamentos.",
      };
    }
    return { error: GENERIC_ERROR };
  }
  if (!data) return { error: GENERIC_ERROR };

  revalidateAll();
  return { success: true };
}

// Exclui esta ocorrência e as próximas em aberto da mesma série, encerrando
// a recorrência (não regenera). Realizadas são preservadas.
export async function deleteTransactionSeriesFromHere(
  input: unknown
): Promise<ActionResult> {
  const parsed = transactionIdSchema.safeParse(input);
  if (!parsed.success) return { error: GENERIC_ERROR };
  const ctx = await requireMemberContext();
  if (!ctx) return { error: GENERIC_ERROR };

  const { data, error } = await ctx.supabase.rpc("soft_delete_series_from", {
    p_transaction_id: parsed.data.transactionId,
  });

  if (error) {
    if (error.message.includes("not_authorized")) {
      return { error: "Você não tem permissão para excluir lançamentos." };
    }
    return { error: GENERIC_ERROR };
  }
  if (!data) return { error: GENERIC_ERROR };

  revalidateAll();
  return { success: true };
}

export type RevealedInstruction = {
  pixKey: string | null;
  digitableLine: string | null;
  bankName: string | null;
  bankCode: string | null;
  branchNumber: string | null;
  accountNumber: string | null;
  payee: string | null;
  paymentLink: string | null;
};

// Dados completos de pagamento: auditado no banco; exige permissão.
export async function revealPaymentInstruction(
  instructionId: string
): Promise<{ error: string } | { success: true; data: RevealedInstruction }> {
  const ctx = await requireMemberContext();
  if (!ctx) return { error: GENERIC_ERROR };

  const { data, error } = await ctx.supabase.rpc("reveal_payment_instruction", {
    p_id: instructionId,
  });

  if (error) {
    if (error.message.includes("not_authorized")) {
      return {
        error: "Você não tem permissão para ver os dados completos.",
      };
    }
    return { error: GENERIC_ERROR };
  }

  const row = (data as Record<string, unknown>[] | null)?.[0];
  if (!row) return { error: GENERIC_ERROR };

  return {
    success: true,
    data: {
      pixKey: (row.pix_key as string) ?? null,
      digitableLine: (row.digitable_line as string) ?? null,
      bankName: (row.bank_name as string) ?? null,
      bankCode: (row.bank_code as string) ?? null,
      branchNumber: (row.branch_number as string) ?? null,
      accountNumber: (row.account_number as string) ?? null,
      payee: (row.payee as string) ?? null,
      paymentLink: (row.payment_link as string) ?? null,
    },
  };
}

// Transferência entre contas próprias: não é receita nem despesa e não muda
// o patrimônio; só move o saldo de uma conta para outra.
export async function createTransfer(input: unknown): Promise<ActionResult> {
  const parsed = transferSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  }
  const ctx = await requireMemberContext();
  if (!ctx) return { error: GENERIC_ERROR };

  const d = parsed.data;
  if (Number(d.amount) <= 0) {
    return { error: "Informe um valor maior que zero." };
  }
  const { data, error } = await ctx.supabase
    .from("transactions")
    .insert({
      workspace_id: ctx.workspace.id,
      nature: "transfer",
      description: d.description || "Transferência entre contas",
      account_id: d.fromAccountId,
      counter_account_id: d.toAccountId,
      planned_amount: d.amount,
      actual_amount: d.realizedNow ? d.amount : null,
      competence_month: monthOf(d.date),
      due_date: d.date,
      realized_date: d.realizedNow ? d.date : null,
      status: d.realizedNow ? "realized" : "planned",
      created_by: ctx.user.id,
    })
    .select("id")
    .single();
  if (error || !data) return { error: GENERIC_ERROR };

  await ctx.supabase.from("audit_logs").insert({
    workspace_id: ctx.workspace.id,
    user_id: ctx.user.id,
    action: "transaction.transfer_created",
    entity_type: "transaction",
    entity_id: data.id,
    summary: `Transferência de ${d.amount} entre contas`,
  });

  revalidateAll();
  return { success: true };
}

const ENTRY_PERMISSIONS = {
  debt_payment: "edit_liabilities",
  project_cost: "edit_projects",
  project_income: "edit_projects",
  consumer_financing: null,
  transfer: null,
} as const;

// Edita um lançamento em aberto que não é despesa, receita nem aporte.
export async function updateEntry(input: unknown): Promise<ActionResult> {
  const parsed = updateEntrySchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  }
  const ctx = await requireMemberContext();
  if (!ctx) return { error: GENERIC_ERROR };

  const d = parsed.data;
  const { data: current } = await ctx.supabase
    .from("transactions")
    .select("nature, account_id, counter_account_id")
    .eq("id", d.transactionId)
    .eq("workspace_id", ctx.workspace.id)
    .is("deleted_at", null)
    .maybeSingle();
  if (!current || !(current.nature in ENTRY_PERMISSIONS)) {
    return { error: "Este lançamento não pode ser editado por aqui." };
  }
  const nature = current.nature as keyof typeof ENTRY_PERMISSIONS;
  const permission = ENTRY_PERMISSIONS[nature];
  if (
    permission &&
    !resolvePermission(
      ctx.workspace.role,
      ctx.workspace.permissions,
      permission
    )
  ) {
    return { error: "Você não tem permissão para editar este lançamento." };
  }
  if (nature === "transfer") {
    const from = d.accountId ?? current.account_id;
    const to = d.counterAccountId ?? current.counter_account_id;
    if (!from) return { error: "A transferência precisa da conta de origem." };
    if (from === to) return { error: "Escolha duas contas diferentes." };
  }

  const { data, error } = await ctx.supabase
    .from("transactions")
    .update({
      description: d.description,
      planned_amount: d.plannedAmount,
      ...(d.dueDate
        ? { due_date: d.dueDate, competence_month: monthOf(d.dueDate) }
        : {}),
      ...(d.accountId === undefined
        ? {}
        : { account_id: emptyToNull(d.accountId) }),
      ...(nature === "transfer" && d.counterAccountId
        ? { counter_account_id: d.counterAccountId }
        : {}),
      ...(nature === "consumer_financing" && d.categoryId
        ? { category_id: d.categoryId, subcategory_id: null }
        : {}),
      ...(nature === "project_cost" && d.costCategoryId !== undefined
        ? { project_cost_category_id: emptyToNull(d.costCategoryId) }
        : {}),
      ...(d.note === undefined ? {} : { note: emptyToNull(d.note) }),
      updated_by: ctx.user.id,
    })
    .eq("id", d.transactionId)
    .eq("workspace_id", ctx.workspace.id)
    .in("status", OPEN_STATUSES)
    .select("id, status, planned_amount, actual_amount")
    .maybeSingle();
  if (error) return { error: GENERIC_ERROR };
  if (!data) return { error: NOT_OPEN_ERROR };
  await closeIfFullyPaid(ctx, data);

  await ctx.supabase.from("audit_logs").insert({
    workspace_id: ctx.workspace.id,
    user_id: ctx.user.id,
    action: "transaction.updated",
    entity_type: "transaction",
    entity_id: d.transactionId,
    summary: `Lançamento "${d.description}" editado`,
  });

  revalidateAll();
  return { success: true };
}

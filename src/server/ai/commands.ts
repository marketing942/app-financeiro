import { z } from "zod";

import { INCOME_CLASS_LABELS } from "@/lib/finance/labels";
import { todayISO } from "@/lib/finance/today";
import {
  amount,
  brl,
  check,
  command,
  date,
  findAccountId,
  type AiCommand,
} from "@/server/ai/command";
import { REGISTRATION_COMMANDS } from "@/server/ai/commands-cadastros";
import {
  listingCommand,
  month,
  REPORT_COMMANDS,
} from "@/server/ai/commands-listagem";
import {
  canDelete,
  CommandError,
  DEDUCTIONS,
  describeRow,
  findByName,
  getTransaction,
  INCOME_CLASSES,
  listAccounts,
  listCards,
  listCategories,
  listDebts,
  listInvestments,
  moneyText,
  namesOf,
  NATURE_LABELS,
  normalizeName,
  OPEN_STATUSES,
  parseAmount,
  TRANSACTION_COLUMNS,
  type AiContext,
  type TransactionRecord,
} from "@/server/ai/context";
import {
  createContribution,
  updateContribution,
} from "@/server/investments/actions";
import { registerLiabilityPayment } from "@/server/liabilities/actions";
import {
  cancelTransaction,
  createExpense,
  createIncome,
  createTransfer,
  deleteTransaction,
  duplicateTransaction,
  getExpenseSeriesDraft,
  deleteTransactionSeriesFromHere,
  markRealized,
  payCardInvoice,
  postponeTransaction,
  reactivateTransaction,
  rebuildExpenseSeries,
  reopenCardInvoice,
  revealPaymentInstruction,
  reopenTransaction,
  setNoDemand,
  updateEntry,
  updateExpense,
  updateIncome,
} from "@/server/transactions/actions";
import { manualSection, MANUAL_TOPICS } from "@/lib/ai/manual";

export type { AiCommand };

// Comandos que uma IA pode executar. Os de escrita chamam as MESMAS server
// actions das telas, então valem as mesmas validações e regras.

const transactionId = z
  .string()
  .uuid()
  .describe("id do lançamento (obtido em listar_lancamentos)");
const REPEAT = {
  semanal: "weekly",
  mensal: "monthly",
  bimestral: "bimonthly",
  trimestral: "quarterly",
  semestral: "semiannual",
  anual: "annual",
} as const;

const repeat = z
  .enum(Object.keys(REPEAT) as [keyof typeof REPEAT])
  .optional()
  .describe("Só para contas que se repetem (assinatura, aluguel...)");
const installments = z
  .number()
  .int()
  .min(2)
  .max(480)
  .optional()
  .describe("Número de parcelas; o valor informado é o TOTAL da compra");

const PAYMENT_METHODS = {
  pix: "pix",
  boleto: "boleto",
  transferencia: "bank_transfer",
  debito: "debit",
  dinheiro: "cash",
  debito_automatico: "auto_debit",
  outro: "other",
} as const;
const PIX_KEY_TYPES = {
  cpf: "cpf",
  cnpj: "cnpj",
  email: "email",
  telefone: "phone",
  aleatoria: "random",
} as const;

const paymentData = z
  .object({
    forma: z
      .enum(Object.keys(PAYMENT_METHODS) as [keyof typeof PAYMENT_METHODS])
      .optional(),
    favorecido: z.string().max(120).optional(),
    tipo_de_chave_pix: z
      .enum(Object.keys(PIX_KEY_TYPES) as [keyof typeof PIX_KEY_TYPES])
      .optional(),
    chave_pix: z.string().max(140).optional(),
    banco: z.string().max(80).optional(),
    agencia: z.string().max(15).optional(),
    conta_bancaria: z.string().max(30).optional(),
    linha_digitavel: z.string().max(60).optional(),
    link: z.string().max(500).optional(),
    observacao: z.string().max(300).optional(),
  })
  .optional()
  .describe(
    "Dados para pagar a conta, só se a pessoa informar (nunca número de cartão nem senha)"
  );

const incomeType = z.enum(
  Object.keys(INCOME_CLASSES) as [keyof typeof INCOME_CLASSES]
);

// Bruto e descontos de uma receita; o sistema calcula o líquido.
const incomeValues = {
  valor_bruto: amount
    .optional()
    .describe("Só receita: valor antes dos descontos"),
  imposto: amount.optional(),
  previdencia: amount.optional(),
  taxas: amount.optional(),
  comissoes: amount.optional(),
  outros_descontos: amount.optional(),
};
const BREAKDOWN_KEYS = Object.keys(
  incomeValues
) as (keyof typeof incomeValues)[];

type IncomeValues = Partial<Record<keyof typeof incomeValues, string | number>>;

const hasBreakdown = (args: IncomeValues) =>
  BREAKDOWN_KEYS.some((key) => args[key] !== undefined);

// Bruto + descontos no formato das actions: o que foi informado ou o atual.
function breakdown(
  args: IncomeValues,
  suffix: "Planned" | "Actual",
  current?: TransactionRecord
) {
  const gross =
    args.valor_bruto !== undefined
      ? parseAmount(args.valor_bruto)
      : moneyText(current?.gross_amount_planned);
  if (!gross) {
    throw new CommandError("Informe valor_bruto junto com os descontos.");
  }
  const fields = Object.entries(DEDUCTIONS).map(([name, column]) => {
    const informed = args[name as keyof typeof DEDUCTIONS];
    return [
      `${column.replace(/_(\w)/g, (_, c: string) => c.toUpperCase())}${suffix}`,
      informed !== undefined
        ? parseAmount(informed)
        : (moneyText(current?.[`${column}_amount_planned`]) ?? "0.00"),
    ];
  });
  return {
    [`gross${suffix}`]: gross,
    ...Object.fromEntries(fields),
  };
}

function paymentInstruction(data: z.output<typeof paymentData>) {
  return (
    data && {
      method: data.forma && PAYMENT_METHODS[data.forma],
      payee: data.favorecido,
      pixKeyType:
        data.tipo_de_chave_pix && PIX_KEY_TYPES[data.tipo_de_chave_pix],
      pixKey: data.chave_pix,
      bankName: data.banco,
      branchNumber: data.agencia,
      accountNumber: data.conta_bancaria,
      digitableLine: data.linha_digitavel,
      paymentLink: data.link,
      note: data.observacao,
    }
  );
}

const note = z.string().max(500).optional().describe("Observação");

async function findCard(
  ctx: AiContext,
  name: string,
  options?: { includeArchived?: boolean }
) {
  return findByName(await listCards(ctx, options), name, "cartão");
}

// Lançamentos criados por esta ação (para marcar a receita como recebida).
async function firstCreated(ctx: AiContext): Promise<TransactionRecord | null> {
  const { data: changes } = await ctx.supabase
    .from("ai_action_changes")
    .select("row_id")
    .eq("action_id", ctx.actionId!)
    .eq("table_name", "transactions")
    .eq("op", "insert");
  const ids = (changes ?? []).map((c) => c.row_id as string);
  if (ids.length === 0) return null;
  const { data } = await ctx.supabase
    .from("transactions")
    .select(TRANSACTION_COLUMNS)
    .in("id", ids)
    .order("due_date", { ascending: true })
    .limit(1)
    .maybeSingle();
  return (data as TransactionRecord | null) ?? null;
}

// ── Consultas ────────────────────────────────────────────────────────────

const obterContexto = command({
  name: "obter_contexto",
  title: "Ver cadastros do usuário",
  description:
    "Chame PRIMEIRO, antes de lançar ou editar: data de hoje, permissões e os cadastros do usuário (categorias, contas, cartões, investimentos, dívidas e projetos).",
  schema: z.object({}),
  write: false,
  async run(ctx) {
    const [
      despesa,
      receita,
      contas,
      cartoes,
      investimentos,
      dividas,
      projetos,
    ] = await Promise.all([
      listCategories(ctx, "expense"),
      listCategories(ctx, "income"),
      listAccounts(ctx),
      listCards(ctx),
      listInvestments(ctx),
      listDebts(ctx),
      namesOf(ctx, "business_projects"),
    ]);
    return {
      summary: "Cadastros consultados",
      data: {
        hoje: todayISO(),
        fuso: "America/Recife",
        espaco: ctx.workspace.name,
        pode_lancar_e_editar: ctx.canWrite,
        pode_excluir: canDelete(ctx),
        categorias_de_despesa: despesa,
        categorias_de_receita: receita,
        contas,
        cartoes: cartoes.map(({ conta_padrao_id, ...card }) => ({
          ...card,
          conta_padrao:
            contas.find((a) => a.id === conta_padrao_id)?.nome ?? null,
        })),
        investimentos,
        dividas,
        projetos,
      },
    };
  },
});

const consultarManual = command({
  name: "consultar_manual",
  title: "Consultar o manual do sistema",
  description: `Explica como o Domínio Financeiro funciona. Consulte quando tiver dúvida sobre uma regra. Tópicos: ${MANUAL_TOPICS.join(", ")}.`,
  schema: z.object({
    topico: z.enum(MANUAL_TOPICS as [string, ...string[]]).optional(),
  }),
  write: false,
  async run(_ctx, args) {
    return {
      summary: `Manual: ${args.topico ?? "visão geral"}`,
      data: { manual: manualSection(args.topico) },
    };
  },
});

// ── Lançamentos ──────────────────────────────────────────────────────────

const lancarDespesa = command({
  name: "lancar_despesa",
  title: "Lançar despesa",
  description:
    "Cria uma despesa. Se a pessoa disse que já comprou/pagou e NÃO foi no cartão de crédito, use ja_paga=true. No cartão, informe o cartão e a data da COMPRA (o sistema calcula o vencimento da fatura); compra no cartão não leva ja_paga. Não invente categoria, conta ou cartão: use os de obter_contexto e pergunte se houver dúvida.",
  schema: z.object({
    descricao: z.string().min(1).max(140),
    valor: amount,
    categoria: z.string().describe("Nome da categoria de despesa"),
    data: date
      .optional()
      .describe(
        "Vencimento (ou data da compra, no cartão). Padrão: hoje. A primeira, se repetir ou parcelar."
      ),
    cartao: z.string().optional().describe("Nome do cartão de crédito"),
    conta: z.string().optional().describe("Nome da conta de saída"),
    ja_paga: z.boolean().default(false),
    data_do_pagamento: date.optional(),
    parcelas: installments,
    repetir: repeat,
    dados_de_pagamento: paymentData,
    observacao: note,
  }),
  write: true,
  async run(ctx, args) {
    if (args.parcelas && args.repetir) {
      throw new CommandError("Use parcelas OU repetir, não os dois.");
    }
    const value = parseAmount(args.valor);
    const category = findByName(
      await listCategories(ctx, "expense"),
      args.categoria,
      "categoria de despesa"
    );
    const card = args.cartao ? await findCard(ctx, args.cartao) : null;
    const accountId =
      (await findAccountId(ctx, args.conta)) || card?.conta_padrao_id || "";

    check(
      await createExpense({
        description: args.descricao,
        categoryId: category.id,
        accountId,
        plannedAmount: value,
        dueDate: args.data ?? todayISO(),
        cardId: card?.id ?? "",
        paid: args.ja_paga,
        paidDate: args.ja_paga ? (args.data_do_pagamento ?? "") : "",
        recurrence: args.parcelas
          ? "installment"
          : args.repetir
            ? REPEAT[args.repetir]
            : "none",
        installmentCount: args.parcelas,
        note: args.observacao,
        paymentInstruction: paymentInstruction(args.dados_de_pagamento),
      })
    );
    return {
      summary: `Despesa "${args.descricao}" de ${brl(value)}${
        card ? ` no cartão ${card.nome}` : args.ja_paga ? ", já paga" : ""
      }${args.parcelas ? ` em ${args.parcelas}x` : ""}`,
      data: { categoria: category.nome, cartao: card?.nome ?? null },
    };
  },
});

const lancarReceita = command({
  name: "lancar_receita",
  title: "Lançar receita",
  description: `Cria uma receita. Informe valor (o LÍQUIDO que entra) OU valor_bruto com os descontos, para o sistema calcular o líquido. Tipos de renda: ${Object.values(INCOME_CLASS_LABELS).join(", ")} (salário é ativa fixa; comissão/freela é ativa variável; aluguel recebido é passiva fixa; dividendos são passiva variável). Se a pessoa disse que já recebeu, use ja_recebida=true.`,
  schema: z.object({
    descricao: z.string().min(1).max(140),
    valor: amount.optional().describe("Valor LÍQUIDO que entra"),
    ...incomeValues,
    tipo_de_renda: incomeType,
    categoria: z.string().optional().describe("Categoria de receita"),
    conta: z.string().optional().describe("Conta de entrada"),
    data: date.optional().describe("Data prevista; padrão: hoje"),
    ja_recebida: z.boolean().default(false),
    parcelas: installments,
    repetir: repeat,
    observacao: note,
  }),
  write: true,
  async run(ctx, args) {
    if (args.parcelas && args.repetir) {
      throw new CommandError("Use parcelas OU repetir, não os dois.");
    }
    const gross = hasBreakdown(args);
    if (gross === (args.valor !== undefined)) {
      throw new CommandError(
        "Informe o valor líquido OU o valor_bruto com os descontos."
      );
    }
    const values: { plannedAmount?: string } & Record<string, string> = gross
      ? breakdown(args, "Planned")
      : { plannedAmount: parseAmount(args.valor!) };
    const categoryId = args.categoria
      ? findByName(
          await listCategories(ctx, "income"),
          args.categoria,
          "categoria de receita"
        ).id
      : "";
    const dueDate = args.data ?? todayISO();

    check(
      await createIncome({
        description: args.descricao,
        incomeClass: INCOME_CLASSES[args.tipo_de_renda],
        categoryId,
        accountId: await findAccountId(ctx, args.conta),
        ...values,
        dueDate,
        note: args.observacao ?? "",
        recurrence: args.parcelas
          ? "installment"
          : args.repetir
            ? REPEAT[args.repetir]
            : "none",
        installmentCount: args.parcelas,
      })
    );

    const created = await firstCreated(ctx);
    const value =
      moneyText(created?.planned_amount) ?? values.plannedAmount ?? "0.00";
    if (args.ja_recebida) {
      const result = created
        ? await markRealized({
            transactionId: created.id,
            amount: value,
            date: dueDate,
            ...(gross ? breakdown(args, "Actual", created) : {}),
          })
        : { error: "sem lançamento" };
      if ("error" in result) {
        throw new CommandError(
          "A receita foi criada, mas não foi marcada como recebida. Use marcar_como_pago."
        );
      }
    }
    return {
      summary: `Receita "${args.descricao}" de ${brl(value)}${args.ja_recebida ? ", já recebida" : ""}`,
      data: {},
    };
  },
});

// Campos de editar_lancamento que cada tipo aceita, além de descrição, valor,
// data, conta e observação. O resto é recusado: ignorar faria a IA dizer que
// mudou o que não mudou.
const EDITABLE: Record<string, readonly string[]> = {
  consumer_expense: ["categoria", "dados_de_pagamento"],
  income: ["categoria", "tipo_de_renda", ...BREAKDOWN_KEYS],
  investment_contribution: [],
  consumer_financing: ["categoria"],
  debt_payment: [],
  project_cost: ["categoria_de_custo"],
  project_income: [],
  transfer: ["conta_destino"],
};

const editarLancamento = command({
  name: "editar_lancamento",
  title: "Editar lançamento",
  description:
    "Altera um lançamento EM ABERTO (só o informado, não a série): despesa, receita, aporte, parcela de dívida, custo ou receita de projeto e transferência. Envie apenas o que muda. Se já estiver pago, reabra antes, edite e marque como pago de novo. Em receita com bruto, mudar só valor passa a valer o líquido e descarta os descontos; para mantê-los mude valor_bruto.",
  schema: z.object({
    id: transactionId,
    descricao: z.string().min(1).max(140).optional(),
    valor: amount.optional(),
    data: date.optional().describe("Novo vencimento"),
    categoria: z.string().optional(),
    conta: z.string().optional(),
    conta_destino: z.string().optional().describe("Só transferência"),
    observacao: note,
    tipo_de_renda: incomeType.optional(),
    ...incomeValues,
    categoria_de_custo: z.string().optional().describe("Só custo de projeto"),
    dados_de_pagamento: paymentData,
  }),
  write: true,
  destructive: true,
  async run(ctx, args) {
    const row = await getTransaction(ctx, args.id);
    if (!OPEN_STATUSES.includes(row.status)) {
      throw new CommandError(
        "Este lançamento não está em aberto. Use reabrir_lancamento (ou alterar_situacao para reativar) e edite depois."
      );
    }
    const allowed = EDITABLE[row.nature];
    if (!allowed) {
      throw new CommandError(
        `Não dá para editar ${NATURE_LABELS[row.nature]}. Exclua e lance novamente.`
      );
    }
    const refused = [
      "categoria",
      "tipo_de_renda",
      ...BREAKDOWN_KEYS,
      "categoria_de_custo",
      "dados_de_pagamento",
      "conta_destino",
    ].filter(
      (key) =>
        args[key as keyof typeof args] !== undefined && !allowed.includes(key)
    );
    if (refused.length > 0) {
      throw new CommandError(
        `Não se aplica a ${NATURE_LABELS[row.nature]}: ${refused.join(", ")}.`
      );
    }

    const value = args.valor === undefined ? null : parseAmount(args.valor);
    const planned = value ?? moneyText(row.planned_amount);
    const description = args.descricao ?? row.description;
    const accountId = args.conta
      ? await findAccountId(ctx, args.conta)
      : ((row.account_id as string | null) ?? "");
    const dueDate = args.data ?? (row.due_date as string | null) ?? undefined;
    const categoryId = args.categoria
      ? findByName(
          await listCategories(
            ctx,
            row.nature === "income" ? "income" : "expense"
          ),
          args.categoria,
          "categoria"
        ).id
      : ((row.category_id as string | null) ?? "");

    if (row.nature === "investment_contribution") {
      check(
        await updateContribution({
          transactionId: row.id,
          amount: planned,
          date: dueDate ?? todayISO(),
          accountId,
          description: args.descricao,
          note: args.observacao,
        })
      );
    } else if (row.nature === "income") {
      const gross = hasBreakdown(args);
      if (gross && value !== null) {
        throw new CommandError(
          "Informe o valor líquido OU o bruto com os descontos."
        );
      }
      check(
        await updateIncome({
          transactionId: row.id,
          description,
          categoryId,
          accountId,
          dueDate,
          incomeClass: args.tipo_de_renda
            ? INCOME_CLASSES[args.tipo_de_renda]
            : row.income_class,
          note: args.observacao ?? (row.note as string | null) ?? "",
          // Sem mexer no valor, o bruto e os descontos continuam como estão.
          ...(gross || (value === null && row.gross_amount_planned !== null)
            ? breakdown(args, "Planned", row)
            : { plannedAmount: planned }),
        })
      );
    } else if (row.nature === "consumer_expense") {
      check(
        await updateExpense({
          transactionId: row.id,
          description,
          categoryId,
          accountId,
          dueDate,
          plannedAmount: planned,
          note: args.observacao,
          paymentInstruction: paymentInstruction(args.dados_de_pagamento),
        })
      );
    } else {
      let costCategoryId: string | undefined;
      if (args.categoria_de_custo) {
        const categories = (
          await ctx.supabase
            .from("project_cost_categories")
            .select("id, name")
            .eq("project_id", row.project_id as string)
        ).data;
        costCategoryId = findByName(
          (categories ?? []).map((c) => ({ id: c.id, nome: c.name })),
          args.categoria_de_custo,
          "categoria de custo"
        ).id;
      }
      check(
        await updateEntry({
          transactionId: row.id,
          description,
          plannedAmount: planned,
          dueDate: args.data ?? "",
          accountId,
          counterAccountId: args.conta_destino
            ? await findAccountId(ctx, args.conta_destino)
            : undefined,
          categoryId: args.categoria ? categoryId : undefined,
          costCategoryId,
          note: args.observacao,
        })
      );
    }
    return { summary: `"${description}" editado(a)`, data: {} };
  },
});

const excluirLancamento = command({
  name: "excluir_lancamento",
  title: "Excluir lançamento",
  description:
    "Exclui um lançamento. Antes, confirme com a pessoa mostrando descrição, valor e data. Se fizer parte de uma série, pergunte se é só este ou este e os próximos (incluir_proximos). Pode ser desfeito com a ferramenta desfazer.",
  schema: z.object({
    id: transactionId,
    incluir_proximos: z.boolean().default(false),
  }),
  write: true,
  destructive: true,
  async run(ctx, args) {
    const row = await getTransaction(ctx, args.id);
    if (!canDelete(ctx)) {
      throw new CommandError("Este usuário não tem permissão para excluir.");
    }
    check(
      args.incluir_proximos
        ? await deleteTransactionSeriesFromHere({ transactionId: row.id })
        : await deleteTransaction({ transactionId: row.id })
    );
    return {
      summary: `"${row.description}" excluído(a)${args.incluir_proximos ? " (com os próximos)" : ""}`,
      data: { excluido: describeRow(row) },
    };
  },
});

const marcarComoPago = command({
  name: "marcar_como_pago",
  title: "Marcar como pago/recebido",
  description:
    "Registra o pagamento (ou recebimento) de um lançamento em aberto. Sem valor, usa o que falta. parcial=true registra só parte e deixa o restante em aberto.",
  schema: z.object({
    id: transactionId,
    valor: amount.optional(),
    data: date.optional().describe("Data do pagamento; padrão: hoje"),
    parcial: z.boolean().default(false),
    ...incomeValues,
  }),
  write: true,
  async run(ctx, args) {
    const row = await getTransaction(ctx, args.id);
    const gross = hasBreakdown(args);
    if (gross && (row.nature !== "income" || args.parcial)) {
      throw new CommandError(
        "Bruto e descontos só valem para o recebimento total de uma receita."
      );
    }
    if (args.parcial && args.valor === undefined) {
      throw new CommandError("Informe o valor do pagamento parcial.");
    }
    let value: string;
    if (args.valor !== undefined) {
      value = parseAmount(args.valor);
    } else {
      const planned = moneyText(row.planned_amount) ?? "0.00";
      const paid = moneyText(row.actual_amount) ?? "0.00";
      const remaining = Math.max(
        0,
        Math.round(Number(planned) * 100) - Math.round(Number(paid) * 100)
      );
      value = (remaining / 100).toFixed(2);
    }
    check(
      await markRealized({
        transactionId: row.id,
        amount: value,
        date: args.data ?? todayISO(),
        partial: args.parcial,
        ...(gross ? breakdown(args, "Actual", row) : {}),
      })
    );
    if (gross) {
      // O líquido é calculado pelo banco a partir do bruto.
      const saved = await getTransaction(ctx, row.id);
      value = moneyText(saved.actual_amount) ?? value;
    }
    return {
      summary: `Pagamento de ${brl(value)} em "${row.description}"${args.parcial ? " (parcial)" : ""}`,
      data: {},
    };
  },
});

const reabrirLancamento = command({
  name: "reabrir_lancamento",
  title: "Desfazer pagamento",
  description:
    "Volta um lançamento pago para em aberto, apagando os pagamentos registrados nele.",
  schema: z.object({ id: transactionId }),
  write: true,
  destructive: true,
  async run(ctx, args) {
    const row = await getTransaction(ctx, args.id);
    check(await reopenTransaction({ transactionId: row.id }));
    return { summary: `"${row.description}" reaberto(a)`, data: {} };
  },
});

const alterarSituacao = command({
  name: "alterar_situacao",
  title: "Adiar, cancelar ou reativar",
  description:
    "adiar (informe nova_data), cancelar, sem_demanda (a conta não veio neste mês) ou reativar um lançamento cancelado/sem demanda.",
  schema: z.object({
    id: transactionId,
    acao: z.enum(["adiar", "cancelar", "sem_demanda", "reativar"]),
    nova_data: date.optional(),
  }),
  write: true,
  destructive: true,
  async run(ctx, args) {
    const row = await getTransaction(ctx, args.id);
    const input = { transactionId: row.id };
    if (args.acao === "adiar") {
      if (!args.nova_data) throw new CommandError("Informe nova_data.");
      check(await postponeTransaction({ ...input, dueDate: args.nova_data }));
    } else if (args.acao === "cancelar") {
      check(await cancelTransaction(input));
    } else if (args.acao === "sem_demanda") {
      check(await setNoDemand(input));
    } else {
      check(await reactivateTransaction(input));
    }
    const done = {
      adiar: `adiado(a) para ${args.nova_data}`,
      cancelar: "cancelado(a)",
      sem_demanda: "marcado(a) sem demanda",
      reativar: "reativado(a)",
    }[args.acao];
    return { summary: `"${row.description}" ${done}`, data: {} };
  },
});

const pagarFatura = command({
  name: "pagar_fatura_cartao",
  title: "Pagar fatura do cartão",
  description:
    "Quita de uma vez todas as despesas em aberto de um cartão no mês de vencimento. Confirme cartão e mês com a pessoa.",
  schema: z.object({
    cartao: z.string(),
    mes: month,
    data: date.optional().describe("Data do pagamento; padrão: hoje"),
  }),
  write: true,
  async run(ctx, args) {
    const card = await findCard(ctx, args.cartao, { includeArchived: true });
    const result = check(
      await payCardInvoice({
        cardId: card.id,
        month: args.mes,
        date: args.data ?? todayISO(),
      })
    ) as { count: number };
    return {
      summary: `Fatura ${card.nome} ${args.mes} paga (${result.count} despesas)`,
      data: { despesas_pagas: result.count },
    };
  },
});

const reabrirFatura = command({
  name: "reabrir_fatura_cartao",
  title: "Reabrir fatura do cartão",
  description:
    "Volta para em aberto todas as despesas pagas de um cartão no mês.",
  schema: z.object({ cartao: z.string(), mes: month }),
  write: true,
  destructive: true,
  async run(ctx, args) {
    const card = await findCard(ctx, args.cartao, { includeArchived: true });
    const result = check(
      await reopenCardInvoice({ cardId: card.id, month: args.mes })
    ) as { count: number };
    return {
      summary: `Fatura ${card.nome} ${args.mes} reaberta (${result.count} despesas)`,
      data: { despesas_reabertas: result.count },
    };
  },
});

const registrarAporte = command({
  name: "registrar_aporte",
  title: "Registrar aporte",
  description:
    "Registra um aporte (dinheiro guardado/investido) num investimento já cadastrado. Aporte NÃO é despesa.",
  schema: z.object({
    investimento: z.string().describe("Nome do investimento"),
    valor: amount,
    data: date.optional().describe("Padrão: hoje"),
    ja_realizado: z.boolean().default(true),
    conta: z.string().optional().describe("Conta de onde saiu"),
    parcelas: installments,
    repetir: repeat,
  }),
  write: true,
  async run(ctx, args) {
    if (args.parcelas && args.repetir) {
      throw new CommandError("Use parcelas OU repetir, não os dois.");
    }
    const value = parseAmount(args.valor);
    const investment = findByName(
      await listInvestments(ctx),
      args.investimento,
      "investimento"
    );
    check(
      await createContribution({
        investmentId: investment.id,
        amount: value,
        date: args.data ?? todayISO(),
        // Programado (repetido ou parcelado) nasce previsto.
        realizedNow: args.ja_realizado && !args.parcelas && !args.repetir,
        accountId: await findAccountId(ctx, args.conta),
        recurrence: args.parcelas
          ? "installment"
          : args.repetir
            ? REPEAT[args.repetir]
            : "none",
        installmentCount: args.parcelas,
      })
    );
    return {
      summary: `Aporte de ${brl(value)} em "${investment.nome}"`,
      data: {},
    };
  },
});

const pagarDivida = command({
  name: "pagar_divida",
  title: "Amortizar ou quitar dívida",
  description:
    "amortizacao: valor extra que abate o saldo. quitacao: encerra a dívida com o valor de fato pago (encerra as parcelas em aberto; confirme antes). parcela: só para dívida SEM parcelas programadas; havendo parcelas, use listar_lancamentos e marcar_como_pago.",
  schema: z.object({
    divida: z.string().describe("Nome da dívida ou financiamento"),
    valor: amount,
    tipo: z.enum(["parcela", "amortizacao", "quitacao"]),
    data: date.optional().describe("Padrão: hoje"),
    conta: z.string().optional(),
    ja_pago: z
      .boolean()
      .default(true)
      .describe("false só programa o pagamento, sem dar como pago"),
  }),
  write: true,
  destructive: true,
  async run(ctx, args) {
    const value = parseAmount(args.valor);
    const debt = findByName(await listDebts(ctx), args.divida, "dívida");
    if (args.tipo === "parcela") {
      const { count } = await ctx.supabase
        .from("transactions")
        .select("id", { count: "exact", head: true })
        .eq("liability_id", debt.id)
        .not("series_id", "is", null)
        .in("status", OPEN_STATUSES)
        .is("deleted_at", null);
      if (count) {
        throw new CommandError(
          "Esta dívida tem parcelas programadas: use listar_lancamentos (tipo divida) e marcar_como_pago."
        );
      }
    }
    check(
      await registerLiabilityPayment({
        liabilityId: debt.id,
        amount: value,
        date: args.data ?? todayISO(),
        accountId: await findAccountId(ctx, args.conta),
        realizedNow: args.ja_pago,
        kind: {
          parcela: "installment",
          amortizacao: "extra",
          quitacao: "payoff",
        }[args.tipo],
      })
    );
    return {
      summary: `${{ parcela: "Pagamento", amortizacao: "Amortização", quitacao: "Quitação" }[args.tipo]} de ${brl(value)} em "${debt.nome}"`,
      data: {},
    };
  },
});

const duplicarLancamento = command({
  name: "duplicar_lancamento",
  title: "Duplicar lançamento",
  description: "Cria uma cópia em aberto de um lançamento.",
  schema: z.object({ id: transactionId }),
  write: true,
  async run(ctx, args) {
    const row = await getTransaction(ctx, args.id);
    check(await duplicateTransaction({ transactionId: row.id }));
    return { summary: `"${row.description}" duplicado(a)`, data: {} };
  },
});

const refazerSerie = command({
  name: "editar_serie_de_despesa",
  title: "Editar despesa inteira (série)",
  description:
    "Altera TODAS as parcelas ou repetições de uma despesa (o sistema refaz a série). Só funciona se nenhuma foi paga. Envie o id de uma delas e apenas o que muda. Em parcelamento, o valor é o TOTAL. Confirme antes.",
  schema: z.object({
    id: transactionId,
    descricao: z.string().min(1).max(140).optional(),
    valor: amount.optional(),
    data: date
      .optional()
      .describe("Primeiro vencimento (ou data da compra, no cartão)"),
    categoria: z.string().optional(),
    conta: z.string().optional(),
    cartao: z
      .string()
      .optional()
      .describe('Nome do cartão, ou "nenhum" para tirar do cartão'),
    parcelas: installments,
    repetir: repeat,
    despesa_unica: z
      .boolean()
      .optional()
      .describe("true transforma a série numa despesa só"),
    observacao: note,
    dados_de_pagamento: paymentData,
  }),
  write: true,
  destructive: true,
  async run(ctx, args) {
    if (
      [args.parcelas, args.repetir, args.despesa_unica].filter(Boolean).length >
      1
    ) {
      throw new CommandError("Use só um: parcelas, repetir ou despesa_unica.");
    }
    const row = await getTransaction(ctx, args.id);
    const current = await getExpenseSeriesDraft({ transactionId: row.id });
    if ("error" in current) throw new CommandError(current.error);
    const draft = current.draft;
    const recurrence = args.despesa_unica
      ? "none"
      : args.parcelas
        ? "installment"
        : args.repetir
          ? REPEAT[args.repetir]
          : draft.recurrence;
    check(
      await rebuildExpenseSeries({
        transactionId: row.id,
        description: args.descricao ?? draft.description,
        categoryId: args.categoria
          ? findByName(
              await listCategories(ctx, "expense"),
              args.categoria,
              "categoria de despesa"
            ).id
          : draft.categoryId,
        accountId: args.conta
          ? await findAccountId(ctx, args.conta)
          : draft.accountId,
        plannedAmount:
          args.valor === undefined
            ? draft.plannedAmount
            : parseAmount(args.valor),
        dueDate: args.data ?? draft.dueDate,
        cardId: !args.cartao
          ? draft.cardId
          : normalizeName(args.cartao) === "nenhum"
            ? ""
            : (await findCard(ctx, args.cartao)).id,
        recurrence,
        installmentCount:
          recurrence === "installment"
            ? (args.parcelas ?? draft.installmentCount ?? undefined)
            : undefined,
        note: args.observacao,
        paymentInstruction: paymentInstruction(args.dados_de_pagamento),
      })
    );
    return {
      summary: `Série "${args.descricao ?? draft.description}" refeita`,
      data: {},
    };
  },
});

const transferir = command({
  name: "transferir_entre_contas",
  title: "Transferir entre contas",
  description:
    "Registra dinheiro que passou de uma conta da pessoa para outra (não é despesa nem receita e não muda o patrimônio). Só registra: não move dinheiro no banco. Para ver, listar_lancamentos (tipo transferencia).",
  schema: z.object({
    de: z.string().describe("Conta de origem"),
    para: z.string().describe("Conta de destino"),
    valor: amount,
    data: date.optional().describe("Padrão: hoje"),
    descricao: z.string().max(140).optional(),
    ja_realizada: z.boolean().default(true),
  }),
  write: true,
  async run(ctx, args) {
    const value = parseAmount(args.valor);
    const accounts = await listAccounts(ctx);
    const from = findByName(accounts, args.de, "conta");
    const to = findByName(accounts, args.para, "conta");
    check(
      await createTransfer({
        fromAccountId: from.id,
        toAccountId: to.id,
        amount: value,
        date: args.data ?? todayISO(),
        description: args.descricao,
        realizedNow: args.ja_realizada,
      })
    );
    return {
      summary: `Transferência de ${brl(value)} de "${from.nome}" para "${to.nome}"`,
      data: {},
    };
  },
});

const dadosDePagamento = command({
  name: "ver_dados_de_pagamento",
  title: "Ver chave Pix e dados bancários",
  description:
    "Mostra os dados completos de pagamento de um lançamento (chave Pix, conta, linha digitável). Use só quando a pessoa pedir. A consulta fica registrada.",
  schema: z.object({ id: transactionId }),
  write: false,
  async run(ctx, args) {
    const row = await getTransaction(ctx, args.id);
    if (!row.payment_instruction_id) {
      throw new CommandError("Este lançamento não tem dados de pagamento.");
    }
    const result = await revealPaymentInstruction(
      row.payment_instruction_id as string
    );
    if ("error" in result) throw new CommandError(result.error);
    return {
      summary: `Dados de pagamento de "${row.description}"`,
      data: { lancamento: row.description, dados_de_pagamento: result.data },
    };
  },
});

// ── Histórico e desfazer ─────────────────────────────────────────────────

export const UNDO_ERRORS: Record<string, string> = {
  changed_since:
    "Não dá para desfazer: algo foi alterado ou usado depois. Ajuste manualmente.",
  invitation_accepted:
    "O convite já foi aceito. Para tirar o acesso, remova o membro.",
  already_undone: "Essa ação já foi desfeita.",
  action_not_found: "Ação não encontrada.",
  not_authorized: "Este usuário não tem permissão para excluir lançamentos.",
  ai_not_allowed: "Esta conexão não permite alterações.",
};

export function undoErrorMessage(message: string): string {
  const key = Object.keys(UNDO_ERRORS).find((k) => message.includes(k));
  return key ? UNDO_ERRORS[key]! : "Não foi possível desfazer.";
}

const desfazer = command({
  name: "desfazer",
  title: "Desfazer ação",
  description:
    "Desfaz o que uma IA fez: sem acao_id, desfaz a última ação do usuário. Use quando a pessoa disser que errou ou pedir para voltar atrás.",
  schema: z.object({ acao_id: z.string().uuid().optional() }),
  write: true,
  destructive: true,
  async run(ctx, args) {
    let query = ctx.supabase
      .from("ai_actions")
      .select("id, summary")
      .eq("user_id", ctx.userId)
      .eq("workspace_id", ctx.workspace.id);
    query = args.acao_id
      ? query.eq("id", args.acao_id)
      : query.is("undone_at", null).neq("tool", "desfazer");
    const { data: action } = await query
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!action) throw new CommandError("Não há ação para desfazer.");

    const { error } = await ctx.supabase.rpc("undo_ai_action", {
      p_action: action.id,
    });
    if (error) throw new CommandError(undoErrorMessage(error.message));
    return {
      summary: `Desfeito: ${action.summary || "ação da IA"}`,
      data: { desfeito: action.summary },
    };
  },
});

const historico = command({
  name: "historico_de_acoes",
  title: "Ver o que a IA fez",
  description:
    "Últimas ações feitas por IA neste espaço, com o id de cada uma.",
  schema: z.object({ limite: z.number().int().min(1).max(50).default(10) }),
  write: false,
  async run(ctx, args) {
    const { data } = await ctx.supabase
      .from("ai_actions")
      .select("id, summary, origin, client_name, created_at, undone_at")
      .eq("workspace_id", ctx.workspace.id)
      .order("created_at", { ascending: false })
      .limit(args.limite);
    return {
      summary: "Histórico consultado",
      data: {
        acoes: (data ?? []).map((a) => ({
          acao_id: a.id,
          o_que: a.summary,
          quem: a.origin === "nylo" ? "Nylo" : (a.client_name ?? "IA externa"),
          quando: a.created_at,
          desfeita: !!a.undone_at,
        })),
      },
    };
  },
});

export const AI_COMMANDS: AiCommand[] = [
  obterContexto,
  listingCommand,
  ...REPORT_COMMANDS,
  lancarDespesa,
  lancarReceita,
  editarLancamento,
  excluirLancamento,
  marcarComoPago,
  reabrirLancamento,
  alterarSituacao,
  pagarFatura,
  reabrirFatura,
  registrarAporte,
  transferir,
  pagarDivida,
  duplicarLancamento,
  refazerSerie,
  dadosDePagamento,
  ...REGISTRATION_COMMANDS,
  desfazer,
  historico,
  consultarManual,
];

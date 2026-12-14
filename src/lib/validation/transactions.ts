import { z } from "zod";

import { moneySchema, nonNegativeMoneySchema } from "@/lib/validation/finance";

const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Informe uma data válida.");

const optionalMoney = nonNegativeMoneySchema.optional().or(z.literal(""));

export const RECURRENCE_OPTIONS = [
  "none",
  "installment",
  "weekly",
  "monthly",
  "bimonthly",
  "quarterly",
  "semiannual",
  "annual",
] as const;

const seriesFields = {
  recurrence: z.enum(RECURRENCE_OPTIONS).default("none"),
  installmentCount: z.coerce
    .number()
    .int()
    .min(2, "Mínimo de 2 parcelas.")
    .max(480)
    .optional(),
  recurrenceMonths: z.coerce.number().int().min(2).max(120).optional(),
};

// PAN completo (13–19 dígitos) e CVV nunca são aceitos em campo algum.
const noCardNumber = (value: string | undefined) =>
  !value || !/\d[\s.-]?(\d[\s.-]?){12,18}\d/.test(value);

export const paymentInstructionSchema = z
  .object({
    method: z
      .enum([
        "pix",
        "boleto",
        "bank_transfer",
        "debit",
        "credit",
        "credit_installments",
        "cash",
        "auto_debit",
        "other",
      ])
      .optional(),
    payee: z.string().trim().max(120).optional(),
    pixKeyType: z.enum(["cpf", "cnpj", "email", "phone", "random"]).optional(),
    pixKey: z.string().trim().max(140).optional(),
    bankName: z.string().trim().max(80).optional(),
    bankCode: z.string().trim().max(10).optional(),
    branchNumber: z.string().trim().max(15).optional(),
    accountNumber: z.string().trim().max(30).optional(),
    digitableLine: z.string().trim().max(60).optional(),
    paymentLink: z
      .string()
      .trim()
      .url("Link inválido.")
      .max(500)
      .optional()
      .or(z.literal("")),
    note: z.string().trim().max(300).optional(),
  })
  .refine((data) => noCardNumber(data.note), {
    message: "Não armazene número completo de cartão.",
    path: ["note"],
  })
  .refine((data) => noCardNumber(data.payee), {
    message: "Não armazene número completo de cartão.",
    path: ["payee"],
  });

export const createExpenseSchema = z
  .object({
    description: z
      .string()
      .trim()
      .min(1, "Informe a descrição.")
      .max(140, "Descrição muito longa."),
    categoryId: z.string().uuid("Escolha a categoria."),
    accountId: z.string().uuid().optional().or(z.literal("")),
    plannedAmount: nonNegativeMoneySchema,
    dueDate: dateSchema,
    // Compra no cartão: `dueDate` passa a ser a DATA DA COMPRA e o servidor
    // calcula o vencimento pela fatura do cartão.
    cardId: z.string().uuid().optional().or(z.literal("")),
    // Despesa já paga no ato do lançamento (em séries, vale para a 1ª).
    paid: z.boolean().default(false),
    paidDate: dateSchema.optional().or(z.literal("")),
    paymentInstruction: paymentInstructionSchema.optional(),
    note: z.string().trim().max(500).optional(),
    ...seriesFields,
  })
  .refine(
    (data) => data.recurrence !== "installment" || !!data.installmentCount,
    { message: "Informe o número de parcelas.", path: ["installmentCount"] }
  )
  .refine((data) => !data.cardId || data.recurrence !== "weekly", {
    message: "Compra no cartão não pode repetir semanalmente.",
    path: ["recurrence"],
  })
  .refine((data) => !data.cardId || !data.paid, {
    message: "Compra no cartão é paga junto com a fatura.",
    path: ["paid"],
  })
  .refine((data) => noCardNumber(data.note), {
    message: "Não armazene número completo de cartão.",
    path: ["note"],
  });

export const createIncomeSchema = z
  .object({
    description: z
      .string()
      .trim()
      .min(1, "Informe a descrição.")
      .max(140, "Descrição muito longa."),
    incomeClass: z.enum([
      "active_fixed",
      "active_variable",
      "passive_fixed",
      "passive_variable",
    ]),
    categoryId: z.string().uuid().optional().or(z.literal("")),
    accountId: z.string().uuid().optional().or(z.literal("")),
    // Ou o líquido direto, ou o bruto + descontos (o banco deriva o líquido).
    plannedAmount: optionalMoney,
    grossPlanned: optionalMoney,
    taxPlanned: optionalMoney,
    socialSecurityPlanned: optionalMoney,
    feePlanned: optionalMoney,
    commissionPlanned: optionalMoney,
    otherDeductionsPlanned: optionalMoney,
    dueDate: dateSchema,
    note: z.string().trim().max(500).optional().or(z.literal("")),
    ...seriesFields,
  })
  .refine((data) => data.plannedAmount || data.grossPlanned, {
    message: "Informe o valor líquido ou o bruto previsto.",
    path: ["plannedAmount"],
  })
  .refine(
    (data) => data.recurrence !== "installment" || !!data.installmentCount,
    { message: "Informe o número de parcelas.", path: ["installmentCount"] }
  )
  // Cada parcela repetiria o bruto inteiro, multiplicando o total.
  .refine((data) => data.recurrence !== "installment" || !data.grossPlanned, {
    message:
      "Receita parcelada aceita só o valor líquido total. Volte para o líquido simples.",
    path: ["plannedAmount"],
  });

// Edição de lançamento previsto: só os campos essenciais (sem recorrência,
// parcelamento ou instrução de pagamento — esses seguem seus próprios fluxos).
export const updateExpenseSchema = z.object({
  transactionId: z.string().uuid(),
  description: z
    .string()
    .trim()
    .min(1, "Informe a descrição.")
    .max(140, "Descrição muito longa."),
  categoryId: z.string().uuid("Escolha a categoria."),
  accountId: z.string().uuid().optional().or(z.literal("")),
  plannedAmount: nonNegativeMoneySchema,
  dueDate: dateSchema,
  // Sem informar, a observação e os dados de pagamento ficam como estão.
  note: z
    .string()
    .trim()
    .max(500)
    .optional()
    .refine(noCardNumber, "Não armazene número completo de cartão."),
  paymentInstruction: paymentInstructionSchema.optional(),
});

// Lançamentos sem tela própria de edição: financiamento, pagamento de
// dívida, custo e receita de projeto e transferência.
export const updateEntrySchema = z.object({
  transactionId: z.string().uuid(),
  description: z
    .string()
    .trim()
    .min(1, "Informe a descrição.")
    .max(200, "Descrição muito longa."),
  plannedAmount: nonNegativeMoneySchema,
  dueDate: dateSchema.optional().or(z.literal("")),
  accountId: z.string().uuid().optional().or(z.literal("")),
  categoryId: z.string().uuid().optional().or(z.literal("")),
  costCategoryId: z.string().uuid().optional().or(z.literal("")),
  // Só transferência: conta de destino.
  counterAccountId: z.string().uuid().optional(),
  note: z.string().trim().max(500).optional(),
});

export const transferSchema = z
  .object({
    fromAccountId: z.string().uuid("Escolha a conta de origem."),
    toAccountId: z.string().uuid("Escolha a conta de destino."),
    amount: nonNegativeMoneySchema,
    date: dateSchema,
    description: z.string().trim().max(140).optional(),
    realizedNow: z.boolean().default(true),
  })
  .refine((data) => data.fromAccountId !== data.toAccountId, {
    message: "Escolha duas contas diferentes.",
    path: ["toAccountId"],
  });

export const updateIncomeSchema = z
  .object({
    transactionId: z.string().uuid(),
    description: z
      .string()
      .trim()
      .min(1, "Informe a descrição.")
      .max(140, "Descrição muito longa."),
    incomeClass: z.enum([
      "active_fixed",
      "active_variable",
      "passive_fixed",
      "passive_variable",
    ]),
    categoryId: z.string().uuid().optional().or(z.literal("")),
    accountId: z.string().uuid().optional().or(z.literal("")),
    plannedAmount: optionalMoney,
    grossPlanned: optionalMoney,
    taxPlanned: optionalMoney,
    socialSecurityPlanned: optionalMoney,
    feePlanned: optionalMoney,
    commissionPlanned: optionalMoney,
    otherDeductionsPlanned: optionalMoney,
    dueDate: dateSchema,
    note: z.string().trim().max(500).optional().or(z.literal("")),
  })
  .refine((data) => data.plannedAmount || data.grossPlanned, {
    message: "Informe o valor líquido ou o bruto previsto.",
    path: ["plannedAmount"],
  });

export const markRealizedSchema = z.object({
  transactionId: z.string().uuid(),
  amount: nonNegativeMoneySchema,
  date: dateSchema,
  partial: z.boolean().default(false),
  // Detalhamento opcional do realizado de receitas.
  grossActual: optionalMoney,
  taxActual: optionalMoney,
  socialSecurityActual: optionalMoney,
  feeActual: optionalMoney,
  commissionActual: optionalMoney,
  otherDeductionsActual: optionalMoney,
});

export const transactionIdSchema = z.object({
  transactionId: z.string().uuid(),
});

const cardInvoiceBase = z.object({
  cardId: z.string().uuid(),
  month: z.string().regex(/^\d{4}-\d{2}$/),
});

export const cardInvoiceSchema = cardInvoiceBase;

export const payCardInvoiceSchema = cardInvoiceBase.extend({
  date: dateSchema,
});

export const postponeSchema = z.object({
  transactionId: z.string().uuid(),
  dueDate: dateSchema,
});

export type CreateExpenseInput = z.input<typeof createExpenseSchema>;
export type CreateIncomeInput = z.input<typeof createIncomeSchema>;
export type UpdateExpenseInput = z.input<typeof updateExpenseSchema>;
export type UpdateIncomeInput = z.input<typeof updateIncomeSchema>;
export type MarkRealizedInput = z.input<typeof markRealizedSchema>;
export { moneySchema };

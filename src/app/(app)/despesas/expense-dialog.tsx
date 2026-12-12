"use client";

import { useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { ChevronDown, ChevronUp, Loader2, Plus } from "lucide-react";
import { toast } from "sonner";

import {
  createExpense,
  rebuildExpenseSeries,
  updateExpense,
  type SeriesDraft,
} from "@/server/transactions/actions";
import {
  createExpenseSchema,
  type CreateExpenseInput,
} from "@/lib/validation/transactions";
import type { TransactionRow } from "@/server/transactions/queries";
import type { CreditCard } from "@/server/cards/queries";
import { cardDueDate } from "@/lib/finance/card";
import {
  PAYMENT_METHOD_LABELS,
  PIX_KEY_TYPE_LABELS,
  RECURRENCE_LABELS,
  formatDateBR,
  type PaymentMethodKind,
  type RecurrenceOption,
} from "@/lib/finance/labels";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { todayISO } from "@/lib/finance/today";

export type CategoryOption = { id: string; name: string };
export type Option = { id: string; name: string };

// Modo texto (comma) para os campos monetários prefilados na edição.
function toInputMoney(value: string | null | undefined): string {
  return value ? value.replace(".", ",") : "";
}

export function ExpenseDialog({
  categories,
  accounts,
  cards = [],
  transaction,
  rebuild,
  open: openProp,
  onOpenChange,
  trigger,
}: {
  categories: CategoryOption[];
  accounts: Option[];
  // Cartões ativos (só usados na criação).
  cards?: CreditCard[];
  // Presença de `transaction` = modo edição (diálogo controlado pelo pai).
  transaction?: TransactionRow;
  // Refazer a série inteira a partir de uma ocorrência (diálogo controlado).
  rebuild?: { transactionId: string; draft: SeriesDraft };
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger?: ReactNode;
}) {
  const isEdit = !!transaction;
  const draft = rebuild?.draft;
  const isRebuild = !!rebuild;
  const [internalOpen, setInternalOpen] = useState(false);
  const open = openProp ?? internalOpen;
  const setOpen = onOpenChange ?? setInternalOpen;

  const [categoryId, setCategoryId] = useState<string>(
    transaction?.categoryId ?? draft?.categoryId ?? ""
  );
  const [accountId, setAccountId] = useState<string>(
    transaction?.accountId ?? draft?.accountId ?? ""
  );
  const [recurrence, setRecurrence] = useState<RecurrenceOption>(
    (draft?.recurrence as RecurrenceOption | undefined) ?? "none"
  );
  const [showPayment, setShowPayment] = useState(false);
  const [paid, setPaid] = useState(false);
  const [paidDate, setPaidDate] = useState(todayISO);
  const [method, setMethod] = useState<string>(draft?.cardId ? "credit" : "");
  const [cardId, setCardId] = useState<string>(draft?.cardId ?? "");
  const [pixKeyType, setPixKeyType] = useState<string>("");
  const [serverError, setServerError] = useState<string>();
  const [isPending, startTransition] = useTransition();

  const form = useForm<CreateExpenseInput>({
    resolver: zodResolver(createExpenseSchema),
    defaultValues: {
      description: transaction?.description ?? draft?.description ?? "",
      categoryId: transaction?.categoryId ?? draft?.categoryId ?? "",
      accountId: transaction?.accountId ?? draft?.accountId ?? "",
      plannedAmount: toInputMoney(
        transaction?.plannedAmount ?? draft?.plannedAmount
      ),
      dueDate: transaction?.dueDate ?? draft?.dueDate ?? todayISO(),
      recurrence: "none",
      installmentCount: draft?.installmentCount ?? undefined,
      paymentInstruction: {},
    },
  });

  const isCard = !isEdit && method === "credit";
  const card = isCard ? cards.find((c) => c.id === cardId) : undefined;
  const baseDate = useWatch({ control: form.control, name: "dueDate" });
  const invoiceDue =
    card && baseDate
      ? cardDueDate(baseDate, card.closingDay, card.dueDay)
      : null;

  // Escolher o cartão preenche a conta de saída cadastrada nele.
  function chooseCard(id: string) {
    setCardId(id);
    const linked = cards.find((c) => c.id === id)?.accountId;
    if (linked && accounts.some((a) => a.id === linked)) {
      setAccountId(linked);
      form.setValue("accountId", linked);
    }
  }

  function chooseMethod(value: string) {
    setMethod(value === "none" ? "" : value);
    if (value === "credit") {
      setPaid(false);
      if (recurrence === "weekly") setRecurrence("none");
      if (cards.length === 1) chooseCard(cards[0].id);
    }
  }

  function onSubmit(values: CreateExpenseInput) {
    setServerError(undefined);
    if (!categoryId) {
      setServerError("Escolha a categoria da despesa.");
      return;
    }
    if (isCard && !card) {
      setServerError("Escolha o cartão usado na compra.");
      return;
    }
    startTransition(async () => {
      const result = isRebuild
        ? await rebuildExpenseSeries({
            ...values,
            transactionId: rebuild!.transactionId,
            categoryId,
            accountId,
            recurrence,
            cardId: card?.id ?? "",
            // Vale quando a série antiga não tinha instrução de pagamento.
            paymentInstruction:
              !card && method
                ? { method: method as PaymentMethodKind }
                : undefined,
          })
        : isEdit
          ? await updateExpense({
              transactionId: transaction!.id,
              description: values.description,
              categoryId,
              accountId,
              plannedAmount: values.plannedAmount,
              dueDate: values.dueDate,
            })
          : await createExpense({
              ...values,
              categoryId,
              accountId,
              recurrence,
              cardId: card?.id ?? "",
              paid,
              paidDate: paid ? paidDate : "",
              paymentInstruction: card
                ? undefined
                : showPayment || method
                  ? {
                      ...values.paymentInstruction,
                      method: method || undefined,
                      pixKeyType: pixKeyType || undefined,
                    }
                  : undefined,
            });
      if ("error" in result) {
        setServerError(result.error);
      } else {
        toast.success(
          isRebuild
            ? "Despesa refeita."
            : isEdit
              ? "Despesa atualizada."
              : paid
                ? "Despesa registrada como paga."
                : "Despesa registrada."
        );
        setOpen(false);
        if (!isEdit && !isRebuild) {
          form.reset();
          setCategoryId("");
          setAccountId("");
          setRecurrence("none");
          setShowPayment(false);
          setMethod("");
          setCardId("");
          setPixKeyType("");
          setPaid(false);
          setPaidDate(todayISO());
        }
      }
    });
  }

  const { errors } = form.formState;

  const body = (
    <DialogContent className="max-h-[90svh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>
          {isRebuild
            ? "Editar despesa inteira"
            : isEdit
              ? "Editar despesa"
              : "Nova despesa"}
        </DialogTitle>
        <DialogDescription>
          {isRebuild
            ? "Refaz toda a programação (todas as parcelas ou meses ainda em aberto) com os dados abaixo. A série antiga é substituída."
            : isEdit
              ? "Ajuste os dados previstos. O valor já realizado, se houver, é preservado."
              : "Única, recorrente ou parcelada. Dados de pagamento (Pix, boleto, banco) são opcionais e ficam mascarados na listagem."}
        </DialogDescription>
      </DialogHeader>
      <form
        onSubmit={form.handleSubmit(onSubmit)}
        className="flex flex-col gap-4"
        noValidate
      >
        <div className="flex flex-col gap-2">
          <Label htmlFor="expense-desc">Descrição</Label>
          <Input
            id="expense-desc"
            placeholder="Ex.: Conta de luz, Mercado…"
            aria-invalid={!!errors.description}
            {...form.register("description")}
          />
          {errors.description && (
            <p className="text-destructive text-sm">
              {errors.description.message}
            </p>
          )}
        </div>

        <div className="flex flex-col gap-2">
          <Label>Categoria</Label>
          <Select
            value={categoryId}
            onValueChange={(v) => {
              setCategoryId(v);
              form.setValue("categoryId", v, { shouldValidate: true });
            }}
          >
            <SelectTrigger
              className="w-full"
              aria-invalid={!!errors.categoryId}
            >
              <SelectValue placeholder="Escolher categoria" />
            </SelectTrigger>
            <SelectContent>
              {categories.map((cat) => (
                <SelectItem key={cat.id} value={cat.id}>
                  {cat.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {errors.categoryId && (
            <p className="text-destructive text-sm">
              {errors.categoryId.message}
            </p>
          )}
        </div>

        {!isEdit && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <Label htmlFor="expense-method">Forma de pagamento</Label>
              <Select value={method || "none"} onValueChange={chooseMethod}>
                <SelectTrigger id="expense-method" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Não informar</SelectItem>
                  <SelectItem value="credit">Cartão de crédito</SelectItem>
                  {(Object.keys(PAYMENT_METHOD_LABELS) as PaymentMethodKind[])
                    .filter(
                      (v) => v !== "credit" && v !== "credit_installments"
                    )
                    .map((value) => (
                      <SelectItem key={value} value={value}>
                        {PAYMENT_METHOD_LABELS[value]}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </div>
            {isCard && cards.length > 0 && (
              <div className="flex flex-col gap-2">
                <Label htmlFor="expense-card">Cartão</Label>
                <Select value={cardId} onValueChange={chooseCard}>
                  <SelectTrigger id="expense-card" className="w-full">
                    <SelectValue placeholder="Escolher cartão" />
                  </SelectTrigger>
                  <SelectContent>
                    {cards.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.label}
                        {c.institution ? ` (${c.institution})` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {isCard && cards.length === 0 && (
              <p className="text-muted-foreground self-end text-sm">
                Nenhum cartão cadastrado.{" "}
                <Link
                  href="/configuracoes/contas"
                  className="text-primary underline"
                >
                  Cadastrar cartão
                </Link>
              </p>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="flex flex-col gap-2">
            <Label htmlFor="expense-amount">
              {paid && recurrence !== "installment"
                ? "Valor pago (R$)"
                : "Valor previsto (R$)"}
            </Label>
            <Input
              id="expense-amount"
              inputMode="decimal"
              placeholder="0,00"
              aria-invalid={!!errors.plannedAmount}
              {...form.register("plannedAmount")}
            />
            {errors.plannedAmount && (
              <p className="text-destructive text-sm">
                {errors.plannedAmount.message}
              </p>
            )}
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="expense-due">
              {isCard ? "Data da compra" : "Vencimento"}
            </Label>
            <Input
              id="expense-due"
              type="date"
              aria-invalid={!!errors.dueDate}
              {...form.register("dueDate")}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label>Conta de saída</Label>
            <Select
              value={accountId}
              onValueChange={(v) => {
                setAccountId(v);
                form.setValue("accountId", v);
              }}
            >
              <SelectTrigger className="w-full">
                <SelectValue placeholder="Opcional" />
              </SelectTrigger>
              <SelectContent>
                {accounts.map((acc) => (
                  <SelectItem key={acc.id} value={acc.id}>
                    {acc.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {invoiceDue && card && (
          <p
            className="bg-accent text-accent-foreground rounded-md px-3 py-2 text-sm"
            aria-live="polite"
          >
            {recurrence === "none"
              ? "Vence na fatura de "
              : "A primeira vence em "}
            <strong>{formatDateBR(invoiceDue)}</strong>
            {recurrence === "none"
              ? "."
              : `; as próximas, todo dia ${card.dueDay}.`}
          </p>
        )}

        {!isEdit && (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-2">
                <Label>Repetição</Label>
                <Select
                  value={recurrence}
                  onValueChange={(v) => setRecurrence(v as RecurrenceOption)}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(RECURRENCE_LABELS) as RecurrenceOption[])
                      .filter((value) => !isCard || value !== "weekly")
                      .map((value) => (
                        <SelectItem key={value} value={value}>
                          {RECURRENCE_LABELS[value]}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
              {recurrence === "installment" && (
                <div className="flex flex-col gap-2">
                  <Label htmlFor="expense-count">Nº de parcelas</Label>
                  <Input
                    id="expense-count"
                    type="number"
                    min={2}
                    max={480}
                    aria-invalid={!!errors.installmentCount}
                    {...form.register("installmentCount")}
                  />
                  {errors.installmentCount && (
                    <p className="text-destructive text-sm">
                      {errors.installmentCount.message}
                    </p>
                  )}
                </div>
              )}
            </div>
            {recurrence === "installment" && (
              <p className="text-muted-foreground text-xs">
                No parcelamento, o valor informado é o TOTAL da compra; as
                parcelas mensais são geradas automaticamente.
              </p>
            )}

            {!isCard && !isRebuild && (
              <>
                <div className="bg-muted/50 flex flex-col gap-3 rounded-md border p-3">
                  <label className="flex items-center gap-2 text-sm font-medium">
                    <Checkbox
                      checked={paid}
                      onCheckedChange={(checked) => setPaid(checked === true)}
                    />
                    {recurrence === "none"
                      ? "Já foi paga"
                      : recurrence === "installment"
                        ? "A primeira parcela já foi paga"
                        : "A primeira ocorrência já foi paga"}
                  </label>
                  {paid && (
                    <div className="flex flex-col gap-2">
                      <Label htmlFor="expense-paid-date">
                        Data do pagamento
                      </Label>
                      <Input
                        id="expense-paid-date"
                        type="date"
                        className="sm:w-48"
                        value={paidDate}
                        onChange={(event) => setPaidDate(event.target.value)}
                      />
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  className="text-primary flex items-center gap-1 self-start text-xs underline-offset-4 hover:underline"
                  onClick={() => setShowPayment((v) => !v)}
                >
                  {showPayment ? (
                    <ChevronUp className="size-3" />
                  ) : (
                    <ChevronDown className="size-3" />
                  )}
                  Dados de pagamento (opcional)
                </button>

                {showPayment && (
                  <fieldset className="flex flex-col gap-3 rounded-md border p-3">
                    <legend className="px-1 text-sm font-medium">
                      Como pagar (nunca armazene senha, CVV ou nº completo de
                      cartão)
                    </legend>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="flex flex-col gap-1">
                        <Label htmlFor="pi-payee">Favorecido</Label>
                        <Input
                          id="pi-payee"
                          {...form.register("paymentInstruction.payee")}
                        />
                      </div>
                      <div className="flex flex-col gap-1">
                        <Label>Tipo de chave Pix</Label>
                        <Select
                          value={pixKeyType}
                          onValueChange={setPixKeyType}
                        >
                          <SelectTrigger className="w-full">
                            <SelectValue placeholder="Escolher" />
                          </SelectTrigger>
                          <SelectContent>
                            {Object.entries(PIX_KEY_TYPE_LABELS).map(
                              ([value, label]) => (
                                <SelectItem key={value} value={value}>
                                  {label}
                                </SelectItem>
                              )
                            )}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="flex flex-col gap-1">
                        <Label htmlFor="pi-pix">Chave Pix</Label>
                        <Input
                          id="pi-pix"
                          {...form.register("paymentInstruction.pixKey")}
                        />
                      </div>
                      <div className="col-span-full flex flex-col gap-1">
                        <Label htmlFor="pi-line">
                          Linha digitável (boleto)
                        </Label>
                        <Input
                          id="pi-line"
                          {...form.register("paymentInstruction.digitableLine")}
                        />
                      </div>
                      <div className="flex flex-col gap-1">
                        <Label htmlFor="pi-bank">Banco</Label>
                        <Input
                          id="pi-bank"
                          {...form.register("paymentInstruction.bankName")}
                        />
                      </div>
                      <div className="flex flex-col gap-1">
                        <Label htmlFor="pi-account">Agência / Conta</Label>
                        <div className="flex gap-2">
                          <Input
                            id="pi-branch"
                            placeholder="Agência"
                            aria-label="Agência"
                            {...form.register(
                              "paymentInstruction.branchNumber"
                            )}
                          />
                          <Input
                            id="pi-account"
                            placeholder="Conta"
                            {...form.register(
                              "paymentInstruction.accountNumber"
                            )}
                          />
                        </div>
                      </div>
                    </div>
                    {errors.paymentInstruction?.note && (
                      <p className="text-destructive text-sm">
                        {errors.paymentInstruction.note.message}
                      </p>
                    )}
                  </fieldset>
                )}
              </>
            )}
          </>
        )}

        {serverError && (
          <p role="alert" className="text-destructive text-sm">
            {serverError}
          </p>
        )}

        <Button type="submit" disabled={isPending}>
          {isPending && <Loader2 className="size-4 animate-spin" />}
          {isRebuild
            ? "Refazer despesa"
            : isEdit
              ? "Salvar alterações"
              : "Registrar despesa"}
        </Button>
      </form>
    </DialogContent>
  );

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {!isEdit && !isRebuild && (
        <DialogTrigger asChild>
          {trigger ?? (
            <Button>
              <Plus />
              Nova despesa
            </Button>
          )}
        </DialogTrigger>
      )}
      {body}
    </Dialog>
  );
}

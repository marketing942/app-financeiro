"use client";

import { useState, useTransition } from "react";
import {
  Ban,
  CalendarClock,
  CheckCircle2,
  Copy,
  Layers,
  CreditCard,
  Loader2,
  MoreVertical,
  PauseCircle,
  Pencil,
  PlayCircle,
  Undo2,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";

import {
  cancelTransaction,
  deleteTransaction,
  deleteTransactionSeriesFromHere,
  duplicateTransaction,
  getExpenseSeriesDraft,
  type SeriesDraft,
  markRealized,
  postponeTransaction,
  reactivateTransaction,
  reopenTransaction,
  revealPaymentInstruction,
  setNoDemand,
} from "@/server/transactions/actions";
import type { TransactionRow } from "@/server/transactions/queries";
import {
  decimalToCents,
  formatCentsBRL,
  parseMoneyInput,
} from "@/lib/finance/money";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  ExpenseDialog,
  type CategoryOption,
  type Option,
} from "@/app/(app)/despesas/expense-dialog";
import type { CreditCard as CardOption } from "@/server/cards/queries";
import { IncomeDialog } from "@/app/(app)/receitas/income-dialog";
import { ContributionEditDialog } from "@/app/(app)/investimentos/contribution-edit-dialog";
import { todayISO } from "@/lib/finance/today";

type Kind = "income" | "expense" | "investment";

export function TransactionActions({
  row,
  kind,
  expenseCategories,
  incomeCategories,
  accounts,
  cards = [],
  compact = false,
}: {
  row: TransactionRow;
  kind: Kind;
  // Opções para o diálogo de edição (só quando a edição está habilitada).
  expenseCategories?: CategoryOption[];
  incomeCategories?: Option[];
  accounts?: Option[];
  cards?: CardOption[];
  // No celular, Pagar vira só o ícone para a linha caber em pouca altura.
  compact?: boolean;
}) {
  const [realizeOpen, setRealizeOpen] = useState(false);
  const [postponeOpen, setPostponeOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  // Cada abertura remonta o diálogo de edição com os valores atuais da linha.
  const [editSession, setEditSession] = useState(0);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [reopenOpen, setReopenOpen] = useState(false);
  const [rebuildDraft, setRebuildDraft] = useState<SeriesDraft | null>(null);
  const [rebuildOpen, setRebuildOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState("");
  const [partial, setPartial] = useState(false);
  const [newDueDate, setNewDueDate] = useState(row.dueDate ?? "");
  const [isPending, startTransition] = useTransition();

  const realizeVerb = kind === "income" ? "Receber" : "Pagar";
  const isOpenStatus = [
    "planned",
    "pending",
    "overdue",
    "partially_realized",
  ].includes(row.status);
  // Com valor já pago, cancelar ou "sem demanda" exige reabrir antes.
  const canDiscard = isOpenStatus && row.status !== "partially_realized";
  // Parcela encerrada por quitação só volta quando a quitação é desfeita.
  const isPaidStatus =
    !row.closedByPayoff &&
    (row.status === "realized" || row.status === "partially_realized");
  const canEdit =
    isOpenStatus &&
    ((kind === "expense" && !!expenseCategories && !!accounts) ||
      (kind === "income" && !!incomeCategories && !!accounts) ||
      (kind === "investment" && !!accounts));

  function openRebuild() {
    startTransition(async () => {
      const result = await getExpenseSeriesDraft({ transactionId: row.id });
      if ("error" in result) {
        toast.error(result.error);
        return;
      }
      setRebuildDraft(result.draft);
      setRebuildOpen(true);
    });
  }

  function run(
    action: () => Promise<{ error: string } | { success: true }>,
    successMessage: string,
    close?: () => void
  ) {
    startTransition(async () => {
      const result = await action();
      if ("error" in result) {
        toast.error(result.error);
      } else {
        toast.success(successMessage);
        close?.();
      }
    });
  }

  const plannedCents = decimalToCents(row.plannedAmount ?? "0");
  const paidCents = decimalToCents(row.actualAmount ?? "0");
  const parsedAmount = parseMoneyInput(amount);
  const totalCents = parsedAmount
    ? paidCents + decimalToCents(parsedAmount)
    : null;
  const doneWord = kind === "income" ? "recebido" : "pago";

  // Sempre reabre com o que falta pagar e a data de hoje.
  function openRealize() {
    const remaining = plannedCents > paidCents ? plannedCents - paidCents : 0n;
    setAmount(formatCentsBRL(remaining).replace("R$ ", ""));
    setDate(todayISO());
    setPartial(false);
    setRealizeOpen(true);
  }

  function submitRealize() {
    const parsed = parseMoneyInput(amount);
    if (!parsed) {
      toast.error("Informe um valor válido.");
      return;
    }
    run(
      () =>
        markRealized({
          transactionId: row.id,
          amount: parsed,
          date,
          partial,
        }),
      partial
        ? "Valor parcial registrado."
        : kind === "income"
          ? "Receita marcada como recebida."
          : kind === "investment"
            ? "Aporte registrado."
            : "Despesa marcada como paga.",
      () => setRealizeOpen(false)
    );
  }

  async function copyPaymentData() {
    if (!row.paymentInstructionId) return;
    const result = await revealPaymentInstruction(row.paymentInstructionId);
    if ("error" in result) {
      toast.error(result.error);
      return;
    }
    const d = result.data;
    const text =
      d.pixKey ??
      d.digitableLine ??
      [d.bankName, d.bankCode, d.branchNumber, d.accountNumber, d.payee]
        .filter(Boolean)
        .join(" · ");
    if (!text) {
      toast.error("Sem dados copiáveis nesta instrução.");
      return;
    }
    await navigator.clipboard.writeText(text);
    toast.success("Dados de pagamento copiados (acesso auditado).");
  }

  return (
    <>
      <div className="flex items-center gap-1">
        {isOpenStatus && (
          <Button
            size="sm"
            variant="outline"
            onClick={openRealize}
            className={compact ? "max-sm:size-9 max-sm:px-0" : undefined}
          >
            <CheckCircle2 />
            <span className={compact ? "max-sm:sr-only" : undefined}>
              {realizeVerb}
            </span>
          </Button>
        )}
        {/* Mantém os valores alinhados nas linhas sem botão de pagar. */}
        {compact && !isOpenStatus && (
          <span className="size-9 sm:hidden" aria-hidden="true" />
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Ações de ${row.description}`}
            >
              <MoreVertical />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {canEdit && (
              <DropdownMenuItem
                onSelect={() => {
                  setEditSession((value) => value + 1);
                  setEditOpen(true);
                }}
              >
                <Pencil />
                Editar
              </DropdownMenuItem>
            )}
            {kind === "expense" &&
              row.seriesId &&
              !!expenseCategories &&
              !!accounts && (
                <DropdownMenuItem onSelect={openRebuild}>
                  <Layers />
                  Editar despesa inteira
                </DropdownMenuItem>
              )}
            {isOpenStatus && (
              <DropdownMenuItem
                onSelect={() => {
                  setNewDueDate(row.dueDate ?? "");
                  setPostponeOpen(true);
                }}
              >
                <CalendarClock />
                Adiar vencimento
              </DropdownMenuItem>
            )}
            {kind === "expense" && canDiscard && (
              <DropdownMenuItem
                onSelect={() =>
                  run(
                    () => setNoDemand({ transactionId: row.id }),
                    "Marcada como sem demanda."
                  )
                }
              >
                <PauseCircle />
                Sem demanda
              </DropdownMenuItem>
            )}
            {isPaidStatus && (
              <DropdownMenuItem onSelect={() => setReopenOpen(true)}>
                <Undo2 />
                Reabrir (desfazer baixa)
              </DropdownMenuItem>
            )}
            {!row.closedByPayoff &&
              (row.status === "no_demand" || row.status === "canceled") && (
                <DropdownMenuItem
                  onSelect={() =>
                    run(
                      () => reactivateTransaction({ transactionId: row.id }),
                      "Lançamento reativado."
                    )
                  }
                >
                  <PlayCircle />
                  Reativar
                </DropdownMenuItem>
              )}
            <DropdownMenuItem
              onSelect={() =>
                run(
                  () => duplicateTransaction({ transactionId: row.id }),
                  "Lançamento duplicado."
                )
              }
            >
              <Copy />
              Duplicar
            </DropdownMenuItem>
            {row.paymentInstructionId && (
              <DropdownMenuItem onSelect={copyPaymentData}>
                <CreditCard />
                Copiar dados de pagamento
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            {canDiscard && (
              <DropdownMenuItem
                onSelect={() =>
                  run(
                    () => cancelTransaction({ transactionId: row.id }),
                    "Lançamento cancelado."
                  )
                }
              >
                <Ban />
                Cancelar
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              variant="destructive"
              onSelect={() => setDeleteOpen(true)}
            >
              <Trash2 />
              Excluir
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Editar lançamento previsto */}
      {canEdit && kind === "expense" && expenseCategories && accounts && (
        <ExpenseDialog
          key={editSession}
          categories={expenseCategories}
          accounts={accounts}
          transaction={row}
          open={editOpen}
          onOpenChange={setEditOpen}
        />
      )}
      {canEdit && kind === "income" && incomeCategories && accounts && (
        <IncomeDialog
          key={editSession}
          categories={incomeCategories}
          accounts={accounts}
          transaction={row}
          open={editOpen}
          onOpenChange={setEditOpen}
        />
      )}
      {canEdit && kind === "investment" && accounts && (
        <ContributionEditDialog
          key={editSession}
          transaction={row}
          accounts={accounts}
          open={editOpen}
          onOpenChange={setEditOpen}
        />
      )}

      {/* Refazer a série inteira (parcelas ou recorrência) */}
      {rebuildDraft && expenseCategories && accounts && (
        <ExpenseDialog
          key={`${row.id}-${rebuildDraft.description}`}
          categories={expenseCategories}
          accounts={accounts}
          cards={cards}
          rebuild={{ transactionId: row.id, draft: rebuildDraft }}
          open={rebuildOpen}
          onOpenChange={setRebuildOpen}
        />
      )}

      {/* Reabrir: desfaz uma baixa feita por engano */}
      <Dialog open={reopenOpen} onOpenChange={setReopenOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reabrir “{row.description}”?</DialogTitle>
            <DialogDescription>
              O lançamento volta para em aberto e o valor {doneWord} (
              {formatCentsBRL(paidCents)}) é removido dos totais. O valor
              planejado continua o mesmo e você poderá registrar o pagamento de
              novo.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReopenOpen(false)}>
              Voltar
            </Button>
            <Button
              disabled={isPending}
              onClick={() =>
                run(
                  () => reopenTransaction({ transactionId: row.id }),
                  "Lançamento reaberto.",
                  () => setReopenOpen(false)
                )
              }
            >
              {isPending && <Loader2 className="animate-spin" />}
              Reabrir
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Receber/Pagar (total ou parcial) */}
      <Dialog open={realizeOpen} onOpenChange={setRealizeOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {realizeVerb} “{row.description}”
            </DialogTitle>
            <DialogDescription>
              Previsto: {formatCentsBRL(plannedCents)}
              {paidCents > 0n &&
                `. Já ${doneWord}: ${formatCentsBRL(paidCents)}`}
              .
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <Label htmlFor={`amount-${row.id}`}>
                Valor deste {kind === "income" ? "recebimento" : "pagamento"}{" "}
                (R$)
              </Label>
              <Input
                id={`amount-${row.id}`}
                inputMode="decimal"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor={`date-${row.id}`}>Data</Label>
              <Input
                id={`date-${row.id}`}
                type="date"
                value={date}
                onChange={(event) => setDate(event.target.value)}
              />
            </div>
          </div>
          <fieldset className="flex flex-col gap-2 text-sm">
            <legend className="mb-2 font-medium">
              Depois deste {kind === "income" ? "recebimento" : "pagamento"}
            </legend>
            {[
              {
                value: false,
                title:
                  kind === "income"
                    ? "Encerrar como recebida"
                    : "Quitar a despesa",
                hint: "Não falta mais nada, mesmo que o total fique abaixo do previsto.",
              },
              {
                value: true,
                title: "Manter em aberto",
                hint: `É um valor parcial; ainda há o que ${kind === "income" ? "receber" : "pagar"}.`,
              },
            ].map((option) => (
              <label
                key={option.title}
                className="has-checked:border-primary has-checked:bg-accent/50 flex cursor-pointer items-start gap-2 rounded-md border p-3"
              >
                <input
                  type="radio"
                  name={`settle-${row.id}`}
                  className="accent-primary mt-1"
                  checked={partial === option.value}
                  onChange={() => setPartial(option.value)}
                />
                <span className="flex flex-col">
                  <span className="font-medium">{option.title}</span>
                  <span className="text-muted-foreground text-xs">
                    {option.hint}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
          {totalCents !== null && (
            <p className="text-muted-foreground text-sm" aria-live="polite">
              Total {doneWord} ficará em{" "}
              <span className="text-foreground font-medium tabular-nums">
                {formatCentsBRL(totalCents)}
              </span>
              .
            </p>
          )}
          <DialogFooter>
            <Button variant="secondary" onClick={() => setRealizeOpen(false)}>
              Cancelar
            </Button>
            <Button onClick={submitRealize} disabled={isPending}>
              {isPending && <Loader2 className="size-4 animate-spin" />}
              Confirmar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Adiar */}
      <Dialog open={postponeOpen} onOpenChange={setPostponeOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Adiar “{row.description}”</DialogTitle>
            <DialogDescription>
              A competência acompanha o novo vencimento.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <Label htmlFor={`due-${row.id}`}>Novo vencimento</Label>
            <Input
              id={`due-${row.id}`}
              type="date"
              value={newDueDate}
              onChange={(event) => setNewDueDate(event.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setPostponeOpen(false)}>
              Cancelar
            </Button>
            <Button
              disabled={isPending || !newDueDate}
              onClick={() =>
                run(
                  () =>
                    postponeTransaction({
                      transactionId: row.id,
                      dueDate: newDueDate,
                    }),
                  "Vencimento adiado.",
                  () => setPostponeOpen(false)
                )
              }
            >
              {isPending && <Loader2 className="size-4 animate-spin" />}
              Adiar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Excluir (confirmação; exclusão lógica auditada) */}
      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Excluir “{row.description}”?</DialogTitle>
            <DialogDescription>
              {row.seriesId
                ? "Este lançamento faz parte de uma recorrência (recorrente, parcelada ou eterna). Escolha excluir só este (mesmo já pago) ou este e os próximos ainda em aberto — as ocorrências já realizadas de outros meses são preservadas."
                : "A exclusão é lógica e auditada: o lançamento sai das listas e dos cálculos, mas o histórico é preservado. Requer a permissão de excluir lançamentos."}
            </DialogDescription>
          </DialogHeader>
          {row.seriesId ? (
            <div className="flex flex-col gap-2">
              <Button
                variant="outline"
                disabled={isPending}
                onClick={() =>
                  run(
                    () => deleteTransaction({ transactionId: row.id }),
                    "Lançamento excluído.",
                    () => setDeleteOpen(false)
                  )
                }
              >
                Excluir só este lançamento
              </Button>
              <Button
                variant="destructive"
                disabled={isPending}
                onClick={() =>
                  run(
                    () =>
                      deleteTransactionSeriesFromHere({
                        transactionId: row.id,
                      }),
                    "Recorrência encerrada: este e os próximos em aberto foram excluídos.",
                    () => setDeleteOpen(false)
                  )
                }
              >
                {isPending && <Loader2 className="size-4 animate-spin" />}
                Excluir este e os próximos em aberto
              </Button>
              <Button variant="ghost" onClick={() => setDeleteOpen(false)}>
                Cancelar
              </Button>
            </div>
          ) : (
            <DialogFooter>
              <Button variant="secondary" onClick={() => setDeleteOpen(false)}>
                Cancelar
              </Button>
              <Button
                variant="destructive"
                disabled={isPending}
                onClick={() =>
                  run(
                    () => deleteTransaction({ transactionId: row.id }),
                    "Lançamento excluído.",
                    () => setDeleteOpen(false)
                  )
                }
              >
                {isPending && <Loader2 className="size-4 animate-spin" />}
                Excluir
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

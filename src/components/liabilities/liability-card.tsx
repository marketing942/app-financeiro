"use client";

import { useState, useTransition } from "react";
import { Calculator, HandCoins, Loader2 } from "lucide-react";
import { toast } from "sonner";

import {
  deleteLiability,
  registerLiabilityPayment,
  simulatePayoff,
} from "@/server/liabilities/actions";
import {
  LIABILITY_STATUS_LABELS,
  LIABILITY_STATUS_VARIANTS,
  PURPOSE_LABELS,
  type Liability,
  type PayoffSimulation,
} from "@/lib/finance/liabilities";
import {
  decimalToCents,
  formatBRL,
  formatCentsBRL,
  parseMoneyInput,
} from "@/lib/finance/money";
import { formatDateBR } from "@/lib/finance/labels";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ConfirmDeleteButton } from "@/components/confirm-delete-button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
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
import {
  EXPENSE_STATUS_LABELS,
  STATUS_BADGE_VARIANTS,
} from "@/lib/finance/labels";
import { TransactionActions } from "@/components/transactions/transaction-actions";
import type { TransactionRow } from "@/server/transactions/queries";

type Option = { id: string; name: string };

const COLLAPSED_COUNT = 3;

type PaymentKind = "installment" | "extra" | "payoff";

const KIND_OPTIONS: Record<PaymentKind, { title: string; hint: string }> = {
  installment: {
    title: "Parcela do mês",
    hint: "Abate do saldo só a parte sem juros.",
  },
  extra: {
    title: "Amortizar",
    hint: "O valor inteiro abate o saldo. As parcelas continuam até o saldo zerar.",
  },
  payoff: {
    title: "Quitar a dívida",
    hint: "Encerra as parcelas em aberto. Informe quanto foi pago de fato, com desconto ou multa.",
  },
};

export function LiabilityCard({
  liability,
  accounts,
  payments,
  canManage,
}: {
  liability: Liability;
  accounts: Option[];
  payments: TransactionRow[];
  canManage: boolean;
}) {
  const [payOpen, setPayOpen] = useState(false);
  const [simOpen, setSimOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [kind, setKind] = useState<PaymentKind>("extra");
  const [date, setDate] = useState(todayISO());
  const [accountId, setAccountId] = useState("");
  const [realizedNow, setRealizedNow] = useState(true);
  const [extra, setExtra] = useState("");
  const [simulation, setSimulation] = useState<PayoffSimulation | null>(null);
  const [isPending, startTransition] = useTransition();
  const [showAll, setShowAll] = useState(false);

  const openPayments = payments.filter((p) =>
    ["planned", "pending", "overdue", "partially_realized"].includes(p.status)
  );
  const hasSchedule = openPayments.some((p) => p.seriesId);
  const visiblePayments = showAll
    ? payments
    : openPayments.slice(0, COLLAPSED_COUNT);

  // Com cronograma, a parcela do mês é paga na lista, não por este botão.
  const kinds: PaymentKind[] = [
    ...(!hasSchedule && liability.installmentAmount
      ? (["installment"] as const)
      : []),
    "extra",
    ...(canManage ? (["payoff"] as const) : []),
  ];

  function chooseKind(next: PaymentKind) {
    setKind(next);
    const suggested =
      next === "installment"
        ? liability.installmentAmount
        : next === "payoff"
          ? liability.currentBalance
          : "";
    setAmount(suggested?.replace(".", ",") ?? "");
  }

  function openPay() {
    chooseKind(kinds[0]!);
    setDate(todayISO());
    setPayOpen(true);
  }

  const original = decimalToCents(liability.originalAmount);
  const balance = decimalToCents(liability.currentBalance);
  // Progresso pelo saldo abatido: os juros pagos não quitam a dívida.
  const pct =
    original > 0n
      ? Number(((original - balance) * 10000n) / original) / 100
      : null;
  const scheduled = openPayments.reduce(
    (total, p) =>
      p.seriesId
        ? total +
          decimalToCents(p.plannedAmount ?? "0") -
          decimalToCents(p.actualAmount ?? "0")
        : total,
    0n
  );
  const isOpen = !["settled", "canceled"].includes(liability.status);

  function pay() {
    const parsed = parseMoneyInput(amount);
    if (!parsed) {
      toast.error("Informe um valor válido.");
      return;
    }
    startTransition(async () => {
      const result = await registerLiabilityPayment({
        liabilityId: liability.id,
        amount: parsed,
        date,
        accountId,
        realizedNow,
        kind,
      });
      if ("error" in result) {
        toast.error(result.error);
      } else {
        toast.success("Pagamento registrado.");
        setPayOpen(false);
      }
    });
  }

  function simulate() {
    const parsed = extra ? parseMoneyInput(extra) : "0";
    if (parsed === null) {
      toast.error("Informe um valor extra válido.");
      return;
    }
    startTransition(async () => {
      const result = await simulatePayoff(liability.id, parsed);
      if ("error" in result) {
        toast.error(result.error);
      } else {
        setSimulation(result.data);
      }
    });
  }

  return (
    <Card>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex-1 truncate font-medium">
            {liability.name}
            {liability.creditor ? (
              <span className="text-muted-foreground font-normal">
                {" "}
                · {liability.creditor}
              </span>
            ) : null}
          </span>
          <Badge variant="outline">{PURPOSE_LABELS[liability.purpose]}</Badge>
          <Badge variant={LIABILITY_STATUS_VARIANTS[liability.status]}>
            {LIABILITY_STATUS_LABELS[liability.status]}
          </Badge>
          {canManage && (
            <ConfirmDeleteButton
              title={`Excluir “${liability.name}”?`}
              description="A dívida e as parcelas em aberto saem do sistema. Pagamentos já feitos continuam no histórico."
              successMessage="Dívida excluída."
              ariaLabel={`Excluir a dívida ${liability.name}`}
              onConfirm={() => deleteLiability({ liabilityId: liability.id })}
            />
          )}
        </div>

        {pct !== null && (
          <>
            <div
              role="progressbar"
              aria-valuenow={Math.min(100, Math.round(pct))}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={`Progresso de quitação de ${liability.name}`}
              className="bg-muted h-2 w-full overflow-hidden rounded-full"
            >
              <div
                className="bg-primary h-full rounded-full"
                style={{ width: `${Math.min(100, pct)}%` }}
              />
            </div>
            <div className="text-muted-foreground flex flex-wrap justify-between gap-2 text-xs tabular-nums">
              <span>
                Quitado {pct.toFixed(0)}% · pago{" "}
                {formatBRL(liability.paidAmount)}
              </span>
              <span>Saldo devedor {formatBRL(liability.currentBalance)}</span>
              {scheduled > balance && (
                <span>Em parcelas {formatCentsBRL(scheduled)} (com juros)</span>
              )}
              {liability.installmentsRemaining !== null && (
                <span>
                  {liability.installmentsRemaining} parcelas restantes
                </span>
              )}
              {liability.nextDueDate && (
                <span>
                  Próximo venc.: {formatDateBR(liability.nextDueDate)}
                </span>
              )}
            </div>
          </>
        )}

        {payments.length > 0 && (
          <div className="flex flex-col gap-1 border-t pt-2">
            {visiblePayments.length > 0 && (
              <ul
                aria-label={`Parcelas e pagamentos de ${liability.name}`}
                className="flex flex-col divide-y"
              >
                {visiblePayments.map((payment) => (
                  <li
                    key={payment.id}
                    className="flex items-center gap-2 py-1.5 text-sm"
                  >
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate tabular-nums">
                        {formatDateBR(payment.dueDate)}
                        {payment.installmentNumber
                          ? ` · parcela ${payment.installmentNumber}/${payment.installmentCount}`
                          : payment.debtPaymentKind === "payoff"
                            ? " · quitação"
                            : payment.debtPaymentKind === "extra"
                              ? " · amortização"
                              : ""}
                      </span>
                      <Badge
                        variant={
                          payment.closedByPayoff
                            ? "outline"
                            : STATUS_BADGE_VARIANTS[payment.status]
                        }
                        className="w-fit"
                      >
                        {payment.closedByPayoff
                          ? "Encerrada na quitação"
                          : EXPENSE_STATUS_LABELS[payment.status]}
                      </Badge>
                    </div>
                    <span className="font-medium tabular-nums">
                      {formatBRL(
                        payment.status === "realized"
                          ? (payment.actualAmount ?? "0")
                          : (payment.plannedAmount ?? "0")
                      )}
                    </span>
                    <TransactionActions
                      row={payment}
                      kind="expense"
                      accounts={accounts}
                      compact
                    />
                  </li>
                ))}
              </ul>
            )}
            {(showAll || payments.length > visiblePayments.length) && (
              <Button
                size="sm"
                variant="link"
                className="w-fit px-0"
                aria-expanded={showAll}
                onClick={() => setShowAll((value) => !value)}
              >
                {showAll
                  ? "Ver só as próximas"
                  : `Ver todas (${payments.length})`}
              </Button>
            )}
          </div>
        )}

        {isOpen && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={openPay}>
              <HandCoins />
              {hasSchedule
                ? canManage
                  ? "Amortizar ou quitar"
                  : "Amortizar"
                : "Pagar / amortizar"}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setSimulation(null);
                setSimOpen(true);
              }}
            >
              <Calculator />
              Simular antecipação
            </Button>
          </div>
        )}
      </CardContent>

      <Dialog open={payOpen} onOpenChange={setPayOpen}>
        <DialogContent className="max-h-[90svh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Pagar “{liability.name}”</DialogTitle>
            <DialogDescription>
              Reduz o caixa e o saldo devedor — o valor dos bens vinculados não
              muda.
              {hasSchedule &&
                " Para pagar uma parcela do mês, use o botão Pagar na lista de parcelas."}
            </DialogDescription>
          </DialogHeader>
          {kinds.length > 1 && (
            <fieldset className="flex flex-col gap-2 text-sm">
              <legend className="mb-2 font-medium">Tipo de pagamento</legend>
              {kinds.map((value) => (
                <label
                  key={value}
                  className="has-checked:border-primary has-checked:bg-accent/50 flex cursor-pointer items-start gap-2 rounded-md border p-3"
                >
                  <input
                    type="radio"
                    name={`pay-kind-${liability.id}`}
                    className="accent-primary mt-1"
                    checked={kind === value}
                    onChange={() => chooseKind(value)}
                  />
                  <span className="flex flex-col">
                    <span className="font-medium">
                      {KIND_OPTIONS[value].title}
                    </span>
                    <span className="text-muted-foreground text-xs">
                      {KIND_OPTIONS[value].hint}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-2">
              <Label htmlFor={`pay-amount-${liability.id}`}>Valor (R$)</Label>
              <Input
                id={`pay-amount-${liability.id}`}
                inputMode="decimal"
                value={amount}
                onChange={(event) => setAmount(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-2">
              <Label htmlFor={`pay-date-${liability.id}`}>Data</Label>
              <Input
                id={`pay-date-${liability.id}`}
                type="date"
                value={date}
                onChange={(event) => setDate(event.target.value)}
              />
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <Label>Conta de saída</Label>
            <Select value={accountId} onValueChange={setAccountId}>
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
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={realizedNow}
              onCheckedChange={(checked) => setRealizedNow(checked === true)}
            />
            Já foi pago (marcar como realizado)
          </label>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setPayOpen(false)}>
              Cancelar
            </Button>
            <Button onClick={pay} disabled={isPending}>
              {isPending && <Loader2 className="size-4 animate-spin" />}
              Confirmar pagamento
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={simOpen} onOpenChange={setSimOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Simular antecipação</DialogTitle>
            <DialogDescription>
              Quanto a mais por mês acelera a quitação de “{liability.name}”? A
              simulação não grava nada.
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-end gap-2">
            <div className="flex flex-1 flex-col gap-2">
              <Label htmlFor={`sim-extra-${liability.id}`}>
                Extra mensal (R$)
              </Label>
              <Input
                id={`sim-extra-${liability.id}`}
                inputMode="decimal"
                placeholder="0,00"
                value={extra}
                onChange={(event) => setExtra(event.target.value)}
              />
            </div>
            <Button onClick={simulate} disabled={isPending}>
              {isPending && <Loader2 className="size-4 animate-spin" />}
              Simular
            </Button>
          </div>
          {simulation && (
            <div className="bg-muted rounded-md p-3 text-sm">
              <p>
                Pagando{" "}
                <strong>{formatBRL(simulation.monthlyPayment)}/mês</strong>,
                você quita em{" "}
                <strong>
                  {simulation.monthsRemaining ?? "—"}{" "}
                  {simulation.monthsRemaining === 1 ? "mês" : "meses"}
                </strong>
                {simulation.projectedFinish
                  ? ` (previsão: ${formatDateBR(simulation.projectedFinish)})`
                  : ""}
                . Ainda sairá do caixa: {formatBRL(simulation.totalToPay)}.
              </p>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}

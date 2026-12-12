"use client";

import { useState, useTransition } from "react";
import { CheckCircle2, Loader2, Undo2 } from "lucide-react";
import { toast } from "sonner";

import {
  payCardInvoice,
  reopenCardInvoice,
} from "@/server/transactions/actions";
import { Button } from "@/components/ui/button";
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
import { todayISO } from "@/lib/finance/today";

export function PayInvoice({
  cardId,
  cardName,
  month,
  count,
  totalLabel,
}: {
  cardId: string;
  cardName: string;
  month: string;
  count: number;
  // Valor ainda em aberto, já formatado (BRL).
  totalLabel: string;
}) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState("");
  const [isPending, startTransition] = useTransition();

  function openDialog() {
    setDate(todayISO());
    setOpen(true);
  }

  function confirm() {
    startTransition(async () => {
      const result = await payCardInvoice({ cardId, month, date });
      if ("error" in result) {
        toast.error(result.error);
        return;
      }
      toast.success(`Fatura paga: ${result.count} despesas quitadas.`);
      setOpen(false);
    });
  }

  return (
    <>
      <Button size="sm" variant="outline" onClick={openDialog}>
        <CheckCircle2 />
        Pagar fatura
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Pagar fatura do {cardName}</DialogTitle>
            <DialogDescription>
              Quita as {count} despesas em aberto deste cartão no mês, no valor
              total de {totalLabel}. Se alguma foi paga em parte, entra só o
              restante. Foi engano? Reabra cada despesa pelo menu ⋮.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2">
            <Label htmlFor="invoice-date">Data do pagamento</Label>
            <Input
              id="invoice-date"
              type="date"
              className="sm:w-48"
              value={date}
              onChange={(event) => setDate(event.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Voltar
            </Button>
            <Button disabled={isPending || !date} onClick={confirm}>
              {isPending && <Loader2 className="animate-spin" />}
              Pagar fatura
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function ReopenInvoice({
  cardId,
  cardName,
  month,
  count,
}: {
  cardId: string;
  cardName: string;
  month: string;
  count: number;
}) {
  const [open, setOpen] = useState(false);
  const [isPending, startTransition] = useTransition();

  function confirm() {
    startTransition(async () => {
      const result = await reopenCardInvoice({ cardId, month });
      if ("error" in result) {
        toast.error(result.error);
        return;
      }
      toast.success(`Fatura reaberta: ${result.count} despesas em aberto.`);
      setOpen(false);
    });
  }

  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        <Undo2 />
        Reabrir fatura
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reabrir fatura do {cardName}?</DialogTitle>
            <DialogDescription>
              As {count} despesas pagas deste cartão no mês voltam para em
              aberto e os valores pagos saem dos totais. O valor planejado
              continua o mesmo.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Voltar
            </Button>
            <Button disabled={isPending} onClick={confirm}>
              {isPending && <Loader2 className="animate-spin" />}
              Reabrir fatura
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

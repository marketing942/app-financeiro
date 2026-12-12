"use client";

import { useState, useTransition } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { payCardInvoice } from "@/server/transactions/actions";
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
    setDate(new Date().toLocaleDateString("en-CA"));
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

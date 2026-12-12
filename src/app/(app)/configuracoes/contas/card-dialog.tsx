"use client";

import { useState, useTransition } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2, Pencil, Plus } from "lucide-react";
import { toast } from "sonner";

import { saveCard } from "@/server/cards/actions";
import type { CreditCard } from "@/server/cards/queries";
import { cardSchema, type CardInput } from "@/lib/validation/finance";
import { COLOR_PALETTE } from "@/lib/icons";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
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

const FIELDS = [
  { name: "label", label: "Nome do cartão", placeholder: "Ex.: Platinum" },
  { name: "institution", label: "Banco", placeholder: "Ex.: Nubank" },
  { name: "dueDay", label: "Dia do vencimento", placeholder: "Ex.: 10" },
  { name: "closingDay", label: "Dia do fechamento", placeholder: "Ex.: 3" },
] as const;

export function CardDialog({
  card,
  accounts = [],
}: {
  card?: CreditCard;
  accounts?: { id: string; name: string }[];
}) {
  const isEdit = !!card;
  const [open, setOpen] = useState(false);
  const [color, setColor] = useState<string | undefined>(
    card?.color ?? undefined
  );
  const [accountId, setAccountId] = useState<string>(card?.accountId ?? "none");
  const [serverError, setServerError] = useState<string>();
  const [isPending, startTransition] = useTransition();

  const form = useForm<CardInput>({
    resolver: zodResolver(cardSchema),
    defaultValues: {
      label: card?.label ?? "",
      institution: card?.institution ?? "",
      dueDay: card?.dueDay ?? "",
      closingDay: card?.closingDay ?? "",
    },
  });
  const { errors } = form.formState;

  function onSubmit(values: CardInput) {
    setServerError(undefined);
    startTransition(async () => {
      const result = await saveCard({
        ...values,
        color,
        accountId: accountId === "none" ? "" : accountId,
        cardId: card?.id,
      });
      if ("error" in result) {
        setServerError(result.error);
        return;
      }
      toast.success(isEdit ? "Cartão atualizado." : "Cartão criado.");
      setOpen(false);
      if (!isEdit) {
        form.reset();
        setColor(undefined);
        setAccountId("none");
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {isEdit ? (
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Editar cartão ${card.label}`}
          >
            <Pencil />
          </Button>
        ) : (
          <Button size="sm">
            <Plus />
            Novo cartão
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="max-h-[90svh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Editar cartão" : "Novo cartão"}</DialogTitle>
          <DialogDescription>
            Não informe número, validade nem código do cartão.
            {isEdit &&
              " Mudar os dias vale para novas compras; as já lançadas mantêm as datas."}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={form.handleSubmit(onSubmit)}
          className="flex flex-col gap-4"
          noValidate
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {FIELDS.map((field) => {
              const isDay = field.name.endsWith("Day");
              return (
                <div key={field.name} className="flex flex-col gap-2">
                  <Label htmlFor={`card-${field.name}`}>{field.label}</Label>
                  <Input
                    id={`card-${field.name}`}
                    placeholder={field.placeholder}
                    inputMode={isDay ? "numeric" : undefined}
                    aria-invalid={!!errors[field.name]}
                    {...form.register(field.name)}
                  />
                  {errors[field.name] && (
                    <p className="text-destructive text-sm">
                      {errors[field.name]?.message}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="card-account">Conta de saída (paga a fatura)</Label>
            <Select value={accountId} onValueChange={setAccountId}>
              <SelectTrigger id="card-account" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Nenhuma</SelectItem>
                {accounts.map((acc) => (
                  <SelectItem key={acc.id} value={acc.id}>
                    {acc.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <p className="text-muted-foreground text-xs">
            Compras feitas a partir do dia do fechamento entram na fatura
            seguinte.
          </p>

          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium">Cor</legend>
            <div className="flex flex-wrap gap-1.5">
              {COLOR_PALETTE.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  aria-label={`Cor ${hex}`}
                  aria-pressed={color === hex}
                  onClick={() => setColor(color === hex ? undefined : hex)}
                  className={cn(
                    "size-6 rounded-full border-2 transition-transform",
                    color === hex
                      ? "border-foreground scale-110"
                      : "border-transparent"
                  )}
                  style={{ backgroundColor: hex }}
                />
              ))}
            </div>
          </fieldset>

          {serverError && (
            <p role="alert" className="text-destructive text-sm">
              {serverError}
            </p>
          )}
          <Button type="submit" disabled={isPending}>
            {isPending && <Loader2 className="size-4 animate-spin" />}
            {isEdit ? "Salvar cartão" : "Criar cartão"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

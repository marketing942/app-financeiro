"use client";

import { useTransition } from "react";
import { Archive, ArchiveRestore, CreditCard as CardIcon } from "lucide-react";
import { toast } from "sonner";

import { deleteCard, setCardArchived } from "@/server/cards/actions";
import type { CreditCard } from "@/server/cards/queries";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDeleteButton } from "@/components/confirm-delete-button";
import { CardDialog } from "./card-dialog";

export function CardItem({
  card,
  canDelete,
  accounts,
}: {
  card: CreditCard;
  canDelete: boolean;
  accounts: { id: string; name: string }[];
}) {
  const [isPending, startTransition] = useTransition();
  const archived = !!card.archivedAt;

  function toggleArchive() {
    startTransition(async () => {
      const result = await setCardArchived({ cardId: card.id }, !archived);
      if ("error" in result) toast.error(result.error);
      else toast.success(archived ? "Cartão reativado." : "Cartão arquivado.");
    });
  }

  return (
    <li
      className={`flex items-center gap-3 p-3 ${archived ? "opacity-70" : ""}`}
    >
      <span
        className="flex size-9 shrink-0 items-center justify-center rounded-lg text-white"
        style={{ backgroundColor: card.color ?? "#64748b" }}
      >
        <CardIcon className="size-4" aria-hidden="true" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-2 text-sm font-medium">
          <span className="truncate">{card.label}</span>
          {archived && <Badge variant="secondary">Arquivado</Badge>}
        </span>
        <span className="text-muted-foreground text-xs">
          {card.institution ? `${card.institution}. ` : ""}Vence dia{" "}
          {card.dueDay}, fecha dia {card.closingDay}
          {accounts.find((a) => a.id === card.accountId) &&
            `. Paga pela ${accounts.find((a) => a.id === card.accountId)?.name}`}
        </span>
      </div>
      <div className="flex shrink-0 items-center">
        <CardDialog card={card} accounts={accounts} />
        <Button
          variant="ghost"
          size="icon"
          onClick={toggleArchive}
          disabled={isPending}
          aria-label={`${archived ? "Reativar" : "Arquivar"} cartão ${card.label}`}
        >
          {archived ? <ArchiveRestore /> : <Archive />}
        </Button>
        {canDelete && (
          <ConfirmDeleteButton
            ariaLabel={`Excluir cartão ${card.label}`}
            title={`Excluir “${card.label}”?`}
            description="Só é possível excluir um cartão sem lançamentos. Caso contrário, arquive."
            successMessage="Cartão excluído."
            onConfirm={() => deleteCard({ cardId: card.id })}
          />
        )}
      </div>
    </li>
  );
}

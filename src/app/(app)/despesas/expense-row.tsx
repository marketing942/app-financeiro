import { decimalToCents, formatBRL } from "@/lib/finance/money";
import {
  EXPENSE_STATUS_LABELS,
  formatDateBR,
  STATUS_BADGE_VARIANTS,
} from "@/lib/finance/labels";
import type { TransactionRow } from "@/server/transactions/queries";
import { Badge } from "@/components/ui/badge";
import type { CreditCard } from "@/server/cards/queries";
import { TransactionActions } from "@/components/transactions/transaction-actions";
import type { CategoryOption, Option } from "./expense-dialog";

// Linha compacta: duas linhas de texto, para caber muitas despesas na tela
// do celular. O valor em destaque é o pago; sem pagamento, o previsto.
export function ExpenseRow({
  row,
  categories,
  accounts,
  cards,
}: {
  row: TransactionRow;
  categories: CategoryOption[];
  accounts: Option[];
  cards: CreditCard[];
}) {
  const hasPayment = row.actualAmount !== null;
  const differs =
    hasPayment &&
    decimalToCents(row.actualAmount!) !==
      decimalToCents(row.plannedAmount ?? "0");

  return (
    <li className="flex items-center gap-2 py-2 pr-1.5 pl-3">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-baseline gap-2">
          <span className="line-clamp-2 min-w-0 flex-1 text-sm font-medium break-words">
            {row.description}
            {row.installmentNumber
              ? ` (${row.installmentNumber}/${row.installmentCount})`
              : ""}
          </span>
          <span className="text-sm font-semibold tabular-nums">
            {formatBRL(hasPayment ? row.actualAmount : row.plannedAmount)}
          </span>
        </div>
        <div className="text-muted-foreground flex items-center gap-2 text-xs">
          <Badge
            variant={STATUS_BADGE_VARIANTS[row.status]}
            className="px-1.5 py-0 text-[11px]"
          >
            {/* Rótulo curto para a data caber ao lado no celular. */}
            {row.status === "partially_realized"
              ? "Parcial"
              : EXPENSE_STATUS_LABELS[row.status]}
          </Badge>
          <span className="whitespace-nowrap">{formatDateBR(row.dueDate)}</span>
          <span className="flex min-w-0 flex-1 items-center gap-1">
            {row.cardName && (
              <>
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: row.cardColor ?? "#64748b" }}
                  aria-hidden="true"
                />
                <span className="truncate">{row.cardName}</span>
              </>
            )}
          </span>
          {differs && (
            <span className="whitespace-nowrap tabular-nums">
              de {formatBRL(row.plannedAmount)}
            </span>
          )}
        </div>
      </div>
      <TransactionActions
        row={row}
        kind="expense"
        expenseCategories={categories}
        accounts={accounts}
        cards={cards}
        compact
      />
    </li>
  );
}

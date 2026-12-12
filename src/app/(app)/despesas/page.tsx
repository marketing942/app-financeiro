import type { Metadata } from "next";
import { createElement } from "react";
import { TrendingDown } from "lucide-react";

import { getActiveWorkspace } from "@/server/workspaces/queries";
import {
  getMonthlyCashflow,
  listTransactionsByMonth,
  type TransactionRow,
} from "@/server/transactions/queries";
import { getCategories } from "@/server/categories/queries";
import { getAccounts } from "@/server/accounts/queries";
import { getCards } from "@/server/cards/queries";
import { decimalToCents, formatBRL, formatCentsBRL } from "@/lib/finance/money";
import { getIcon } from "@/lib/icons";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { MonthNav } from "@/components/month-nav";
import { ExpenseDialog } from "./expense-dialog";
import { ExpenseRow } from "./expense-row";
import { ExpenseSearch } from "./expense-search";
import { PayInvoice, ReopenInvoice } from "./pay-invoice";

export const metadata: Metadata = { title: "Despesas" };

function currentMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

// Sem acento e sem diferença de maiúsculas.
function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function sum(rows: TransactionRow[], field: "plannedAmount" | "actualAmount") {
  return rows.reduce((acc, row) => {
    if (row.status === "no_demand" || row.status === "canceled") return acc;
    if (field === "actualAmount" && row.actualAmount === null) return acc;
    return acc + decimalToCents(row[field] ?? "0");
  }, 0n);
}

export default async function DespesasPage({
  searchParams,
}: {
  searchParams: Promise<{ mes?: string; q?: string }>;
}) {
  const { mes, q } = await searchParams;
  const query = (q ?? "").trim().slice(0, 80);
  const month = /^\d{4}-\d{2}$/.test(mes ?? "") ? mes! : currentMonth();

  const { active } = await getActiveWorkspace();
  if (!active) return null;

  const [allExpenses, cashflow, categories, accounts, cards] =
    await Promise.all([
      listTransactionsByMonth(active.id, month, ["consumer_expense"]),
      getMonthlyCashflow(active.id, month),
      getCategories(active.id, "expense"),
      getAccounts(active.id),
      getCards(active.id),
    ]);

  const categoryNames = new Map(categories.map((c) => [c.id, c.name]));
  const needle = normalize(query);
  const expenses = needle
    ? allExpenses.filter((row) =>
        normalize(
          [
            row.description,
            row.categoryId ? categoryNames.get(row.categoryId) : "",
            row.cardName,
          ]
            .filter(Boolean)
            .join(" ")
        ).includes(needle)
      )
    : allExpenses;

  // Opções de categoria e conta reutilizadas na criação e na edição.
  const categoryOptions = categories
    .filter((c) => !c.archivedAt)
    .map((c) => ({ id: c.id, name: c.name }));
  const accountOptions = accounts
    .filter((a) => !a.archivedAt)
    .map((a) => ({ id: a.id, name: a.name }));

  // Faturas do mês: despesas de cartão agrupadas por cartão (sem filtro de busca).
  const invoices = new Map<
    string,
    {
      name: string;
      color: string | null;
      openRows: TransactionRow[];
      paidCount: number;
      total: number;
    }
  >();
  for (const row of allExpenses) {
    if (!row.cardId) continue;
    if (row.status === "no_demand" || row.status === "canceled") continue;
    const entry = invoices.get(row.cardId) ?? {
      name: row.cardName ?? "Cartão",
      color: row.cardColor,
      openRows: [],
      paidCount: 0,
      total: 0,
    };
    entry.total += 1;
    if (row.status === "realized" || row.status === "partially_realized") {
      entry.paidCount += 1;
    }
    if (
      ["planned", "pending", "overdue", "partially_realized"].includes(
        row.status
      )
    ) {
      entry.openRows.push(row);
    }
    invoices.set(row.cardId, entry);
  }

  const totals = cashflow["consumer_expense"] ?? { planned: "0", actual: "0" };

  // Categoria → lançamentos (hierarquia visual da especificação).
  const grouped = new Map<string, TransactionRow[]>();
  for (const row of expenses) {
    const key = row.categoryId ?? "none";
    grouped.set(key, [...(grouped.get(key) ?? []), row]);
  }

  const orderedGroups = [
    ...categories
      .filter((c) => grouped.has(c.id))
      .map((c) => ({ category: c, rows: grouped.get(c.id)! })),
    ...(grouped.has("none")
      ? [{ category: null, rows: grouped.get("none")! }]
      : []),
  ];

  return (
    <div className="flex flex-col gap-3 sm:gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Despesas</h1>
          <p className="text-muted-foreground hidden text-sm sm:block">
            Lançamentos por categoria. “Sem demanda” fica visível sem entrar nos
            totais.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <MonthNav month={month} basePath="/despesas" />
          <ExpenseDialog
            categories={categoryOptions}
            accounts={accountOptions}
            cards={cards.filter((c) => !c.archivedAt)}
          />
        </div>
      </div>

      <dl className="bg-card grid grid-cols-2 divide-x rounded-lg border">
        {[
          { label: "Previsto no mês", value: totals.planned },
          { label: "Realizado no mês", value: totals.actual },
        ].map((total) => (
          <div key={total.label} className="px-3 py-2">
            <dt className="text-muted-foreground text-xs">{total.label}</dt>
            <dd className="text-sm font-semibold tabular-nums">
              {formatBRL(total.value)}
            </dd>
          </div>
        ))}
      </dl>

      {invoices.size > 0 && (
        <section
          aria-label="Faturas do mês"
          className="bg-card divide-y rounded-lg border"
        >
          {[...invoices.entries()].map(([cardId, inv]) => {
            const remaining = inv.openRows.reduce(
              (acc, r) =>
                acc +
                decimalToCents(r.plannedAmount ?? "0") -
                decimalToCents(r.actualAmount ?? "0"),
              0n
            );
            return (
              <div
                key={cardId}
                className="flex items-center gap-3 px-3 py-2 text-sm"
              >
                <span
                  className="size-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: inv.color ?? "#64748b" }}
                  aria-hidden="true"
                />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium">
                    Fatura {inv.name}
                  </span>
                  <span className="text-muted-foreground text-xs">
                    {inv.openRows.length === 0
                      ? `Paga · ${inv.total} despesas`
                      : `${inv.openRows.length} em aberto · ${formatCentsBRL(remaining)}`}
                  </span>
                </div>
                {inv.paidCount > 0 && (
                  <ReopenInvoice
                    cardId={cardId}
                    cardName={inv.name}
                    month={month}
                    count={inv.paidCount}
                  />
                )}
                {inv.openRows.length > 0 && (
                  <PayInvoice
                    cardId={cardId}
                    cardName={inv.name}
                    month={month}
                    count={inv.openRows.length}
                    totalLabel={formatCentsBRL(remaining)}
                  />
                )}
              </div>
            );
          })}
        </section>
      )}

      <ExpenseSearch initial={query} />

      {expenses.length === 0 ? (
        <Card className="border-dashed">
          <CardHeader className="items-center py-10 text-center">
            <TrendingDown
              className="text-muted-foreground mx-auto size-10"
              aria-hidden="true"
            />
            <CardTitle>
              {query
                ? `Nada encontrado para “${query}”`
                : "Nenhuma despesa neste mês"}
            </CardTitle>
            <CardDescription>
              {query
                ? "Confira a escrita ou limpe a busca."
                : "Registre contas, compras e assinaturas — únicas, recorrentes ou parceladas, com dados de pagamento opcionais."}
            </CardDescription>
          </CardHeader>
        </Card>
      ) : (
        orderedGroups.map(({ category, rows }) => (
          <section
            key={category?.id ?? "none"}
            aria-label={category?.name ?? "Sem categoria"}
            className="flex flex-col gap-1.5"
          >
            <div className="flex items-center gap-2">
              <span
                className="flex size-7 items-center justify-center rounded-md"
                style={{
                  backgroundColor: (category?.color ?? "#64748b") + "22",
                  color: category?.color ?? "inherit",
                }}
              >
                {createElement(getIcon(category?.icon), {
                  className: "size-4",
                  "aria-hidden": true,
                })}
              </span>
              <h2 className="flex-1 text-sm font-semibold">
                {category?.name ?? "Sem categoria"}
              </h2>
              <span className="text-muted-foreground text-xs tabular-nums">
                {formatCentsBRL(sum(rows, "actualAmount"))} de{" "}
                {formatCentsBRL(sum(rows, "plannedAmount"))}
              </span>
            </div>
            <ul className="bg-card divide-y rounded-lg border">
              {rows.map((row) => (
                <ExpenseRow
                  key={row.id}
                  row={row}
                  categories={categoryOptions}
                  accounts={accountOptions}
                  cards={cards.filter((c) => !c.archivedAt)}
                />
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}

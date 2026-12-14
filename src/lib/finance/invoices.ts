import { decimalToCents } from "@/lib/finance/money";

// Faturas de um mês: despesas de cartão agrupadas por cartão. Usado pela tela
// de Despesas e pela IA, para os dois dizerem a mesma coisa.

type InvoiceRow = {
  status: string;
  plannedAmount: string | null;
  actualAmount: string | null;
  cardId: string | null;
  cardName: string | null;
  cardColor: string | null;
};

export type Invoice<T> = {
  cardId: string;
  name: string;
  color: string | null;
  openRows: T[];
  paidCount: number;
  total: number;
  remainingCents: bigint;
};

const OPEN = ["planned", "pending", "overdue", "partially_realized"];

export function summarizeInvoices<T extends InvoiceRow>(
  rows: T[]
): Invoice<T>[] {
  const invoices = new Map<string, Invoice<T>>();
  for (const row of rows) {
    if (!row.cardId) continue;
    if (row.status === "no_demand" || row.status === "canceled") continue;
    const entry = invoices.get(row.cardId) ?? {
      cardId: row.cardId,
      name: row.cardName ?? "Cartão",
      color: row.cardColor,
      openRows: [],
      paidCount: 0,
      total: 0,
      remainingCents: 0n,
    };
    entry.total += 1;
    if (row.status === "realized" || row.status === "partially_realized") {
      entry.paidCount += 1;
    }
    if (OPEN.includes(row.status)) {
      entry.openRows.push(row);
      entry.remainingCents +=
        decimalToCents(row.plannedAmount ?? "0") -
        decimalToCents(row.actualAmount ?? "0");
    }
    invoices.set(row.cardId, entry);
  }
  return [...invoices.values()];
}

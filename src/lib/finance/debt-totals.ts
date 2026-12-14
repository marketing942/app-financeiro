import { decimalToCents } from "@/lib/finance/money";

// Os dois totais do topo da tela de Dívidas (usados também pela IA).

type DebtRow = {
  status: string;
  currentBalance: string;
  paidAmount: string;
};

export function debtTotals(debts: DebtRow[]) {
  return {
    balanceCents: debts
      .filter((d) => !["settled", "canceled"].includes(d.status))
      .reduce((acc, d) => acc + decimalToCents(d.currentBalance), 0n),
    paidCents: debts.reduce((acc, d) => acc + decimalToCents(d.paidAmount), 0n),
  };
}

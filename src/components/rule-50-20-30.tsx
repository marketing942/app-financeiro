import type { Rule502030 } from "@/server/dashboard/queries";
import { formatBRL } from "@/lib/finance/money";

type Tone = "ok" | "warn" | "bad";

const TONE_CLASS: Record<Tone, string> = {
  ok: "text-muted-foreground",
  warn: "text-amber-700 dark:text-amber-500",
  bad: "text-destructive font-medium",
};

// Um medidor por faixa, com a marca do limite. Os status vêm do banco.
// Regra do 100%: exatamente no limite = atingido; só acima = ultrapassado.
export function Rule502030({ rule }: { rule: Rule502030 }) {
  const rows = [
    {
      label: "Despesas",
      target: 50,
      amount: rule.expenses,
      pct: rule.pctExpenses,
      color: "bg-flow-expense",
      status:
        rule.expensesStatus === "above"
          ? "Ultrapassou o limite de 50%"
          : Number(rule.pctExpenses) === 50
            ? "Limite de 50% atingido"
            : "Dentro do limite de 50%",
      tone: (rule.expensesStatus === "above" ? "bad" : "ok") as Tone,
    },
    {
      label: "Financiamentos e dívidas",
      target: 20,
      amount: rule.financing,
      pct: rule.pctFinancing,
      color: "bg-flow-financing",
      status:
        rule.financingStatus === "above"
          ? "Ultrapassou o limite de 20%"
          : Number(rule.pctFinancing) === 20
            ? "Limite de 20% atingido"
            : "Dentro do limite de 20%",
      tone: (rule.financingStatus === "above" ? "bad" : "ok") as Tone,
    },
    {
      label: "Aportes e investimentos",
      target: 30,
      amount: rule.investments,
      pct: rule.pctInvestments,
      color: "bg-flow-invest",
      status:
        rule.investmentsStatus === "at_or_above_minimum"
          ? "Mínimo de 30% cumprido"
          : "Abaixo do mínimo de 30%",
      tone: (rule.investmentsStatus === "at_or_above_minimum"
        ? "ok"
        : "warn") as Tone,
    },
  ];

  return (
    <ul className="flex flex-col gap-5">
      {rows.map((row) => {
        const pct = Number(row.pct ?? 0);
        return (
          <li key={row.label} className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between gap-2 text-sm">
              <span className="font-medium">{row.label}</span>
              <span className="text-base font-semibold">
                {pct.toLocaleString("pt-BR")}%
              </span>
            </div>
            <div className="relative" aria-hidden="true">
              <div className="bg-muted h-2.5 overflow-hidden rounded-full">
                <div
                  className={`${row.color} h-full`}
                  style={{ width: `${Math.min(100, pct)}%` }}
                />
              </div>
              <span
                className="bg-foreground absolute -top-1 h-4.5 w-0.5 rounded-full"
                style={{ left: `${row.target}%` }}
              />
            </div>
            <div className="flex flex-wrap justify-between gap-x-2 text-xs">
              <span className={TONE_CLASS[row.tone]}>{row.status}</span>
              <span className="text-muted-foreground tabular-nums">
                {formatBRL(row.amount)}
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

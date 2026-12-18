import type { DashboardSummary } from "@/server/dashboard/queries";
import { decimalToCents, formatBRL, formatCentsBRL } from "@/lib/finance/money";
import { Card } from "@/components/ui/card";
import { Meter } from "./panel";

// Abertura do Dashboard: quanto sobrou e para onde foi a renda do período,
// com o previsto × realizado logo abaixo.
export function IncomeFlow({ summary }: { summary: DashboardSummary }) {
  const free = decimalToCents(summary.freeCash);
  const income = Number(summary.netIncomeActual);
  const outflows = Number(summary.outflowsActual);
  // A barra representa a renda; se as saídas passam dela, representa as saídas.
  const scale = Math.max(income, outflows);

  const segments = [
    {
      label: "Despesas",
      value: summary.expensesActual,
      color: "bg-flow-expense",
    },
    {
      label: "Financiamentos",
      value: summary.financingActual,
      color: "bg-flow-financing",
    },
    {
      label: "Dívidas",
      value: summary.debtPaymentsActual,
      color: "bg-flow-debt",
    },
    {
      label: "Aportes",
      value: summary.contributionsActual,
      color: "bg-flow-invest",
    },
  ];

  const headline =
    scale === 0
      ? "Nada realizado neste período"
      : free < 0n
        ? "As saídas passaram da receita em"
        : "Sobrou no período";

  const columns = [
    {
      label: "Receitas",
      actual: summary.netIncomeActual,
      planned: summary.netIncomePlanned,
      color: "bg-success",
    },
    {
      label: "Saídas",
      actual: summary.outflowsActual,
      planned: summary.outflowsPlanned,
      // Só acima do previsto é estouro; igual é o previsto atingido.
      color:
        decimalToCents(summary.outflowsActual) >
        decimalToCents(summary.outflowsPlanned)
          ? "bg-destructive"
          : "bg-flow-expense",
    },
  ];

  return (
    <Card className="gap-0 overflow-hidden py-0">
      <div className="flex flex-col gap-4 p-5 md:p-6">
        <div>
          <h2 className="text-muted-foreground text-sm">{headline}</h2>
          <p
            className={`text-4xl font-semibold tracking-tight tabular-nums md:text-5xl ${
              free < 0n ? "text-destructive" : ""
            }`}
          >
            {formatCentsBRL(free < 0n ? -free : free)}
          </p>
        </div>

        <div
          className="bg-muted flex h-5 w-full gap-px overflow-hidden rounded-md"
          aria-hidden="true"
        >
          {segments.map(
            (segment) =>
              Number(segment.value) > 0 && (
                <div
                  key={segment.label}
                  className={segment.color}
                  style={{ width: `${(Number(segment.value) / scale) * 100}%` }}
                />
              )
          )}
        </div>

        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 md:grid-cols-4">
          {segments.map((segment) => (
            <div key={segment.label} className="flex flex-col gap-0.5">
              <dt className="text-muted-foreground flex items-center gap-2 text-xs">
                <span
                  className={`size-2.5 rounded-sm ${segment.color}`}
                  aria-hidden="true"
                />
                {segment.label}
              </dt>
              <dd className="text-sm font-semibold tabular-nums">
                {formatBRL(segment.value)}
              </dd>
            </div>
          ))}
        </dl>
      </div>

      <div className="bg-muted/40 grid grid-cols-1 divide-y border-t sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        {columns.map((column) => (
          <div key={column.label} className="flex flex-col gap-1.5 p-5">
            <span className="text-muted-foreground text-xs">
              {column.label}
            </span>
            <span className="text-xl font-semibold tabular-nums">
              {formatBRL(column.actual)}
            </span>
            <Meter
              value={column.actual}
              max={column.planned}
              className={column.color}
              label={`${column.label}: realizado sobre o previsto`}
            />
            <span className="text-muted-foreground text-xs tabular-nums">
              de {formatBRL(column.planned)} previstos
            </span>
          </div>
        ))}
        <div className="flex flex-col gap-1.5 p-5">
          <span className="text-muted-foreground text-xs">
            Saldo operacional
          </span>
          <span
            className={`text-xl font-semibold tabular-nums ${
              Number(summary.operatingBalance) < 0 ? "text-destructive" : ""
            }`}
          >
            {formatBRL(summary.operatingBalance)}
          </span>
          <span className="text-muted-foreground text-xs">
            Receitas menos despesas. Saldo previsto do período:{" "}
            <span className="whitespace-nowrap tabular-nums">
              {formatBRL(summary.balancePlanned)}
            </span>
          </span>
        </div>
      </div>
    </Card>
  );
}

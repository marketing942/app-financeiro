import {
  getDashboardSummary,
  getRule502030,
  listAlerts,
  listUpcomingPayments,
} from "@/server/dashboard/queries";
import { getCategorySpend } from "@/server/reports/queries";
import { formatBRL } from "@/lib/finance/money";
import { formatDateBR } from "@/lib/finance/labels";
import { AlertsPanel } from "@/components/alerts-panel";
import { Rule502030 } from "@/components/rule-50-20-30";
import { IncomeFlow } from "./income-flow";
import { Meter, Panel } from "./panel";

export async function OverviewView({
  workspaceId,
  from,
  to,
  analysisHref,
}: {
  workspaceId: string;
  from: string;
  to: string;
  analysisHref: string;
}) {
  const [summary, rule, categories, upcoming, alerts] = await Promise.all([
    getDashboardSummary(workspaceId, from, to),
    getRule502030(workspaceId, from, to),
    getCategorySpend(workspaceId, from, to),
    listUpcomingPayments(workspaceId, 15),
    listAlerts(workspaceId),
  ]);

  // O banco já devolve ordenado pelo realizado.
  const top = categories.filter((c) => Number(c.actualTotal) > 0).slice(0, 5);

  return (
    <div className="flex flex-col gap-4">
      {summary && <IncomeFlow summary={summary} />}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel
          title="Regra 50/20/30"
          description="Percentual da renda líquida realizada; o traço marca o limite. Aportes incluem os feitos em projetos, que não entram no resumo acima."
        >
          {rule && Number(rule.netIncome) > 0 ? (
            <Rule502030 rule={rule} />
          ) : (
            <p className="text-muted-foreground text-sm">
              Registre uma receita recebida no período para acompanhar a regra.
            </p>
          )}
        </Panel>

        <Panel
          title="Onde você mais gastou"
          href={analysisHref}
          linkLabel="Ver todas"
        >
          {top.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              Nenhuma despesa paga no período.
            </p>
          ) : (
            <ul className="flex flex-col gap-3.5">
              {top.map((category) => (
                <li key={category.categoryId} className="flex flex-col gap-1.5">
                  <div className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="truncate">{category.categoryName}</span>
                    <span className="font-semibold tabular-nums">
                      {formatBRL(category.actualTotal)}
                    </span>
                  </div>
                  <Meter
                    value={category.actualTotal}
                    max={top[0].actualTotal}
                    className="bg-flow-expense"
                    label={`${category.categoryName} em relação à maior categoria`}
                  />
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel
          title="Próximos vencimentos"
          description="Próximos 15 dias, independentemente do filtro."
          href="/despesas"
          linkLabel="Ver despesas"
        >
          {upcoming.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              Nada a vencer nos próximos dias.
            </p>
          ) : (
            <ul className="divide-y text-sm">
              {upcoming.slice(0, 8).map((payment) => (
                <li
                  key={payment.transactionId}
                  className="flex items-baseline justify-between gap-3 py-2 first:pt-0 last:pb-0"
                >
                  <span className="min-w-0 flex-1 truncate">
                    {payment.description}
                  </span>
                  <span className="text-muted-foreground text-xs whitespace-nowrap">
                    {formatDateBR(payment.dueDate)}
                  </span>
                  <span className="font-medium tabular-nums">
                    {formatBRL(payment.amount)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <AlertsPanel alerts={alerts} />
      </div>
    </div>
  );
}

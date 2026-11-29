import Link from "next/link";

import { getWealthEvolutionChart } from "@/server/dashboard/queries";
import { getNetWorth } from "@/server/assets/queries";
import { getYieldTotal } from "@/server/investments/queries";
import { listGoalProgress } from "@/server/goals/queries";
import { getProjectFinancials, listProjects } from "@/server/projects/queries";
import { decimalToCents, formatBRL, formatCentsBRL } from "@/lib/finance/money";
import {
  GOAL_STATUS_LABELS,
  GOAL_STATUS_VARIANTS,
  type GoalProgress,
} from "@/lib/finance/goals";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { NyloChart } from "@/app/(app)/nylo/nylo-chart";
import { Meter, Panel } from "./panel";

// Progresso da meta exibido sob o número correspondente.
function GoalReflection({ goal }: { goal: GoalProgress }) {
  const pct = goal.progressPercent ? Number(goal.progressPercent) : null;
  return (
    <div className="flex flex-col gap-1">
      {pct !== null && (
        <Meter
          value={String(pct)}
          max="100"
          label={`Progresso da meta ${goal.name}`}
        />
      )}
      <span className="text-muted-foreground text-xs">
        {pct !== null ? `${pct.toLocaleString("pt-BR")}% da ` : "Meta: "}
        meta de{" "}
        <span className="tabular-nums">{formatBRL(goal.targetValue)}</span>
      </span>
    </div>
  );
}

export async function WealthView({
  workspaceId,
  from,
  to,
}: {
  workspaceId: string;
  from: string;
  to: string;
}) {
  const [netWorth, yieldTotal, chart, goals, projects, projectFin] =
    await Promise.all([
      getNetWorth(workspaceId),
      getYieldTotal(workspaceId, from, to),
      getWealthEvolutionChart(workspaceId),
      listGoalProgress(workspaceId),
      listProjects(workspaceId),
      getProjectFinancials(workspaceId),
    ]);

  const netWorthGoal = goals.find(
    (g) => g.type === "net_worth" && g.status !== "expired"
  );
  const investedGoal = goals.find(
    (g) =>
      g.type === "investment" && !g.relatedEntityId && g.status !== "expired"
  );
  const activeGoals = goals
    .filter((g) => !["completed", "expired", "not_started"].includes(g.status))
    .slice(0, 5);
  const activeProjects = projects
    .filter((p) => !["canceled", "completed"].includes(p.status))
    .slice(0, 5);

  const yieldCents = decimalToCents(yieldTotal);

  return (
    <div className="flex flex-col gap-4">
      <Card className="grid grid-cols-1 gap-0 divide-y py-0 md:grid-cols-3 md:divide-x md:divide-y-0">
        <div className="flex flex-col gap-2 p-5">
          <span className="text-muted-foreground text-xs">
            Patrimônio líquido hoje
          </span>
          <span className="text-3xl font-semibold tracking-tight tabular-nums">
            {netWorth ? formatBRL(netWorth.netWorth) : "—"}
          </span>
          {netWorth && (
            <span className="text-muted-foreground text-xs">
              <span className="tabular-nums">
                {formatBRL(netWorth.grossWorth)}
              </span>{" "}
              em bens, menos{" "}
              <span className="tabular-nums">
                {formatBRL(netWorth.totalLiabilities)}
              </span>{" "}
              em dívidas
            </span>
          )}
          {netWorthGoal && <GoalReflection goal={netWorthGoal} />}
        </div>
        <div className="flex flex-col gap-2 p-5">
          <span className="text-muted-foreground text-xs">Total investido</span>
          <span className="text-3xl font-semibold tracking-tight tabular-nums">
            {netWorth ? formatBRL(netWorth.investmentsTotal) : "—"}
          </span>
          {investedGoal && <GoalReflection goal={investedGoal} />}
        </div>
        <div className="flex flex-col gap-2 p-5">
          <span className="text-muted-foreground text-xs">
            Rendimento no período
          </span>
          <span
            className={`text-3xl font-semibold tracking-tight tabular-nums ${
              yieldCents < 0n ? "text-destructive" : "text-primary"
            }`}
          >
            {yieldCents > 0n ? "+" : ""}
            {formatCentsBRL(yieldCents)}
          </span>
        </div>
      </Card>

      {chart && (
        <Panel
          title="Crescimento do patrimônio e investimentos"
          href="/patrimonio"
          linkLabel="Ver patrimônio"
        >
          <NyloChart chart={chart} bare />
        </Panel>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel
          title="Metas em andamento"
          href="/planejamento"
          linkLabel="Ver planejamento"
        >
          {activeGoals.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              Nenhuma meta em andamento.
            </p>
          ) : (
            <ul className="flex flex-col gap-3 text-sm">
              {activeGoals.map((goal) => (
                <li key={goal.goalId} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate">{goal.name}</span>
                  <span className="text-muted-foreground text-xs">
                    {goal.progressPercent
                      ? `${Number(goal.progressPercent).toLocaleString("pt-BR")}%`
                      : "—"}
                  </span>
                  <Badge variant={GOAL_STATUS_VARIANTS[goal.status]}>
                    {GOAL_STATUS_LABELS[goal.status]}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel
          title="Projetos"
          description="Resultado líquido de cada projeto."
          href="/projetos"
          linkLabel="Ver projetos"
        >
          {activeProjects.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              Nenhum projeto ativo.
            </p>
          ) : (
            <ul className="flex flex-col gap-3 text-sm">
              {activeProjects.map((project) => {
                const fin = projectFin.get(project.id);
                return (
                  <li
                    key={project.id}
                    className="flex items-center justify-between gap-2"
                  >
                    <Link
                      href={`/projetos/${project.id}`}
                      className="min-w-0 flex-1 truncate hover:underline"
                    >
                      {project.name}
                    </Link>
                    {fin && (
                      <span
                        className={`font-medium tabular-nums ${
                          Number(fin.netResult) < 0
                            ? "text-destructive"
                            : "text-primary"
                        }`}
                      >
                        {formatBRL(fin.netResult)}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}

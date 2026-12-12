import Link from "next/link";
import { Download, Sparkles } from "lucide-react";

import {
  getCategorySpend,
  getIncomeStatement,
  getMonthlySeries,
} from "@/server/reports/queries";
import { formatBRL } from "@/lib/finance/money";
import { formatMonthBR } from "@/lib/finance/labels";
import type { Period } from "@/lib/finance/period";
import type { ChartPayload } from "@/lib/ai/schemas";
import { Button } from "@/components/ui/button";
import { NyloChart } from "@/app/(app)/nylo/nylo-chart";
import { CategoryTable } from "./category-table";
import { Panel } from "./panel";
import { PrintButton } from "./print-button";

export async function AnalysisView({
  workspaceId,
  de,
  ate,
  canExport,
}: Period & { workspaceId: string; canExport: boolean }) {
  const from = `${de}-01`;
  const to = `${ate}-01`;
  const [incomes, categories, series] = await Promise.all([
    getIncomeStatement(workspaceId, from, to),
    getCategorySpend(workspaceId, from, to),
    getMonthlySeries(workspaceId, from, to),
  ]);

  const evolution: ChartPayload | null =
    series.length > 1
      ? {
          kind: "evolucao_patrimonio",
          title: "Evolução mensal (realizado)",
          points: series.map((row) => ({
            label: row.month,
            values: {
              receitas: row.netIncomeActual,
              despesas: row.expensesActual,
              "caixa livre": row.freeCash,
            },
          })),
        }
      : null;

  const csv = (tipo: string) =>
    `/api/relatorios/csv?de=${de}&ate=${ate}&tipo=${tipo}`;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap justify-end gap-2 print:hidden">
        {canExport && (
          <>
            <Button size="sm" variant="outline" asChild>
              <a href={csv("categorias")}>
                <Download />
                CSV categorias
              </a>
            </Button>
            <Button size="sm" variant="outline" asChild>
              <a href={csv("mensal")}>
                <Download />
                CSV mensal
              </a>
            </Button>
          </>
        )}
        <PrintButton />
        <Button size="sm" variant="outline" asChild>
          <Link href="/nylo">
            <Sparkles />
            Pedir resumo à Nylo
          </Link>
        </Button>
      </div>

      <Panel
        title="Despesas por categoria"
        description="Inclui financiamentos. Diferença é realizado menos previsto. Clique nos cabeçalhos para ordenar."
      >
        {categories.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            Nenhuma despesa categorizada no período.
          </p>
        ) : (
          <CategoryTable rows={categories} />
        )}
      </Panel>

      {incomes && (
        <Panel
          title="Receitas"
          description="Bruto menos descontos é o líquido."
        >
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-muted-foreground border-b text-left text-xs">
                  <th className="py-2 pr-4 font-medium">
                    <span className="sr-only">Tipo</span>
                  </th>
                  <th className="py-2 pr-4 text-right font-medium">Bruto</th>
                  <th className="py-2 pr-4 text-right font-medium">
                    Descontos
                  </th>
                  <th className="py-2 text-right font-medium">Líquido</th>
                </tr>
              </thead>
              <tbody>
                {[
                  {
                    label: "Previsto",
                    values: [
                      incomes.grossPlanned,
                      incomes.deductionsPlanned,
                      incomes.netPlanned,
                    ],
                  },
                  {
                    label: "Realizado",
                    values: [
                      incomes.grossActual,
                      incomes.deductionsActual,
                      incomes.netActual,
                    ],
                  },
                ].map((row) => (
                  <tr key={row.label} className="border-b last:border-0">
                    <th scope="row" className="py-2 pr-4 text-left font-normal">
                      {row.label}
                    </th>
                    {row.values.map((value, index) => (
                      <td
                        key={index}
                        className="py-2 pl-4 text-right tabular-nums"
                      >
                        {formatBRL(value)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      {evolution && (
        <Panel title="Evolução mensal">
          <NyloChart chart={evolution} bare />
        </Panel>
      )}

      {series.length > 0 && (
        <Panel title="Mês a mês" description="Valores realizados.">
          <div className="overflow-x-auto">
            <table className="w-full text-sm whitespace-nowrap">
              <thead>
                <tr className="text-muted-foreground border-b text-right text-xs">
                  <th className="py-2 pr-4 text-left font-medium">Mês</th>
                  <th className="py-2 pl-4 font-medium">Receita líquida</th>
                  <th className="py-2 pl-4 font-medium">Despesas</th>
                  <th className="py-2 pl-4 font-medium">Financiamentos</th>
                  <th className="py-2 pl-4 font-medium">Aportes</th>
                  <th className="py-2 pl-4 font-medium">Dívidas</th>
                  <th className="py-2 pl-4 font-medium">Caixa livre</th>
                </tr>
              </thead>
              <tbody>
                {series.map((row) => (
                  <tr key={row.month} className="border-b last:border-0">
                    <th
                      scope="row"
                      className="py-2 pr-4 text-left font-normal first-letter:uppercase"
                    >
                      {formatMonthBR(row.month)}
                    </th>
                    {[
                      row.netIncomeActual,
                      row.expensesActual,
                      row.financingActual,
                      row.contributionsActual,
                      row.debtPaymentsActual,
                    ].map((value, index) => (
                      <td
                        key={index}
                        className="py-2 pl-4 text-right tabular-nums"
                      >
                        {formatBRL(value)}
                      </td>
                    ))}
                    <td
                      className={`py-2 pl-4 text-right font-medium tabular-nums ${
                        Number(row.freeCash) < 0 ? "text-destructive" : ""
                      }`}
                    >
                      {formatBRL(row.freeCash)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
    </div>
  );
}

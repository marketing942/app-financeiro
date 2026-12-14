import { buildCsv } from "@/lib/reports/csv";
import { getCategorySpend, getMonthlySeries } from "@/server/reports/queries";

// O CSV das telas de relatório, usado pela rota de download e pela IA.
export async function buildReport(
  workspaceId: string,
  type: "categorias" | "mensal",
  de: string, // yyyy-MM
  ate: string
): Promise<{ filename: string; csv: string }> {
  const from = `${de}-01`;
  const to = `${ate}-01`;

  if (type === "categorias") {
    const rows = await getCategorySpend(workspaceId, from, to);
    return {
      filename: `despesas-por-categoria_${de}_${ate}.csv`,
      csv: buildCsv(
        ["Categoria", "Previsto", "Realizado"],
        rows.map((r) => [r.categoryName, r.plannedTotal, r.actualTotal])
      ),
    };
  }

  const rows = await getMonthlySeries(workspaceId, from, to);
  return {
    filename: `resumo-mensal_${de}_${ate}.csv`,
    csv: buildCsv(
      [
        "Mês",
        "Receita líquida",
        "Despesas",
        "Financiamentos",
        "Aportes",
        "Pagamentos de dívidas",
        "Caixa livre",
      ],
      rows.map((r) => [
        r.month,
        r.netIncomeActual,
        r.expensesActual,
        r.financingActual,
        r.contributionsActual,
        r.debtPaymentsActual,
        r.freeCash,
      ])
    ),
  };
}

import type { Metadata } from "next";
import Link from "next/link";

import { getActiveWorkspace } from "@/server/workspaces/queries";
import { periodTitle, resolvePeriod } from "@/lib/finance/period";
import { cn } from "@/lib/utils";
import { PrivacyToggle } from "@/components/privacy-toggle";
import { PeriodBar } from "@/components/dashboard/period-bar";
import { OverviewView } from "@/components/dashboard/overview-view";
import { AnalysisView } from "@/components/dashboard/analysis-view";
import { WealthView } from "@/components/dashboard/wealth-view";
import { currentMonthISO } from "@/lib/finance/today";
import { resolvePermission } from "@/lib/permissions";

export const metadata: Metadata = { title: "Dashboard" };

const VIEWS = [
  { key: "resumo", label: "Resumo" },
  { key: "relatorios", label: "Relatórios" },
  { key: "patrimonio", label: "Patrimônio e metas" },
] as const;

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{
    de?: string;
    ate?: string;
    mes?: string;
    visao?: string;
  }>;
}) {
  const params = await searchParams;
  const currentMonth = currentMonthISO();
  const { de, ate } = resolvePeriod(params, currentMonth);
  const view = VIEWS.find((v) => v.key === params.visao)?.key ?? "resumo";

  const { active } = await getActiveWorkspace();
  if (!active) return null;

  const range = { workspaceId: active.id, from: `${de}-01`, to: `${ate}-01` };
  const href = (key: string) => `/?visao=${key}&de=${de}&ate=${ate}`;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
          {/* Na impressão o filtro some; o período continua identificado. */}
          <p className="hidden text-sm first-letter:uppercase print:block">
            {periodTitle({ de, ate })}
          </p>
        </div>
        <div className="print:hidden">
          <PrivacyToggle />
        </div>
      </div>

      <nav
        aria-label="Seções do Dashboard"
        className="flex gap-1 overflow-x-auto border-b print:hidden"
      >
        {VIEWS.map((item) => (
          <Link
            key={item.key}
            href={href(item.key)}
            aria-current={view === item.key ? "page" : undefined}
            className={cn(
              "-mb-px border-b-2 px-3 py-2 text-sm font-medium whitespace-nowrap",
              view === item.key
                ? "border-primary text-foreground"
                : "text-muted-foreground hover:text-foreground border-transparent"
            )}
          >
            {item.label}
          </Link>
        ))}
      </nav>

      <PeriodBar
        key={`${view}-${de}-${ate}`}
        de={de}
        ate={ate}
        view={view}
        currentMonth={currentMonth}
      />

      {view === "resumo" && (
        <OverviewView {...range} analysisHref={href("relatorios")} />
      )}
      {view === "relatorios" && (
        <AnalysisView
          workspaceId={active.id}
          de={de}
          ate={ate}
          canExport={resolvePermission(
            active.role,
            active.permissions,
            "export_reports"
          )}
        />
      )}
      {view === "patrimonio" && <WealthView {...range} />}
    </div>
  );
}

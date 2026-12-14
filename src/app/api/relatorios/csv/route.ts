import { NextResponse } from "next/server";
import { z } from "zod";

import { createClient } from "@/lib/supabase/server";
import { getActiveWorkspace } from "@/server/workspaces/queries";
import { buildReport } from "@/server/reports/export";
import { resolvePermission } from "@/lib/permissions";

export const runtime = "nodejs";

const paramsSchema = z.object({
  de: z.string().regex(/^\d{4}-\d{2}$/),
  ate: z.string().regex(/^\d{4}-\d{2}$/),
  tipo: z.enum(["categorias", "mensal"]),
});

export async function GET(request: Request) {
  const url = new URL(request.url);
  const parsed = paramsSchema.safeParse({
    de: url.searchParams.get("de"),
    ate: url.searchParams.get("ate"),
    tipo: url.searchParams.get("tipo"),
  });
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Parâmetros inválidos." },
      {
        status: 400,
      }
    );
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  }
  const { active } = await getActiveWorkspace();
  if (!active) {
    return NextResponse.json({ error: "Sem espaço ativo." }, { status: 403 });
  }

  if (!resolvePermission(active.role, active.permissions, "export_reports")) {
    return NextResponse.json(
      { error: "Você não tem permissão para exportar relatórios." },
      { status: 403 }
    );
  }

  const { csv, filename } = await buildReport(
    active.id,
    parsed.data.tipo,
    parsed.data.de,
    parsed.data.ate
  );

  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}

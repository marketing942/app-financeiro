import { NextResponse } from "next/server";

import { pingDatabase } from "@/lib/supabase/keepalive";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Público e sem dados: só confirma que o banco respondeu. Pode ser chamado
// por um monitor externo gratuito (cron-job.org, UptimeRobot) como rede de
// segurança contra a pausa do Supabase, independente do cron da Vercel.
export async function GET() {
  const result = await pingDatabase();
  return NextResponse.json(
    { ok: result.ok, via: result.via, at: new Date().toISOString() },
    { status: result.ok ? 200 : 503, headers: { "Cache-Control": "no-store" } }
  );
}

import { NextResponse } from "next/server";

import { createServiceClient } from "@/lib/supabase/service";
import { pingDatabase } from "@/lib/supabase/keepalive";

export const runtime = "nodejs";
export const maxDuration = 300;

// Cron diário (vercel.json): atrasos, horizonte de recorrências, alertas
// e expiração de conversas da Nylo. Autenticado por CRON_SECRET.
export async function GET(request: Request) {
  // Anti-pausa primeiro e incondicional: gera atividade no banco mesmo se
  // CRON_SECRET ou a service_role estiverem ausentes/errados — sem isso, um
  // segredo mal configurado fazia o cron responder 401 sem tocar no banco e
  // o Supabase gratuito pausava após 7 dias.
  const keepalive = await pingDatabase();
  if (!keepalive.ok) {
    console.error("[cron] keepalive falhou:", keepalive.error);
  }

  const secret = process.env.CRON_SECRET;
  const authorization = request.headers.get("authorization");
  if (!secret || authorization !== `Bearer ${secret}`) {
    return NextResponse.json(
      { error: "unauthorized", keepalive: keepalive.ok },
      { status: 401 }
    );
  }

  const supabase = createServiceClient();
  if (!supabase) {
    return NextResponse.json(
      { error: "service client not configured", keepalive: keepalive.ok },
      { status: 503 }
    );
  }

  const { data, error } = await supabase.rpc("run_daily_maintenance");
  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, keepalive: keepalive.ok, result: data });
}

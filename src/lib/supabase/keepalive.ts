import "server-only";

import { createClient as createSupabaseClient } from "@supabase/supabase-js";

import { createServiceClient } from "@/lib/supabase/service";

export type KeepaliveResult = { ok: boolean; via: string; error?: string };

// Gera atividade real no Postgres para o projeto gratuito não ser pausado.
// 1º: função pública keepalive() com a chave anon (não exige segredos);
// 2º (fallback, se a migration ainda não foi aplicada): consulta mínima com
// o cliente service_role, quando configurado.
export async function pingDatabase(): Promise<KeepaliveResult> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) {
    return { ok: false, via: "none", error: "Supabase env vars ausentes" };
  }

  const publicClient = createSupabaseClient(url, anon, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await publicClient.rpc("keepalive");
  if (!error) return { ok: true, via: "anon:keepalive" };

  const service = createServiceClient();
  if (service) {
    const { error: serviceError } = await service
      .from("category_templates")
      .select("id")
      .limit(1);
    if (!serviceError) return { ok: true, via: "service:select" };
    return { ok: false, via: "service:select", error: serviceError.message };
  }

  return { ok: false, via: "anon:keepalive", error: error.message };
}

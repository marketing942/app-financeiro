import { cache } from "react";
import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";

import { aiActor } from "@/lib/ai/actor";

export async function createClient(options?: {
  headers?: Record<string, string>;
}): Promise<SupabaseClient> {
  // Dentro de uma ação de IA, vale o cliente preparado por quem a executa.
  const actor = aiActor.getStore();
  if (actor) return actor.supabase;

  const cookieStore = await cookies();

  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      global: { headers: options?.headers },
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            );
          } catch {
            // Chamado a partir de um Server Component: o proxy (updateSession)
            // é quem renova a sessão, então ignorar é seguro.
          }
        },
      },
    }
  );
}

export type SessionUser = {
  id: string;
  email: string;
  fullName: string | null;
};

// Usuário da sessão, verificado (assinatura do JWT) e memorizado por
// requisição: layout e página compartilham a mesma verificação.
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (!claims?.sub) return null;

  const metadata = (claims.user_metadata ?? {}) as Record<string, unknown>;
  return {
    id: claims.sub,
    email: typeof claims.email === "string" ? claims.email : "",
    fullName:
      typeof metadata.full_name === "string" ? metadata.full_name : null,
  };
});

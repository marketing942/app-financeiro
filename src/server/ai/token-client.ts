import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Cliente que age com a identidade de um token: o banco aplica as regras da
// pessoa (e, se o token for de uma IA externa, as restrições da migração
// 0027). Não usa cookies, então vale também depois que a resposta começou.
export function tokenClient(
  token: string,
  headers?: Record<string, string>
): SupabaseClient {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: {
        headers: { Authorization: `Bearer ${token}`, ...headers },
      },
    }
  );
}

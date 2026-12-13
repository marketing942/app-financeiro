import { AsyncLocalStorage } from "node:async_hooks";
import type { SupabaseClient } from "@supabase/supabase-js";

import type { WorkspaceSummary } from "@/server/workspaces/queries";

// Quando uma IA executa uma ação, as server actions do site rodam com o
// cliente Supabase dela (token e cabeçalhos da ação) em vez dos cookies.
// Assim valem exatamente as mesmas regras da tela, sem código duplicado.
export type AiActor = {
  supabase: SupabaseClient;
  workspace: WorkspaceSummary;
};

export const aiActor = new AsyncLocalStorage<AiActor>();

import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";

import { aiActor } from "@/lib/ai/actor";
import {
  changedRecords,
  changedRows,
  type ChangedRecord,
  type ChangedRow,
} from "@/server/ai/changes";
import type { AiCommand } from "@/server/ai/command";
import { CommandError, type AiContext } from "@/server/ai/context";
import type { WorkspaceSummary } from "@/server/workspaces/queries";

export type AiSession = {
  userId: string;
  workspace: WorkspaceSummary;
  canWrite: boolean;
  // Cliente com a identidade da pessoa; os cabeçalhos nomeiam a ação.
  createClient: (headers?: Record<string, string>) => Promise<SupabaseClient>;
};

export type CommandOutcome =
  | {
      ok: true;
      data: unknown;
      summary: string;
      actionId: string | null;
      changes: ChangedRow[];
      records: ChangedRecord[];
    }
  | { ok: false; error: string; actionId: string | null };

// Freio contra uma IA em laço.
const HOURLY_ACTION_LIMIT = 300;
const MAX_LISTED_CHANGES = 24;

function errorText(error: unknown): string {
  if (error instanceof CommandError) return error.message;
  if (error instanceof z.ZodError) {
    return `Dados inválidos: ${error.issues
      .map((i) => `${i.path.join(".") || "pedido"}: ${i.message}`)
      .join("; ")}`;
  }
  console.error("[ia] falha ao executar comando:", error);
  return "Não foi possível concluir a operação. Tente novamente.";
}

export async function executeCommand(
  command: AiCommand,
  input: unknown,
  session: AiSession
): Promise<CommandOutcome> {
  const base = {
    workspace: session.workspace,
    userId: session.userId,
    canWrite: session.canWrite,
  };

  if (!command.write) {
    try {
      const supabase = await session.createClient();
      const result = await aiActor.run(
        { supabase, workspace: session.workspace },
        () => command.run({ ...base, supabase }, input ?? {})
      );
      return { ok: true, ...result, actionId: null, changes: [], records: [] };
    } catch (error) {
      return { ok: false, error: errorText(error), actionId: null };
    }
  }

  if (!session.canWrite) {
    return {
      ok: false,
      error:
        "Esta conexão é somente leitura. Para lançar ou alterar, o usuário precisa reconectar permitindo alterações.",
      actionId: null,
    };
  }

  const actionId = randomUUID();
  const supabase = await session.createClient({
    "x-ai-action": actionId,
    "x-ai-tool": command.name,
    "x-ai-workspace": session.workspace.id,
  });

  const { count } = await supabase
    .from("ai_actions")
    .select("id", { count: "exact", head: true })
    .eq("user_id", session.userId)
    .gte("created_at", new Date(Date.now() - 3_600_000).toISOString());
  if ((count ?? 0) >= HOURLY_ACTION_LIMIT) {
    return {
      ok: false,
      error: "Muitas alterações na última hora. Aguarde um pouco.",
      actionId: null,
    };
  }

  const ctx: AiContext = { ...base, supabase, actionId };
  let result: { data: unknown; summary: string } | null = null;
  let failure: string | null = null;
  try {
    result = await aiActor.run({ supabase, workspace: session.workspace }, () =>
      command.run(ctx, input ?? {})
    );
  } catch (error) {
    failure = errorText(error);
  }

  // Fecha a ação mesmo com erro: o que chegou a ser gravado fica no
  // histórico e pode ser desfeito.
  const summary = result?.summary ?? `${command.title} (incompleto)`;
  const { error: sealError } = await supabase.rpc("seal_ai_action", {
    p_action: actionId,
    p_summary: summary,
  });
  if (sealError) console.error("[ia] falha ao fechar a ação:", sealError);

  const { total, changes, records, written } = await describeChanges(
    supabase,
    actionId
  );
  const recorded = written ? actionId : null;

  if (failure !== null || !result) {
    return { ok: false, error: failure ?? "Falha.", actionId: recorded };
  }
  return {
    ok: true,
    data:
      total > changes.length
        ? { ...(result.data as object), total_de_lancamentos: total }
        : result.data,
    summary,
    actionId: recorded,
    changes,
    records,
  };
}

async function describeChanges(
  supabase: SupabaseClient,
  actionId: string
): Promise<{
  total: number;
  changes: ChangedRow[];
  records: ChangedRecord[];
  written: boolean;
}> {
  const { data } = await supabase
    .from("ai_action_changes")
    .select("table_name, row_id, op, before, after")
    .eq("action_id", actionId)
    .order("id", { ascending: true });
  const journal = data ?? [];
  const changes = changedRows(
    journal.filter((c) => c.table_name === "transactions")
  );
  return {
    total: changes.length,
    changes: changes.slice(0, MAX_LISTED_CHANGES),
    records: changedRecords(journal).slice(0, MAX_LISTED_CHANGES),
    written: journal.length > 0,
  };
}

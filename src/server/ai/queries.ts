import { createClient } from "@/lib/supabase/server";
import {
  changedRecords,
  changedRows,
  type ChangedRecord,
  type ChangedRow,
} from "@/server/ai/changes";

export type AiConnection = {
  id: string;
  clientName: string;
  canWrite: boolean;
  createdAt: string;
  lastUsedAt: string | null;
  workspaceName: string | null;
  // Preenchido quando é a conexão de outra pessoa (visão do proprietário).
  personName: string | null;
  // Bloqueada, mas com o login do aplicativo ainda ativo.
  pendingSignOut: boolean;
};

export type AiActionEntry = {
  id: string;
  summary: string;
  who: string;
  personName: string | null;
  createdAt: string;
  undone: boolean;
  // Do histórico do banco: o resumo acima é só o rótulo da ação.
  changes: ChangedRow[];
  records: ChangedRecord[];
  hasMore: boolean;
  // Mexeu só em repetições ou pagamentos parciais.
  otherChanges: boolean;
};

const LISTED_CHANGES = 10;
const READ_CHANGES = 60;

const name = (profile: unknown) =>
  (profile as { full_name: string | null } | null)?.full_name ?? null;

export async function getAiConnections(
  userId: string,
  workspaceId: string
): Promise<AiConnection[]> {
  const supabase = await createClient();
  const [{ data }, grants] = await Promise.all([
    supabase
      .from("ai_connections")
      .select(
        "id, user_id, client_id, client_name, can_write, created_at, last_used_at, revoked_at, workspace:workspaces(name), profile:profiles(full_name)"
      )
      .or(`user_id.eq.${userId},workspace_id.eq.${workspaceId}`)
      .order("created_at", { ascending: false }),
    // Falha quando o servidor OAuth está desligado no Supabase.
    supabase.auth.oauth.listGrants(),
  ]);
  const granted = new Set((grants.data ?? []).map((g) => g.client.id));

  return (data ?? []).flatMap((row) => {
    const own = row.user_id === userId;
    const pendingSignOut =
      !!row.revoked_at && own && granted.has(row.client_id);
    if (row.revoked_at && !pendingSignOut) return [];
    return [
      {
        id: row.id,
        clientName: row.client_name,
        canWrite: row.can_write,
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at,
        workspaceName:
          (row.workspace as unknown as { name: string } | null)?.name ?? null,
        personName: own ? null : (name(row.profile) ?? "Outro membro"),
        pendingSignOut,
      },
    ];
  });
}

export async function getAiActions(
  userId: string,
  workspaceId: string,
  limit = 30
): Promise<AiActionEntry[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("ai_actions")
    .select(
      "id, user_id, origin, client_name, summary, created_at, undone_at, profile:profiles(full_name)"
    )
    .eq("workspace_id", workspaceId)
    .order("created_at", { ascending: false })
    .limit(limit);
  return Promise.all(
    (data ?? []).map(async (row) => {
      // Uma consulta por ação: um limite geral esconderia as mais antigas.
      const { data: journal, count } = await supabase
        .from("ai_action_changes")
        .select("table_name, row_id, op, before, after", { count: "exact" })
        .eq("action_id", row.id)
        .order("id", { ascending: true })
        .limit(READ_CHANGES);
      const changes = changedRows(
        (journal ?? []).filter((c) => c.table_name === "transactions")
      );
      const records = changedRecords(journal ?? []);
      return {
        id: row.id,
        summary: row.summary || "Alteração",
        who: row.origin === "nylo" ? "Nylo" : (row.client_name ?? "IA externa"),
        personName:
          row.user_id === userId ? null : (name(row.profile) ?? "Outro membro"),
        createdAt: row.created_at,
        undone: !!row.undone_at,
        changes: changes.slice(0, LISTED_CHANGES),
        records: records.slice(0, LISTED_CHANGES),
        hasMore: changes.length > LISTED_CHANGES || (count ?? 0) > READ_CHANGES,
        otherChanges:
          changes.length === 0 && records.length === 0 && (count ?? 0) > 0,
      };
    })
  );
}

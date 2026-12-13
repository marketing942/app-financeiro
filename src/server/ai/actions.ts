"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { checkRedirect } from "@/lib/ai/redirect-hosts";
import { createClient } from "@/lib/supabase/server";
import { undoErrorMessage } from "@/server/ai/commands";
import { getUserWorkspaces } from "@/server/workspaces/queries";

type ActionResult = { error: string } | { success: true };

const decisionSchema = z.object({
  authorizationId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
  decision: z.enum(["approve", "deny"]),
  workspaceId: z.string().uuid().optional(),
  access: z.enum(["write", "read"]).default("write"),
});

// Botões "Autorizar" e "Recusar" da tela /oauth/consent.
export async function decideAuthorization(formData: FormData): Promise<void> {
  const parsed = decisionSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect("/oauth/consent");
  const { authorizationId, decision, workspaceId, access } = parsed.data;

  const back = (erro: string) =>
    `/oauth/consent?authorization_id=${authorizationId}&erro=${erro}`;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(back(""))}`);

  const { data: details, error } =
    await supabase.auth.oauth.getAuthorizationDetails(authorizationId);
  if (error || !details) redirect(back("expirado"));
  if (!("authorization_id" in details)) redirect(details.redirect_url);

  if (decision === "deny") {
    const { data } = await supabase.auth.oauth.denyAuthorization(
      authorizationId,
      { skipBrowserRedirect: true }
    );
    redirect(data?.redirect_url ?? "/");
  }

  if (!checkRedirect(details.redirect_uri).allowed) {
    redirect(back("origem"));
  }
  const workspace = (await getUserWorkspaces()).find(
    (w) => w.id === workspaceId
  );
  if (!workspace) redirect(back("espaco"));

  // A conexão é gravada ANTES de aprovar: sem ela a IA não acessa nada.
  const clientName =
    details.client.name?.trim().slice(0, 120) || "Aplicativo de IA";
  const { error: saveError } = await supabase.from("ai_connections").upsert(
    {
      user_id: user.id,
      workspace_id: workspace.id,
      client_id: details.client.id,
      client_name: clientName,
      can_write: access === "write",
      revoked_at: null,
    },
    { onConflict: "user_id,client_id" }
  );
  if (saveError) {
    console.error("[ia] falha ao gravar conexão:", saveError);
    redirect(back("falha"));
  }

  await supabase.from("audit_logs").insert({
    workspace_id: workspace.id,
    user_id: user.id,
    action: "ai.connection_authorized",
    entity_type: "ai_connection",
    summary: `IA "${clientName}" autorizada (${access === "write" ? "consultar e lançar" : "somente consultar"})`,
  });

  const { data: approved, error: approveError } =
    await supabase.auth.oauth.approveAuthorization(authorizationId, {
      skipBrowserRedirect: true,
    });
  if (approveError || !approved) redirect(back("expirado"));
  redirect(approved.redirect_url);
}

const idSchema = z.string().uuid();

export async function disconnectAiConnection(
  connectionId: string
): Promise<ActionResult> {
  const id = idSchema.safeParse(connectionId);
  if (!id.success) return { error: "Conexão não encontrada." };
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { error: "Sua sessão expirou. Entre novamente." };

  const { data: connection } = await supabase
    .from("ai_connections")
    .select("id, user_id, workspace_id, client_id, client_name, revoked_at")
    .eq("id", id.data)
    .maybeSingle();
  if (!connection) return { error: "Conexão não encontrada." };

  // Primeiro o bloqueio no banco, que vale na hora.
  if (!connection.revoked_at) {
    const { data: updated, error } = await supabase
      .from("ai_connections")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", connection.id)
      .select("id");
    if (error || !updated?.length) {
      return { error: "Não foi possível desconectar." };
    }
    await supabase.from("audit_logs").insert({
      workspace_id: connection.workspace_id,
      user_id: user.id,
      action: "ai.connection_revoked",
      entity_type: "ai_connection",
      entity_id: connection.id,
      summary: `IA "${connection.client_name}" desconectada`,
    });
  }
  revalidatePath("/configuracoes/ia");

  // Depois o login do aplicativo (só a própria pessoa consegue encerrar).
  if (connection.user_id === user.id) {
    const { error } = await supabase.auth.oauth.revokeGrant({
      clientId: connection.client_id,
    });
    if (error && error.status !== 404) {
      console.error("[ia] falha ao encerrar o login:", error);
      return {
        error:
          "A IA já está bloqueada, mas o login dela não foi encerrado. Toque em desconectar de novo.",
      };
    }
  }
  return { success: true };
}

export async function undoAiAction(actionId: string): Promise<ActionResult> {
  const id = idSchema.safeParse(actionId);
  if (!id.success) return { error: "Ação não encontrada." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("undo_ai_action", { p_action: id.data });
  if (error) return { error: undoErrorMessage(error.message) };
  revalidatePath("/", "layout");
  return { success: true };
}

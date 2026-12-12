"use server";

import { revalidatePath } from "next/cache";

import { createClient } from "@/lib/supabase/server";
import {
  cardIdSchema,
  cardSchema,
  cardUpdateSchema,
} from "@/lib/validation/finance";
import { getActiveWorkspace } from "@/server/workspaces/queries";

const GENERIC_ERROR = "Não foi possível concluir a operação. Tente novamente.";
const PATHS = ["/configuracoes/contas", "/despesas"];

type ActionResult = { error: string } | { success: true };

// Cartões: qualquer membro ativo cadastra e edita; só o proprietário exclui
// (mesmas regras da RLS de payment_methods).
async function requireMemberContext() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { active } = await getActiveWorkspace();
  if (!active) return null;
  return { supabase, user, workspace: active };
}

async function finish(
  ctx: NonNullable<Awaited<ReturnType<typeof requireMemberContext>>>,
  action: string,
  cardId: string,
  summary: string
): Promise<ActionResult> {
  await ctx.supabase.from("audit_logs").insert({
    workspace_id: ctx.workspace.id,
    user_id: ctx.user.id,
    action,
    entity_type: "payment_method",
    entity_id: cardId,
    summary,
  });
  for (const path of PATHS) revalidatePath(path);
  return { success: true };
}

export async function saveCard(input: unknown): Promise<ActionResult> {
  const isUpdate = !!(input as { cardId?: string })?.cardId;
  const parsed = (isUpdate ? cardUpdateSchema : cardSchema).safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  }
  const ctx = await requireMemberContext();
  if (!ctx) return { error: GENERIC_ERROR };

  const d = parsed.data;
  if (d.accountId) {
    const { data: acc } = await ctx.supabase
      .from("financial_accounts")
      .select("id")
      .eq("id", d.accountId)
      .eq("workspace_id", ctx.workspace.id)
      .maybeSingle();
    if (!acc) return { error: "Conta de saída inválida." };
  }
  const values = {
    account_id: d.accountId || null,
    label: d.label,
    institution: d.institution,
    color: d.color ?? null,
    closing_day: d.closingDay,
    due_day: d.dueDay,
  };
  const table = ctx.supabase.from("payment_methods");
  const query =
    "cardId" in d
      ? table
          .update(values)
          .eq("id", d.cardId as string)
          .eq("workspace_id", ctx.workspace.id)
      : table.insert({
          ...values,
          workspace_id: ctx.workspace.id,
          kind: "credit",
        });

  const { data, error } = await query.select("id").maybeSingle();
  if (error || !data) return { error: GENERIC_ERROR };

  return finish(
    ctx,
    isUpdate ? "card.updated" : "card.created",
    data.id,
    `Cartão "${d.label}" ${isUpdate ? "atualizado" : "criado"}`
  );
}

export async function setCardArchived(
  input: unknown,
  archived: boolean
): Promise<ActionResult> {
  const parsed = cardIdSchema.safeParse(input);
  if (!parsed.success) return { error: GENERIC_ERROR };
  const ctx = await requireMemberContext();
  if (!ctx) return { error: GENERIC_ERROR };

  const { data, error } = await ctx.supabase
    .from("payment_methods")
    .update({ archived_at: archived ? new Date().toISOString() : null })
    .eq("id", parsed.data.cardId)
    .eq("workspace_id", ctx.workspace.id)
    .select("label")
    .maybeSingle();
  if (error || !data) return { error: GENERIC_ERROR };

  return finish(
    ctx,
    archived ? "card.archived" : "card.unarchived",
    parsed.data.cardId,
    `Cartão "${data.label}" ${archived ? "arquivado" : "reativado"}`
  );
}

// Exclusão definitiva só para cartão sem lançamentos (a chave estrangeira
// recusa); com histórico, arquivar.
export async function deleteCard(input: unknown): Promise<ActionResult> {
  const parsed = cardIdSchema.safeParse(input);
  if (!parsed.success) return { error: GENERIC_ERROR };
  const ctx = await requireMemberContext();
  if (!ctx) return { error: GENERIC_ERROR };
  if (ctx.workspace.role !== "owner") {
    return { error: "Apenas o proprietário exclui cartões." };
  }

  const { data, error } = await ctx.supabase
    .from("payment_methods")
    .delete()
    .eq("id", parsed.data.cardId)
    .eq("workspace_id", ctx.workspace.id)
    .select("label")
    .maybeSingle();
  if (error?.code === "23503") {
    return {
      error: "Há lançamentos neste cartão. Arquive-o em vez de excluir.",
    };
  }
  if (error || !data) return { error: GENERIC_ERROR };

  return finish(
    ctx,
    "card.deleted",
    parsed.data.cardId,
    `Cartão "${data.label}" excluído`
  );
}

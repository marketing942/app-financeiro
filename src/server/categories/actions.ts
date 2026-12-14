"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { createClient } from "@/lib/supabase/server";
import { resolvePermission } from "@/lib/permissions";
import {
  categoryIdSchema,
  categorySchema,
  categoryUpdateSchema,
  moneySchema,
  reorderCategorySchema,
} from "@/lib/validation/finance";
import { getActiveWorkspace } from "@/server/workspaces/queries";
import { todayISO } from "@/lib/finance/today";

const limitSchema = z.object({
  categoryId: z.string().uuid(),
  monthlyLimit: moneySchema.optional().or(z.literal("")),
});

const GENERIC_ERROR = "Não foi possível concluir a operação. Tente novamente.";
const NO_PERMISSION =
  "Você não tem permissão para editar categorias neste espaço.";

type ActionResult = { error: string } | { success: true; atEdge?: true };

// Editar categorias exige owner ou a permissão granular edit_categories
// (o RLS revalida no banco; aqui produzimos o erro amigável).
async function requireCategoryEditor() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const { active } = await getActiveWorkspace();
  if (!active) return null;
  if (!resolvePermission(active.role, active.permissions, "edit_categories")) {
    return null;
  }

  return { supabase, user, workspace: active };
}

async function audit(
  ctx: NonNullable<Awaited<ReturnType<typeof requireCategoryEditor>>>,
  action: string,
  entityType: string,
  entityId: string,
  summary: string
) {
  await ctx.supabase.from("audit_logs").insert({
    workspace_id: ctx.workspace.id,
    user_id: ctx.user.id,
    action,
    entity_type: entityType,
    entity_id: entityId,
    summary,
  });
}

export async function createCategory(input: unknown): Promise<ActionResult> {
  const parsed = categorySchema.safeParse(input);
  if (!parsed.success) return { error: "Dados inválidos." };

  const ctx = await requireCategoryEditor();
  if (!ctx) return { error: NO_PERMISSION };

  const { data: last } = await ctx.supabase
    .from("categories")
    .select("sort_order")
    .eq("workspace_id", ctx.workspace.id)
    .eq("kind", parsed.data.kind)
    .order("sort_order", { ascending: false })
    .limit(1)
    .maybeSingle();

  const { data, error } = await ctx.supabase
    .from("categories")
    .insert({
      workspace_id: ctx.workspace.id,
      kind: parsed.data.kind,
      name: parsed.data.name,
      icon: parsed.data.icon ?? null,
      color: parsed.data.color ?? null,
      sort_order: (last?.sort_order ?? 0) + 1,
    })
    .select("id")
    .single();

  if (error || !data) {
    if (error?.code === "23505") {
      return { error: "Já existe uma categoria ativa com esse nome." };
    }
    return { error: GENERIC_ERROR };
  }

  await audit(
    ctx,
    "category.created",
    "category",
    data.id,
    `Categoria "${parsed.data.name}" criada`
  );
  revalidatePath("/configuracoes/categorias");
  return { success: true };
}

export async function updateCategory(input: unknown): Promise<ActionResult> {
  const parsed = categoryUpdateSchema.safeParse(input);
  if (!parsed.success) return { error: "Dados inválidos." };

  const ctx = await requireCategoryEditor();
  if (!ctx) return { error: NO_PERMISSION };

  const { data, error } = await ctx.supabase
    .from("categories")
    .update({
      name: parsed.data.name,
      icon: parsed.data.icon ?? null,
      color: parsed.data.color ?? null,
    })
    .eq("id", parsed.data.categoryId)
    .eq("workspace_id", ctx.workspace.id)
    .select("id")
    .maybeSingle();

  if (error || !data) {
    if (error?.code === "23505") {
      return { error: "Já existe uma categoria ativa com esse nome." };
    }
    return { error: GENERIC_ERROR };
  }

  await audit(
    ctx,
    "category.updated",
    "category",
    parsed.data.categoryId,
    `Categoria "${parsed.data.name}" atualizada`
  );
  revalidatePath("/configuracoes/categorias");
  return { success: true };
}

// Arquivar nunca apaga lançamentos: a categoria só sai das listas ativas.
export async function setCategoryArchived(
  input: unknown,
  archived: boolean
): Promise<ActionResult> {
  const parsed = categoryIdSchema.safeParse(input);
  if (!parsed.success) return { error: GENERIC_ERROR };

  const ctx = await requireCategoryEditor();
  if (!ctx) return { error: NO_PERMISSION };

  const { data, error } = await ctx.supabase
    .from("categories")
    .update({ archived_at: archived ? new Date().toISOString() : null })
    .eq("id", parsed.data.categoryId)
    .eq("workspace_id", ctx.workspace.id)
    .select("name")
    .maybeSingle();

  if (error || !data) return { error: GENERIC_ERROR };

  await audit(
    ctx,
    archived ? "category.archived" : "category.unarchived",
    "category",
    parsed.data.categoryId,
    `Categoria "${data.name}" ${archived ? "arquivada" : "reativada"}`
  );
  revalidatePath("/configuracoes/categorias");
  return { success: true };
}

// Exclusão definitiva da categoria (e suas subcategorias). Recusada pelo
// banco se houver lançamentos vinculados — nesse caso, arquive.
export async function deleteCategory(input: unknown): Promise<ActionResult> {
  const parsed = categoryIdSchema.safeParse(input);
  if (!parsed.success) return { error: GENERIC_ERROR };

  const ctx = await requireCategoryEditor();
  if (!ctx) return { error: NO_PERMISSION };

  const { data, error } = await ctx.supabase.rpc("delete_category", {
    p_category_id: parsed.data.categoryId,
  });

  if (error) {
    if (error.message.includes("category_in_use")) {
      return {
        error:
          "Não é possível excluir: há lançamentos usando esta categoria ou suas subcategorias. Arquive-a em vez de excluir.",
      };
    }
    if (error.message.includes("not_authorized"))
      return { error: NO_PERMISSION };
    return { error: GENERIC_ERROR };
  }
  if (!data) return { error: GENERIC_ERROR };

  revalidatePath("/configuracoes/categorias");
  return { success: true };
}

export async function reorderCategory(input: unknown): Promise<ActionResult> {
  const parsed = reorderCategorySchema.safeParse(input);
  if (!parsed.success) return { error: GENERIC_ERROR };

  const ctx = await requireCategoryEditor();
  if (!ctx) return { error: NO_PERMISSION };

  const { data: current } = await ctx.supabase
    .from("categories")
    .select("id, kind, sort_order")
    .eq("id", parsed.data.categoryId)
    .eq("workspace_id", ctx.workspace.id)
    .maybeSingle();

  if (!current) return { error: GENERIC_ERROR };

  const neighborQuery = ctx.supabase
    .from("categories")
    .select("id, sort_order")
    .eq("workspace_id", ctx.workspace.id)
    .eq("kind", current.kind)
    .is("archived_at", null)
    .limit(1);

  const { data: neighbor } =
    parsed.data.direction === "up"
      ? await neighborQuery
          .lt("sort_order", current.sort_order)
          .order("sort_order", { ascending: false })
          .maybeSingle()
      : await neighborQuery
          .gt("sort_order", current.sort_order)
          .order("sort_order", { ascending: true })
          .maybeSingle();

  if (!neighbor) return { success: true, atEdge: true }; // já está na ponta

  // Troca as posições (duas linhas; sem exigir transação).
  const first = await ctx.supabase
    .from("categories")
    .update({ sort_order: neighbor.sort_order })
    .eq("id", current.id);
  const second = await ctx.supabase
    .from("categories")
    .update({ sort_order: current.sort_order })
    .eq("id", neighbor.id);
  if (first.error || second.error) return { error: GENERIC_ERROR };

  revalidatePath("/configuracoes/categorias");
  return { success: true };
}

// Limite mensal de gasto da categoria; vazio remove. Alimenta os alertas.
export async function setCategoryLimit(input: unknown): Promise<ActionResult> {
  const parsed = limitSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const { active } = await getActiveWorkspace();
  if (!user || !active || active.role !== "owner") {
    return { error: "Apenas o proprietário define limites de categoria." };
  }

  const { categoryId, monthlyLimit } = parsed.data;
  if (monthlyLimit && Number(monthlyLimit) <= 0) {
    return { error: "O limite precisa ser maior que zero." };
  }
  const { data: category } = await supabase
    .from("categories")
    .select("name")
    .eq("id", categoryId)
    .eq("workspace_id", active.id)
    .eq("kind", "expense")
    .maybeSingle();
  if (!category) return { error: "Limite só vale para categoria de despesa." };

  const { data: current, error: readError } = await supabase
    .from("category_limits")
    .select("id")
    .eq("workspace_id", active.id)
    .eq("category_id", categoryId)
    .is("subcategory_id", null)
    .order("valid_from", { ascending: false });
  if (readError) return { error: GENERIC_ERROR };

  // Edita o registro que já existe (assim o desfazer o restaura) e apaga os
  // demais; sem valor, apaga todos.
  const [keep, ...others] = monthlyLimit ? (current ?? []) : [];
  const remove = monthlyLimit ? others : (current ?? []);
  if (remove.length > 0) {
    const { error } = await supabase
      .from("category_limits")
      .delete()
      .in(
        "id",
        remove.map((row) => row.id)
      );
    if (error) return { error: GENERIC_ERROR };
  }
  if (monthlyLimit) {
    const values = { monthly_limit: monthlyLimit, active: true };
    const { error } = keep
      ? await supabase
          .from("category_limits")
          .update({ ...values, valid_until: null })
          .eq("id", keep.id)
      : await supabase.from("category_limits").insert({
          ...values,
          workspace_id: active.id,
          category_id: categoryId,
          // Vale a partir do início do mês corrente.
          valid_from: `${todayISO().slice(0, 7)}-01`,
          created_by: user.id,
        });
    if (error) return { error: GENERIC_ERROR };
  }

  await supabase.from("audit_logs").insert({
    workspace_id: active.id,
    user_id: user.id,
    action: "category.limit_changed",
    entity_type: "category",
    entity_id: categoryId,
    summary: monthlyLimit
      ? `Limite mensal de "${category.name}": ${monthlyLimit}`
      : `Limite de "${category.name}" removido`,
  });

  revalidatePath("/configuracoes/categorias");
  revalidatePath("/");
  return { success: true };
}

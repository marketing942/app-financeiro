import { createClient } from "@/lib/supabase/server";

export type CreditCard = {
  id: string;
  label: string;
  institution: string | null;
  color: string | null;
  closingDay: number;
  dueDay: number;
  accountId: string | null;
  archivedAt: string | null;
};

export async function getCards(workspaceId: string): Promise<CreditCard[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("payment_methods")
    .select("id, label, institution, color, closing_day, due_day, account_id, archived_at")
    .eq("workspace_id", workspaceId)
    .eq("kind", "credit")
    .not("due_day", "is", null)
    .order("label", { ascending: true });

  if (error || !data) return [];

  return data.map((row) => ({
    id: row.id,
    label: row.label,
    institution: row.institution,
    color: row.color,
    closingDay: row.closing_day,
    dueDay: row.due_day,
    accountId: row.account_id,
    archivedAt: row.archived_at,
  }));
}

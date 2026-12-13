import { describeRow, type TransactionRecord } from "@/server/ai/context";

export type ChangedRow = ReturnType<typeof describeRow> & {
  alteracao: "criado" | "alterado" | "excluído";
};

export type JournalRow = {
  row_id: string;
  op: string;
  before: unknown;
  after: unknown;
};

// O que uma ação realmente mudou nos lançamentos, lido do histórico gravado
// pelo banco (nunca do texto que a IA informou). Recebe na ordem de gravação.
export function changedRows(journal: JournalRow[]): ChangedRow[] {
  const rows = new Map<
    string,
    { created: boolean; state: Record<string, unknown> | null }
  >();
  for (const change of journal) {
    const known = rows.get(change.row_id);
    rows.set(change.row_id, {
      created: known?.created ?? change.op === "insert",
      state: (change.after ??
        known?.state ??
        change.before) as TransactionRecord | null,
    });
  }

  const changes: ChangedRow[] = [];
  for (const { created, state } of rows.values()) {
    if (!state) continue;
    changes.push({
      ...describeRow(state as TransactionRecord),
      alteracao: state.deleted_at
        ? "excluído"
        : created
          ? "criado"
          : "alterado",
    });
  }
  return changes.sort((a, b) =>
    String(a.vencimento).localeCompare(String(b.vencimento))
  );
}

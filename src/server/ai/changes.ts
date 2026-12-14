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

export type ChangedRecord = {
  tipo: string;
  nome: string;
  alteracao: "criado" | "alterado" | "arquivado" | "excluído" | "cancelado";
};

// Cadastros que aparecem no histórico, e o campo que dá nome a cada um. Dos
// dados de pagamento aparece só o favorecido, nunca chaves ou contas.
const RECORDS: Record<string, [string, string]> = {
  financial_accounts: ["conta", "name"],
  payment_methods: ["cartão", "label"],
  categories: ["categoria", "name"],
  subcategories: ["subcategoria", "name"],
  investments: ["investimento", "name"],
  investment_yields: ["rendimento", "competence_month"],
  liabilities: ["dívida", "name"],
  assets: ["bem", "name"],
  asset_valuations: ["avaliação de bem", "event_date"],
  net_worth_snapshots: ["foto do patrimônio", "snapshot_date"],
  goals: ["meta", "name"],
  business_projects: ["projeto", "name"],
  project_stages: ["etapa de projeto", "name"],
  payment_instructions: ["dados de pagamento", "payee"],
  profiles: ["perfil", "full_name"],
  workspaces: ["espaço", "name"],
  workspace_settings: ["configurações da reserva", ""],
  workspace_members: ["acesso de membro", ""],
  workspace_invitations: ["convite", "email"],
};

type State = Record<string, unknown>;

export function changedRecords(
  journal: (JournalRow & { table_name: string })[]
): ChangedRecord[] {
  const rows = new Map<
    string,
    { table: string; op: string; first: State | null; last: State | null }
  >();
  for (const change of journal) {
    if (!RECORDS[change.table_name]) continue;
    const id = `${change.table_name}:${change.row_id}`;
    const known = rows.get(id);
    rows.set(id, {
      table: change.table_name,
      op: known?.op === "insert" ? "insert" : change.op,
      first: known ? known.first : (change.before as State | null),
      last: (change.after ?? known?.last ?? change.before) as State | null,
    });
  }

  return [...rows.values()].map(({ table, op, first, last }) => {
    const [tipo, field] = RECORDS[table]!;
    return {
      tipo,
      nome: String(last?.[field] ?? ""),
      alteracao:
        op === "delete" || (last?.deleted_at && !first?.deleted_at)
          ? "excluído"
          : op === "insert"
            ? "criado"
            : last?.archived_at && !first?.archived_at
              ? "arquivado"
              : table === "workspace_invitations" && last?.status === "revoked"
                ? "cancelado"
                : "alterado",
    };
  });
}

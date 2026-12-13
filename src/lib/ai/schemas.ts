import { z } from "zod";

// Schemas compartilhados entre as ferramentas da Nylo, o endpoint e a UI.
// Rascunhos são de conversas antigas, de antes de a Nylo gravar direto: ainda
// podem ser confirmados pela pessoa.

export const DRAFT_NATURES = [
  "income",
  "consumer_expense",
  "consumer_financing",
  "investment_contribution",
  "debt_payment",
] as const;

export const draftTransactionSchema = z.object({
  nature: z.enum(DRAFT_NATURES),
  description: z.string().trim().min(1).max(200),
  amount: z.string().regex(/^\d+(\.\d{1,2})?$/, "Valor canônico ex.: 250.00"),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  categoryName: z.string().trim().max(60).optional(),
  isPlanned: z.boolean().default(false),
  note: z.string().trim().max(500).optional(),
});

export type DraftTransaction = z.infer<typeof draftTransactionSchema>;

// Campos que o SERVIDOR acrescenta ao rascunho (o modelo não os escolhe).
// `draftId` vira o id do lançamento, então confirmar duas vezes não duplica.
export const storedDraftSchema = draftTransactionSchema.extend({
  draftId: z.string().uuid().optional(),
  workspaceId: z.string().uuid().optional(),
  categoryId: z.string().uuid().optional().or(z.literal("")),
  incomeClass: z
    .enum([
      "active_fixed",
      "active_variable",
      "passive_fixed",
      "passive_variable",
    ])
    .optional(),
});

export type StoredDraft = z.infer<typeof storedDraftSchema>;

export const CHART_KINDS = [
  "entradas_saidas_mensal",
  "distribuicao_despesas",
  "rosca_50_20_30",
  "evolucao_patrimonio",
] as const;

export type ChartKind = (typeof CHART_KINDS)[number];

export type ChartPayload = {
  kind: ChartKind;
  title: string;
  // Pontos com valores em string decimal — a UI converte para número
  // apenas na hora de desenhar (sem cálculo financeiro no cliente).
  points: { label: string; values: Record<string, string> }[];
};

export type ReportPayload = {
  title: string;
  periodFrom: string;
  periodTo: string;
  columns: string[];
  rows: string[][];
};

// Blocos estruturados que uma mensagem da Nylo pode carregar
// (persistidos em ai_messages.content_json e renderizados pela UI).
export type NyloStructuredContent = {
  chart?: ChartPayload;
  report?: ReportPayload;
  // `draft` é o formato antigo (um só); respostas novas usam `drafts`.
  draft?: StoredDraft;
  drafts?: StoredDraft[];
  // O que a Nylo gravou nesta resposta; cada uma pode ser desfeita.
  actions?: { id: string; summary: string }[];
  marketDisclaimer?: boolean;
};

// Junta os blocos de várias ferramentas sem perder os anteriores.
export function mergeStructured(
  current: NyloStructuredContent | null,
  next: NyloStructuredContent
): NyloStructuredContent {
  const { draft, drafts, actions, ...others } = next;
  const added = [...(draft ? [draft] : []), ...(drafts ?? [])];
  const merged: NyloStructuredContent = { ...current, ...others };
  if (added.length) merged.drafts = [...(merged.drafts ?? []), ...added];
  if (actions) merged.actions = [...(merged.actions ?? []), ...actions];
  return merged;
}

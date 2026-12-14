import { z } from "zod";

import {
  CommandError,
  findByName,
  listAccounts,
  parseAmount,
  type AiContext,
} from "@/server/ai/context";

// O que todo comando de IA tem em comum.

export type AiCommand = {
  name: string;
  title: string;
  description: string;
  schema: z.ZodObject;
  write: boolean;
  destructive?: boolean;
  // Em escritas, devolve também a frase que vai para o histórico.
  run: (
    ctx: AiContext,
    args: unknown
  ) => Promise<{ data: unknown; summary: string }>;
};

export function command<S extends z.ZodObject>(definition: {
  name: string;
  title: string;
  description: string;
  schema: S;
  write: boolean;
  destructive?: boolean;
  run: (
    ctx: AiContext,
    args: z.output<S>
  ) => Promise<{ data: unknown; summary: string }>;
}): AiCommand {
  return {
    ...definition,
    run: (ctx, args) => definition.run(ctx, definition.schema.parse(args)),
  };
}

export const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a data no formato yyyy-MM-dd.");
export const amount = z
  .union([z.number(), z.string()])
  .describe('Valor em reais, ex.: "180.00"');

// As actions devolvem { error } em português; vira erro para a IA.
export function check<T extends object>(result: T): T {
  if ("error" in result) throw new CommandError(String(result.error));
  return result;
}

export function brl(value: string): string {
  return `R$ ${value.replace(".", ",")}`;
}

// Valor que pode ser negativo (saldo inicial, prejuízo do mês).
export function parseSignedAmount(value: string | number): string {
  const text = String(value).trim();
  const negative = text.startsWith("-");
  const parsed = parseAmount(
    typeof value === "number" ? Math.abs(value) : text.replace(/^-\s*/, "")
  );
  return negative ? `-${parsed}` : parsed;
}

export async function findAccountId(ctx: AiContext, name?: string) {
  if (!name) return "";
  return findByName(await listAccounts(ctx), name, "conta").id;
}

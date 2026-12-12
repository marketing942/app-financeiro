// Geração de CSV — separador ';' (padrão do Excel pt-BR) e BOM UTF-8.
// Função pura: os números chegam prontos das agregações do banco.

const SEPARATOR = ";";

// O Excel executa células que começam com = + - @ (injeção de fórmula por
// um nome de categoria, por exemplo). Números puros continuam numéricos.
function neutralizeFormula(value: string): string {
  if (/^-?\d+([.,]\d+)?$/.test(value)) return value;
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

function escapeCell(raw: string): string {
  const value = neutralizeFormula(raw);
  if (
    value.includes(SEPARATOR) ||
    value.includes('"') ||
    value.includes("\n") ||
    value.includes("\r")
  ) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function buildCsv(columns: string[], rows: string[][]): string {
  const lines = [
    columns.map(escapeCell).join(SEPARATOR),
    ...rows.map((row) => row.map(escapeCell).join(SEPARATOR)),
  ];
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

// Datas de fatura de cartão de crédito. Usado pelo formulário (prévia) e pelo
// servidor (valor que vale). Datas em "yyyy-MM-dd".

// Dia `day` do mês, limitado ao último dia (31 em fevereiro vira 28/29).
function dayInMonth(year: number, monthIndex: number, day: number): Date {
  const last = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, monthIndex, Math.min(day, last)));
}

// Vencimento da fatura em que a compra cai. Compra a partir do dia de
// fechamento entra na fatura seguinte.
export function cardDueDate(
  purchaseDate: string,
  closingDay: number,
  dueDay: number
): string {
  const [year, month, day] = purchaseDate.split("-").map(Number);
  const closesThisMonth =
    day < dayInMonth(year, month - 1, closingDay).getUTCDate();
  const closingMonth = month - 1 + (closesThisMonth ? 0 : 1);
  // Vencimento depois do fechamento: mesmo mês; senão, no mês seguinte.
  const dueMonth = closingMonth + (dueDay > closingDay ? 0 : 1);
  return dayInMonth(year, dueMonth, dueDay).toISOString().slice(0, 10);
}

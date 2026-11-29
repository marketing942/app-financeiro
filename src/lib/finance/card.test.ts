import { describe, expect, it } from "vitest";

import { cardDueDate } from "./card";

describe("vencimento pela fatura do cartão", () => {
  it("antes do fechamento paga no mesmo mês", () => {
    expect(cardDueDate("2026-11-02", 3, 10)).toBe("2026-11-10");
  });

  it("no dia do fechamento ou depois vai para a fatura seguinte", () => {
    expect(cardDueDate("2026-11-03", 3, 10)).toBe("2026-12-10");
    expect(cardDueDate("2026-11-05", 3, 10)).toBe("2026-12-10");
  });

  it("vencimento antes do dia de fechamento cai no mês seguinte", () => {
    expect(cardDueDate("2026-11-10", 25, 5)).toBe("2026-12-05");
    expect(cardDueDate("2026-11-26", 25, 5)).toBe("2027-01-05");
  });

  it("atravessa o ano e respeita meses curtos", () => {
    expect(cardDueDate("2026-12-20", 15, 22)).toBe("2027-01-22");
    expect(cardDueDate("2027-02-10", 20, 31)).toBe("2027-02-28");
    expect(cardDueDate("2027-02-28", 31, 10)).toBe("2027-04-10");
  });
});

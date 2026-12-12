import { describe, expect, it } from "vitest";
import { currentMonthISO, todayISO } from "./today";

describe("hoje no fuso do Recife", () => {
  it("não vira o dia às 21h (meia-noite UTC)", () => {
    const night = new Date("2026-12-01T01:30:00Z"); // 30/11 22h30 no Recife
    expect(todayISO(night)).toBe("2026-11-30");
    expect(currentMonthISO(night)).toBe("2026-11");
  });
});

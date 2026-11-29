import { describe, expect, it } from "vitest";

import { periodPresets, resolvePeriod, shiftMonth, stepPeriod } from "./period";

describe("período do Dashboard", () => {
  it("atravessa a virada do ano", () => {
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
  });

  it("usa o mês atual quando a URL é inválida", () => {
    expect(resolvePeriod({ de: "2026-13" }, "2026-11")).toEqual({
      de: "2026-11",
      ate: "2026-11",
    });
  });

  it("aceita o antigo ?mes e reordena faixa invertida", () => {
    expect(resolvePeriod({ mes: "2026-03" }, "2026-11").de).toBe("2026-03");
    expect(resolvePeriod({ de: "2026-05", ate: "2026-02" }, "2026-11")).toEqual(
      { de: "2026-02", ate: "2026-05" }
    );
  });

  it("anda pelo tamanho do período", () => {
    expect(stepPeriod({ de: "2026-01", ate: "2026-12" }, -1)).toEqual({
      de: "2025-01",
      ate: "2025-12",
    });
  });

  it("monta os atalhos a partir do mês atual", () => {
    expect(periodPresets("2026-01")[1]).toMatchObject({ de: "2025-12" });
    expect(periodPresets("2026-11")[3]).toMatchObject({ de: "2025-12" });
  });
});

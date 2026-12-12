import { describe, expect, it } from "vitest";

import { safeInternalPath } from "./safe-path";

describe("safeInternalPath", () => {
  it("mantém caminhos internos", () => {
    expect(safeInternalPath("/convite/abc?x=1")).toBe("/convite/abc?x=1");
  });

  it("recusa endereços externos e disfarçados", () => {
    for (const path of [
      "https://exemplo.com",
      "//exemplo.com",
      "/\\exemplo.com",
      "/\t/exemplo.com",
      "",
      undefined,
      null,
    ]) {
      expect(safeInternalPath(path)).toBe("/");
    }
  });
});

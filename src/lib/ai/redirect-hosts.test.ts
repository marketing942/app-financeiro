import { describe, expect, it } from "vitest";

import { checkRedirect } from "./redirect-hosts";

describe("checkRedirect", () => {
  it("aceita as IAs conhecidas e programas no próprio computador", () => {
    for (const uri of [
      "https://claude.ai/api/mcp/auth_callback",
      "https://claude.com/api/mcp/auth_callback",
      "https://chatgpt.com/connector_platform_oauth_redirect",
      "https://agent.meta.ai/callback",
      "http://localhost:53124/callback",
      "http://127.0.0.1:8080/callback",
    ]) {
      expect(checkRedirect(uri, "").allowed, uri).toBe(true);
    }
  });

  it("recusa sites desconhecidos, parecidos e sem HTTPS", () => {
    for (const uri of [
      "https://evil.example/callback",
      "https://claude.ai.evil.example/callback",
      "https://claude.ai@evil.example/callback",
      "https://agent.meta.ai.evil.example/callback",
      "https://meta.ai.evil.example/callback",
      "http://claude.ai/api/mcp/auth_callback",
      "javascript:alert(1)",
      "cursor://callback",
      "",
    ]) {
      expect(checkRedirect(uri, "").allowed, uri).toBe(false);
    }
  });

  it("aceita domínios extras configurados", () => {
    expect(
      checkRedirect("https://ia.exemplo.com/cb", "ia.exemplo.com").allowed
    ).toBe(true);
  });
});

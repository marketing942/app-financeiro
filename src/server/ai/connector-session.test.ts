import { AuthSessionMissingError } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { openConnectorSession } from "@/server/ai/connector";

const client = vi.hoisted(() => ({ current: {} as unknown }));
vi.mock("@/server/ai/token-client", () => ({
  tokenClient: () => client.current,
}));

// Token com assinatura válida; o que muda é se a sessão ainda existe.
function fake(sessionError: unknown) {
  const connection = {
    workspace_id: "w",
    client_name: "Muse",
    can_write: true,
    revoked_at: null,
  };
  const member = {
    role: "owner",
    permissions: {},
    workspace: { id: "w", name: "Casa" },
  };
  const query = (data: unknown) => {
    const builder = {
      select: () => builder,
      eq: () => builder,
      maybeSingle: async () => ({ data }),
    };
    return builder;
  };
  return {
    auth: {
      getClaims: async () => ({
        data: { claims: { sub: "u", client_id: "c" } },
        error: null,
      }),
      getUser: async () => ({ data: { user: null }, error: sessionError }),
    },
    from: (table: string) =>
      query(table === "ai_connections" ? connection : member),
    rpc: async () => ({ error: null }),
  };
}

describe("sessão do conector", () => {
  it("recusa o token de uma sessão encerrada", async () => {
    client.current = fake(new AuthSessionMissingError());
    expect(await openConnectorSession("t")).toEqual({
      error: "A sessão desta conexão foi encerrada. Conecte novamente.",
    });
  });

  it("aceita a sessão ativa e não derruba por falha de rede", async () => {
    for (const error of [null, { status: 503 }]) {
      client.current = fake(error);
      expect(await openConnectorSession("t")).toHaveProperty("session");
    }
  });
});

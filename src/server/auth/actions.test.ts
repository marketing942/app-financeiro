import { describe, expect, it, vi } from "vitest";

import { signOut } from "@/server/auth/actions";

const auth = vi.hoisted(() => ({ signOut: vi.fn(async () => ({})) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({ redirect: () => {} }));

describe("sair", () => {
  // O padrão do Supabase (global) encerraria também o login das IAs.
  it("encerra só a sessão deste aparelho", async () => {
    await signOut();
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
  });
});

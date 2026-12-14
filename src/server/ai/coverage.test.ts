import { readdirSync, readFileSync, existsSync } from "node:fs";
import { describe, expect, it } from "vitest";

// As pessoas operam o sistema pedindo à IA. Tudo o que o site faz precisa ter
// um comando: este teste falha quando nasce uma função sem ele.

// Ficam de fora de propósito (e por quê).
const ONLY_ON_SITE: Record<string, string> = {
  decideAuthorization: "autorizar uma IA é da pessoa",
  disconnectAiConnection: "a IA não mexe no próprio acesso",
  undoAiAction: "a IA desfaz pelo comando desfazer (mesma função no banco)",
  signIn: "senha e login são da pessoa",
  signUp: "criação de conta",
  signOut: "sessão do site",
  requestPasswordReset: "senha",
  updatePassword: "senha",
  simulatePayoff: "a IA usa a ferramenta simular_quitacao",
  confirmNyloDraft: "rascunhos de conversas antigas, na tela",
  archiveConversation: "conversas da própria Nylo",
  setActiveWorkspace: "cada conexão de IA é presa a um espaço",
  acceptInvitation: "quem foi convidado ainda não tem conexão",
};

const actions = readdirSync("src/server", { withFileTypes: true })
  .map((dir) => `src/server/${dir.name}/actions.ts`)
  .filter((file) => existsSync(file))
  .flatMap((file) =>
    [
      ...readFileSync(file, "utf8").matchAll(/^export async function (\w+)/gm),
    ].map((match) => match[1]!)
  );

const commands = ["commands.ts", "commands-cadastros.ts"]
  .map((file) => readFileSync(`src/server/ai/${file}`, "utf8"))
  .join("\n");

const usedByAi = (name: string) =>
  [...commands.matchAll(/import \{([^}]*)\} from "@\/server\/\w+\/actions";/g)]
    .flatMap((match) => match[1]!.split(",").map((item) => item.trim()))
    .includes(name);

describe("o que o site faz, a IA também faz", () => {
  it("toda função do site tem comando ou um motivo para não ter", () => {
    expect(actions.length).toBeGreaterThan(60);
    const missing = actions.filter(
      (name) => !usedByAi(name) && !(name in ONLY_ON_SITE)
    );
    expect(missing).toEqual([]);
  });

  it("a lista de exceções não guarda função que já não existe", () => {
    expect(
      Object.keys(ONLY_ON_SITE).filter((name) => !actions.includes(name))
    ).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import { createMcpHandler } from "@modelcontextprotocol/server";

import { MANUAL_TOPICS, manualSection } from "@/lib/ai/manual";
import { NYLO_TOOLS } from "@/lib/ai/tools";
import { AI_COMMANDS } from "@/server/ai/commands";
import { buildMcpServer, type ConnectorSession } from "@/server/ai/connector";
import { findByName, parseAmount } from "@/server/ai/context";

function session(overrides: Partial<ConnectorSession> = {}): ConnectorSession {
  return {
    userId: "00000000-0000-0000-0000-000000000001",
    clientName: "Claude",
    canWrite: true,
    workspace: {
      id: "00000000-0000-0000-0000-000000000002",
      name: "Casa",
      role: "owner",
      permissions: {},
    },
    createClient: async () => {
      throw new Error("sem banco neste teste");
    },
    ...overrides,
  };
}

// Fala o protocolo MCP com o servidor, como a IA faz.
async function rpc(
  current: ConnectorSession,
  method: string,
  params: Record<string, unknown> = {}
) {
  const handler = createMcpHandler(() => buildMcpServer(current));
  const response = await handler.fetch(
    new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-11-25",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    })
  );
  const text = await response.text();
  const data = text.match(/^data: (.*)$/m)?.[1] ?? text;
  return JSON.parse(data) as { result: Record<string, unknown> };
}

type ListedTool = {
  name: string;
  inputSchema: { type: string; required?: string[] };
  annotations?: { readOnlyHint?: boolean };
};

async function listTools(current: ConnectorSession) {
  return (await rpc(current, "tools/list")).result.tools as ListedTool[];
}

describe("conector MCP", () => {
  it("apresenta o espaço e o jeito de trabalhar", async () => {
    const { result } = await rpc(session(), "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "teste", version: "1" },
    });
    expect(result.instructions).toMatch(/Casa/);
    expect(result.instructions).toMatch(/obter_contexto/);
  });

  it("oferece os comandos de escrita a quem pode escrever", async () => {
    const tools = await listTools(session());
    const names = tools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const command of AI_COMMANDS) expect(names).toContain(command.name);
    for (const tool of tools) expect(tool.inputSchema.type).toBe("object");
    // Campos com padrão não podem ser exigidos da IA.
    const listing = tools.find((t) => t.name === "listar_lancamentos")!;
    expect(listing.inputSchema.required ?? []).toEqual([]);
  });

  it("conexão somente leitura só recebe consultas", async () => {
    const tools = await listTools(session({ canWrite: false }));
    expect(tools.length).toBeGreaterThan(5);
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
    }
    expect(tools.map((t) => t.name)).not.toContain("lancar_despesa");
  });

  it("assistente sem permissão não vê as ferramentas restritas", async () => {
    const tools = await listTools(
      session({
        workspace: {
          id: "00000000-0000-0000-0000-000000000002",
          name: "Casa",
          role: "assistant",
          permissions: {},
        },
      })
    );
    expect(tools.map((t) => t.name)).not.toContain("simular_meta");
  });

  it("responde o manual sem tocar no banco", async () => {
    const current = session({
      createClient: async () => ({}) as never,
    });
    const { result } = await rpc(current, "tools/call", {
      name: "consultar_manual",
      arguments: { topico: "cartoes_e_faturas" },
    });
    expect(JSON.stringify(result.content)).toMatch(/fechamento/);
  });
});

describe("apoio aos comandos", () => {
  it("entende valores como as pessoas escrevem", () => {
    expect(parseAmount(180)).toBe("180.00");
    expect(parseAmount("R$ 1.234,56")).toBe("1234.56");
    expect(() => parseAmount("-5")).toThrow(/Valor inválido/);
    expect(() => parseAmount("muito")).toThrow(/Valor inválido/);
  });

  it("acha cadastros pelo nome sem adivinhar quando há dúvida", () => {
    const cards = [
      { id: "1", nome: "Nubank" },
      { id: "2", nome: "Itaú Black" },
      { id: "3", nome: "Itaú Gold" },
    ];
    expect(findByName(cards, "nubank", "cartão").id).toBe("1");
    expect(findByName(cards, "itau black", "cartão").id).toBe("2");
    expect(() => findByName(cards, "itau", "cartão")).toThrow(/mais de um/);
    expect(() => findByName(cards, "Inter", "cartão")).toThrow(/Não existe/);
    expect(findByName(cards, "black", "cartão").id).toBe("2");
  });

  it("não acerta outro cadastro por um pedaço de palavra", () => {
    const people = [
      { id: "1", nome: "Mariana" },
      { id: "2", nome: "Ana" },
    ];
    expect(() => findByName([people[0]!], "Ana", "membro")).toThrow(
      /Não existe/
    );
    expect(() => findByName([people[1]!], "Mariana", "membro")).toThrow(
      /Não existe/
    );
    expect(() =>
      findByName([{ id: "1", nome: "Nubank" }], "Nubank PJ", "conta")
    ).toThrow(/Não existe/);
    // Para excluir ou mexer em acesso, só o nome inteiro.
    expect(() =>
      findByName([{ id: "1", nome: "Ana Lima" }], "Ana", "membro", {
        exact: true,
      })
    ).toThrow(/nome exato/);
    // Dois com o mesmo nome: pergunta qual, pelo id.
    const twice = [
      { id: "1", nome: "Outros", detalhe: "despesa" },
      { id: "2", nome: "Outros", detalhe: "receita" },
    ];
    expect(() => findByName(twice, "outros", "categoria")).toThrow(
      /1 \(despesa\), 2 \(receita\)/
    );
    expect(findByName(twice, "2", "categoria").id).toBe("2");
  });

  it("os nomes das ferramentas não colidem e o manual cobre os tópicos", () => {
    const names = [...AI_COMMANDS, ...NYLO_TOOLS].map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const topic of MANUAL_TOPICS) {
      expect(manualSection(topic).length).toBeGreaterThan(50);
    }
  });
});

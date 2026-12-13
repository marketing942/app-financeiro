import {
  bearerAuthChallengeResponse,
  createMcpHandler,
  OAuthError,
  OAuthErrorCode,
} from "@modelcontextprotocol/server";

import {
  protectedResourceMetadataUrl,
  siteOrigin,
} from "@/lib/ai/connector-url";
import { buildMcpServer, openConnectorSession } from "@/server/ai/connector";

export const runtime = "nodejs";
export const maxDuration = 60;

// Conector MCP: é por aqui que o Claude, o ChatGPT e outras IAs usam o
// sistema, sempre com o login de uma pessoa.
async function handle(request: Request) {
  const resourceMetadataUrl = protectedResourceMetadataUrl(
    siteOrigin(request.headers, request.url)
  );
  const reject = (message: string) =>
    bearerAuthChallengeResponse(
      new OAuthError(OAuthErrorCode.InvalidToken, message),
      { resourceMetadataUrl }
    );

  const token = request.headers
    .get("authorization")
    ?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return reject("Faça login para usar o conector.");

  const opened = await openConnectorSession(token);
  if ("error" in opened) return reject(opened.error);

  const handler = createMcpHandler(() => buildMcpServer(opened.session), {
    onerror: (error) => console.error("[mcp]", error),
  });
  return handler.fetch(request);
}

export { handle as GET, handle as POST, handle as DELETE };

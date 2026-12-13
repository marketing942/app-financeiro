// Endereço público do site, do ponto de vista de quem fez a requisição: a IA
// pode se conectar por qualquer domínio do projeto.
export function siteOrigin(headers: Headers, fallbackUrl?: string): string {
  const host = headers.get("x-forwarded-host") ?? headers.get("host");
  const fallback = fallbackUrl
    ? new URL(fallbackUrl)
    : new URL(process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000");
  const proto =
    headers.get("x-forwarded-proto")?.split(",")[0] ??
    fallback.protocol.replace(":", "");
  return host ? `${proto}://${host}` : fallback.origin;
}

export const CONNECTOR_PATH = "/api/mcp";

export function protectedResourceMetadataUrl(origin: string): string {
  return `${origin}/.well-known/oauth-protected-resource${CONNECTOR_PATH}`;
}

import { CONNECTOR_PATH, siteOrigin } from "@/lib/ai/connector-url";

// RFC 9728: diz à IA onde fazer login para usar o conector. É público.
export function GET(request: Request) {
  const origin = siteOrigin(request.headers, request.url);
  return Response.json(
    {
      resource: `${origin}${CONNECTOR_PATH}`,
      authorization_servers: [
        `${process.env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1`,
      ],
      // "openid" exigiria chaves assimétricas no projeto; "email" basta.
      scopes_supported: ["email"],
      bearer_methods_supported: ["header"],
      resource_name: "Domínio Financeiro",
    },
    { headers: { "Access-Control-Allow-Origin": "*" } }
  );
}

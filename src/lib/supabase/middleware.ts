import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

const PUBLIC_PATHS = [
  "/login",
  "/cadastro",
  "/recuperar-senha",
  "/redefinir-senha",
  "/verificar-email",
  "/convite",
  "/auth",
  // Descoberta do conector de IA (lida sem login).
  "/.well-known",
];

function isPublicPath(pathname: string) {
  return PUBLIC_PATHS.some(
    (path) => pathname === path || pathname.startsWith(`${path}/`)
  );
}

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // Obrigatório: getClaims() renova a sessão expirada e verifica a assinatura
  // do JWT — localmente (sem ida ao servidor) quando o projeto usa chaves
  // assimétricas, ou no Auth server caso contrário. Não usar getSession().
  const { data } = await supabase.auth.getClaims();
  const user = data?.claims?.sub ? data.claims : null;

  const { pathname } = request.nextUrl;

  // Rotas de API respondem 401 JSON nos próprios handlers (e o cron da
  // Vercel autentica por CRON_SECRET) — redirecionar para /login aqui
  // devolveria HTML e quebraria os jobs agendados.
  if (pathname.startsWith("/api")) {
    return supabaseResponse;
  }

  if (!user && !isPublicPath(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    if (pathname !== "/") {
      // A tela de autorização de IA precisa voltar com o pedido na URL.
      url.searchParams.set(
        "next",
        pathname.startsWith("/oauth/")
          ? pathname + request.nextUrl.search
          : pathname
      );
    }
    return NextResponse.redirect(url);
  }

  if (user && (pathname === "/login" || pathname === "/cadastro")) {
    const url = request.nextUrl.clone();
    url.pathname = "/";
    url.search = "";
    return NextResponse.redirect(url);
  }

  return supabaseResponse;
}

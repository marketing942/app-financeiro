"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { safeInternalPath } from "@/lib/safe-path";
import {
  loginSchema,
  recoverPasswordSchema,
  resetPasswordSchema,
  signUpSchema,
  type LoginInput,
  type RecoverPasswordInput,
  type ResetPasswordInput,
  type SignUpInput,
} from "@/lib/validation/auth";

export type AuthActionResult = { error: string } | { success: true };

function appUrl() {
  return process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
}

// Mensagens genéricas: nunca expor detalhes internos do provedor.
function friendlyAuthError(message: string): string {
  const normalized = message.toLowerCase();
  if (normalized.includes("invalid login credentials")) {
    return "E-mail ou senha incorretos.";
  }
  if (normalized.includes("email not confirmed")) {
    return "Confirme seu e-mail antes de entrar. Verifique sua caixa de entrada.";
  }
  if (normalized.includes("already registered")) {
    return "Este e-mail já possui uma conta. Tente entrar ou recuperar a senha.";
  }
  if (normalized.includes("rate limit") || normalized.includes("too many")) {
    return "Muitas tentativas. Aguarde alguns minutos e tente novamente.";
  }
  if (
    normalized.includes("password") &&
    (normalized.includes("weak") || normalized.includes("at least"))
  ) {
    return "A senha não atende aos requisitos mínimos de segurança.";
  }
  // Falhas de conectividade com o Supabase (projeto pausado, URL/chave erradas,
  // rede). "Carrega e volta erro" costuma cair aqui.
  if (
    normalized.includes("fetch failed") ||
    normalized.includes("failed to fetch") ||
    normalized.includes("network") ||
    normalized.includes("enotfound") ||
    normalized.includes("econnrefused") ||
    normalized.includes("timeout") ||
    normalized.includes("timed out") ||
    normalized.includes("und_err") ||
    normalized.includes("socket")
  ) {
    return "Não foi possível falar com o servidor de autenticação. Verifique sua conexão e se o projeto Supabase está ativo (projetos gratuitos pausam por inatividade).";
  }
  if (
    normalized.includes("database error") ||
    normalized.includes("unexpected_failure")
  ) {
    return "Erro interno do servidor de autenticação (Supabase). Tente novamente; se persistir, veja os logs.";
  }
  return "Não foi possível concluir a operação. Tente novamente.";
}

export async function signIn(
  input: LoginInput,
  nextPath?: string
): Promise<AuthActionResult> {
  const parsed = loginSchema.safeParse(input);
  if (!parsed.success) {
    return { error: "Dados inválidos. Revise os campos e tente novamente." };
  }

  const supabase = await createClient();
  let authError: { message: string } | null = null;
  try {
    const { error } = await supabase.auth.signInWithPassword({
      email: parsed.data.email,
      password: parsed.data.password,
    });
    authError = error;
  } catch (thrown) {
    // Falha de rede/infra costuma ser lançada (não retornada).
    authError = {
      message: thrown instanceof Error ? thrown.message : String(thrown),
    };
  }

  if (authError) {
    // Loga a causa real (aparece nos logs da Vercel); o usuário vê só a
    // mensagem amigável.
    console.error("[auth] signIn falhou:", authError.message);
    return { error: friendlyAuthError(authError.message) };
  }

  revalidatePath("/", "layout");
  redirect(safeInternalPath(nextPath));
}

export async function signUp(
  input: SignUpInput,
  nextPath?: string
): Promise<AuthActionResult> {
  const parsed = signUpSchema.safeParse(input);
  if (!parsed.success) {
    return { error: "Dados inválidos. Revise os campos e tente novamente." };
  }

  const next = safeInternalPath(nextPath);
  const callback =
    next === "/"
      ? `${appUrl()}/auth/callback`
      : `${appUrl()}/auth/callback?next=${encodeURIComponent(next)}`;

  const supabase = await createClient();
  const { error } = await supabase.auth.signUp({
    email: parsed.data.email,
    password: parsed.data.password,
    options: {
      data: { full_name: parsed.data.fullName },
      emailRedirectTo: callback,
    },
  });

  if (error) {
    return { error: friendlyAuthError(error.message) };
  }

  redirect("/verificar-email");
}

export async function signOut(nextPath?: string): Promise<void> {
  const supabase = await createClient();
  // Só este aparelho. O padrão do Supabase encerra todas as sessões, o que
  // derrubava as IAs conectadas a cada "Sair".
  await supabase.auth.signOut({ scope: "local" });
  revalidatePath("/", "layout");
  const next = nextPath ? safeInternalPath(nextPath) : undefined;
  redirect(next ? `/login?next=${encodeURIComponent(next)}` : "/login");
}

export async function requestPasswordReset(
  input: RecoverPasswordInput
): Promise<AuthActionResult> {
  const parsed = recoverPasswordSchema.safeParse(input);
  if (!parsed.success) {
    return { error: "Informe um e-mail válido." };
  }

  const supabase = await createClient();
  await supabase.auth.resetPasswordForEmail(parsed.data.email, {
    redirectTo: `${appUrl()}/auth/callback?next=/redefinir-senha`,
  });

  // Sempre sucesso: não revelar se o e-mail possui conta.
  return { success: true };
}

export async function updatePassword(
  input: ResetPasswordInput
): Promise<AuthActionResult> {
  const parsed = resetPasswordSchema.safeParse(input);
  if (!parsed.success) {
    return { error: "Dados inválidos. Revise os campos e tente novamente." };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return {
      error: "Link de redefinição inválido ou expirado. Solicite um novo link.",
    };
  }

  const { error } = await supabase.auth.updateUser({
    password: parsed.data.password,
  });

  if (error) {
    return { error: friendlyAuthError(error.message) };
  }

  revalidatePath("/", "layout");
  redirect("/");
}

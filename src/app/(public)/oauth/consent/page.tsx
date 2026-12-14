import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Bot, TriangleAlert } from "lucide-react";

import { checkRedirect } from "@/lib/ai/redirect-hosts";
import { createClient } from "@/lib/supabase/server";
import { decideAuthorization } from "@/server/ai/actions";
import { signOut } from "@/server/auth/actions";
import { getUserWorkspaces } from "@/server/workspaces/queries";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export const metadata: Metadata = { title: "Autorizar IA" };

const ERRORS: Record<string, string> = {
  expirado: "O pedido expirou. Volte à sua IA e conecte novamente.",
  origem: "Este aplicativo não está na lista de IAs aceitas.",
  espaco: "Escolha um espaço financeiro.",
  falha: "Não foi possível autorizar. Tente novamente.",
};

function Unavailable({ message }: { message: string }) {
  return (
    <Card>
      <CardHeader className="items-center text-center">
        <TriangleAlert
          className="text-muted-foreground mx-auto size-10"
          aria-hidden="true"
        />
        <CardTitle>Não foi possível conectar</CardTitle>
        <CardDescription>{message}</CardDescription>
      </CardHeader>
      <CardContent className="text-center">
        <Button asChild variant="outline">
          <Link href="/">Ir para o início</Link>
        </Button>
      </CardContent>
    </Card>
  );
}

export default async function ConsentPage({
  searchParams,
}: {
  searchParams: Promise<{ authorization_id?: string; erro?: string }>;
}) {
  const { authorization_id: id, erro } = await searchParams;
  if (!id || !/^[A-Za-z0-9_-]{1,100}$/.test(id)) {
    return (
      <Unavailable message="Comece pela sua IA: é ela que abre esta tela." />
    );
  }

  const here = `/oauth/consent?authorization_id=${id}`;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(here)}`);

  const { data, error } = await supabase.auth.oauth.getAuthorizationDetails(id);
  if (error || !data) return <Unavailable message={ERRORS.expirado!} />;
  // Já autorizado antes: volta direto para a IA.
  if (!("authorization_id" in data)) redirect(data.redirect_url);

  const target = checkRedirect(data.redirect_uri);
  const workspaces = await getUserWorkspaces();
  const appName = data.client.name?.trim().slice(0, 120) || "Um aplicativo";
  const otherAccount = async () => {
    "use server";
    await signOut(here);
  };

  return (
    <Card>
      <CardHeader className="items-center text-center">
        <Bot className="text-primary mx-auto size-10" aria-hidden="true" />
        <CardTitle>Conectar uma IA</CardTitle>
        <CardDescription>
          <strong className="break-words">{appName}</strong> quer acessar suas
          finanças.{" "}
          {target.local ? (
            "É um programa rodando neste computador."
          ) : (
            <>
              Depois você volta para <strong>{target.host}</strong>.
            </>
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {erro && ERRORS[erro] && (
          <p role="alert" className="text-destructive text-sm">
            {ERRORS[erro]}
          </p>
        )}

        <form action={decideAuthorization} className="flex flex-col gap-4">
          <input type="hidden" name="authorizationId" value={id} />

          {workspaces.length > 1 ? (
            <label className="flex flex-col gap-1 text-sm font-medium">
              Espaço financeiro
              <select
                name="workspaceId"
                className="border-input bg-background h-9 rounded-md border px-3 text-sm font-normal"
              >
                {workspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <input
              type="hidden"
              name="workspaceId"
              value={workspaces[0]?.id ?? ""}
            />
          )}

          <fieldset className="flex flex-col gap-2 text-sm">
            <legend className="mb-1 font-medium">O que ela pode fazer</legend>
            <label className="flex items-start gap-2">
              <input
                type="radio"
                name="access"
                value="write"
                defaultChecked
                className="accent-primary mt-1"
              />
              <span>
                Fazer tudo o que eu faço no site
                <span className="text-muted-foreground block text-xs">
                  Lançar, editar, excluir, cadastros e membros. Fica no
                  histórico e pode ser desfeito.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2">
              <input
                type="radio"
                name="access"
                value="read"
                className="accent-primary mt-1"
              />
              <span>Somente consultar</span>
            </label>
          </fieldset>

          <p className="bg-muted rounded-md px-3 py-2 text-xs">
            O que a IA consultar é enviado para a empresa dona dela, inclusive
            chaves Pix e dados bancários salvos. Podendo alterar, ela também
            convida e remove membros. Ela não vê sua senha. Só autorize se foi
            você quem começou esta conexão.
          </p>

          <div className="flex flex-col gap-2">
            <Button
              type="submit"
              name="decision"
              value="approve"
              disabled={!target.allowed || workspaces.length === 0}
            >
              Autorizar
            </Button>
            <Button
              type="submit"
              name="decision"
              value="deny"
              variant="outline"
            >
              Recusar
            </Button>
          </div>
          {!target.allowed && (
            <p role="alert" className="text-destructive text-sm">
              {ERRORS.origem}
            </p>
          )}
        </form>

        <form action={otherAccount} className="text-center">
          <p className="text-muted-foreground text-xs">
            Conectado como {user.email}.{" "}
            <button type="submit" className="text-primary underline">
              Usar outra conta
            </button>
          </p>
        </form>
      </CardContent>
    </Card>
  );
}

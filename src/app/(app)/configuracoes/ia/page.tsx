import type { Metadata } from "next";
import { headers } from "next/headers";
import { Bot, History } from "lucide-react";

import { CONNECTOR_PATH, siteOrigin } from "@/lib/ai/connector-url";
import { formatDateBR } from "@/lib/finance/labels";
import { formatBRL } from "@/lib/finance/money";
import { getSessionUser } from "@/lib/supabase/server";
import { getAiActions, getAiConnections } from "@/server/ai/queries";
import { getActiveWorkspace } from "@/server/workspaces/queries";
import { UndoAiButton } from "@/components/ai/undo-button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { CopyAddressButton, DisconnectButton } from "./connection-actions";

export const metadata: Metadata = { title: "Conexões com IA" };

const EXAMPLES = [
  "Gastei R$ 180 de gasolina no cartão Nubank.",
  "Paguei a conta de luz hoje.",
  "Caiu meu salário.",
  "Apaga a despesa da pizza de ontem.",
  "Quanto gastei com alimentação este mês?",
  "O que vence nos próximos 7 dias?",
  "Errei, desfaz o último lançamento.",
];

const CHANGE_LABELS = {
  criado: "Novo",
  alterado: "Alterado",
  excluído: "Excluído",
  arquivado: "Arquivado",
  cancelado: "Cancelado",
};

const dateTime = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "America/Recife",
});

export default async function ConexoesIaPage() {
  const [{ active }, user, requestHeaders] = await Promise.all([
    getActiveWorkspace(),
    getSessionUser(),
    headers(),
  ]);
  if (!active || !user) return null;

  const [connections, actions] = await Promise.all([
    getAiConnections(user.id, active.id),
    getAiActions(user.id, active.id),
  ]);
  const address = `${siteOrigin(requestHeaders)}${CONNECTOR_PATH}`;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h2 className="text-lg font-semibold">Conexões com IA</h2>
        <p className="text-muted-foreground text-sm">
          Use sua IA como assistente financeiro: você pede conversando e ela
          lança, edita e consulta aqui.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Como conectar</CardTitle>
          <CardDescription>
            Copie o endereço abaixo e cole na sua IA. Depois entre com seu
            e-mail e senha e toque em Autorizar.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <code className="bg-muted flex-1 rounded-md px-3 py-2 text-sm break-all">
              {address}
            </code>
            <CopyAddressButton address={address} />
          </div>

          <div>
            <h3 className="text-sm font-medium">No Claude</h3>
            <ol className="text-muted-foreground mt-1 list-decimal pl-5 text-sm">
              <li>
                Abra <strong>Personalizar</strong> (Customize) →{" "}
                <strong>Conectores</strong> (Connectors).
              </li>
              <li>
                Toque em <strong>+</strong> e em{" "}
                <strong>Adicionar conector personalizado</strong> (Add custom
                connector).
              </li>
              <li>
                Dê o nome “Domínio Financeiro”, cole o endereço e confirme.
              </li>
              <li>
                Toque em <strong>Conectar</strong>, entre aqui e autorize.
              </li>
            </ol>
          </div>

          <p className="text-muted-foreground text-sm">
            No <strong>ChatGPT</strong>, conectores que alteram dados estão
            disponíveis, por enquanto, só nos planos para empresas (Business,
            Enterprise e Edu), pelo site.
          </p>

          <div>
            <h3 className="text-sm font-medium">Depois, é só pedir</h3>
            <ul className="text-muted-foreground mt-1 list-disc pl-5 text-sm">
              {EXAMPLES.map((example) => (
                <li key={example}>“{example}”</li>
              ))}
            </ul>
            <p className="text-muted-foreground mt-2 text-sm">
              A <strong>Nylo</strong>, a assistente daqui de dentro, faz os
              mesmos pedidos sem precisar conectar nada.
            </p>
          </div>

          <p className="bg-muted rounded-md px-3 py-2 text-sm">
            A IA faz o que você faz no site, inclusive convidar e remover
            membros e ver chaves Pix e dados bancários que você salvou. O que
            ela consultar é enviado para a empresa dona dela. Ela não vê sua
            senha nem exclui sua conta. O que alterar fica no histórico abaixo,
            onde dá para desfazer — o que ela já viu, não.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Bot className="size-4" aria-hidden="true" /> IAs conectadas
          </CardTitle>
        </CardHeader>
        <CardContent>
          {connections.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              Nenhuma IA conectada.
            </p>
          ) : (
            <ul className="divide-y">
              {connections.map((connection) => (
                <li
                  key={connection.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 font-medium">
                      {connection.clientName}
                      <Badge variant="secondary">
                        {connection.canWrite
                          ? "Consulta e lança"
                          : "Só consulta"}
                      </Badge>
                    </p>
                    <p className="text-muted-foreground text-xs">
                      {connection.personName
                        ? `De ${connection.personName} · `
                        : ""}
                      {connection.workspaceName
                        ? `Espaço ${connection.workspaceName} · `
                        : ""}
                      {connection.lastUsedAt
                        ? `Último uso em ${dateTime.format(new Date(connection.lastUsedAt))}`
                        : "Ainda não usada"}
                    </p>
                  </div>
                  <DisconnectButton
                    connectionId={connection.id}
                    name={connection.clientName}
                    label={
                      connection.pendingSignOut
                        ? "Concluir desconexão"
                        : "Desconectar"
                    }
                  />
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <History className="size-4" aria-hidden="true" /> O que as IAs
            fizeram
          </CardTitle>
          <CardDescription>Últimas 30 alterações.</CardDescription>
        </CardHeader>
        <CardContent>
          {actions.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              Nenhuma alteração feita por IA ainda.
            </p>
          ) : (
            <ul className="divide-y">
              {actions.map((action) => (
                <li
                  key={action.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0">
                    <p className="text-sm break-words">{action.summary}</p>
                    <p className="text-muted-foreground text-xs">
                      {action.who}
                      {action.personName
                        ? ` (${action.personName})`
                        : ""} · {dateTime.format(new Date(action.createdAt))}
                    </p>
                    {action.changes.length + action.records.length > 0 ? (
                      <details className="text-muted-foreground mt-1 text-xs">
                        <summary className="cursor-pointer">
                          Ver o que mudou
                        </summary>
                        <ul className="mt-1 list-disc pl-4">
                          {action.records.map((record, index) => (
                            <li key={index} className="break-words">
                              {CHANGE_LABELS[record.alteracao]}: {record.tipo}{" "}
                              {record.nome}
                            </li>
                          ))}
                          {action.changes.map((change) => (
                            <li key={change.id} className="break-words">
                              {CHANGE_LABELS[change.alteracao]}:{" "}
                              {change.descricao} ·{" "}
                              {formatBRL(
                                change.valor_pago ?? change.valor_previsto
                              )}{" "}
                              · {formatDateBR(change.vencimento as string)}
                            </li>
                          ))}
                          {action.hasMore ? <li>e outros</li> : null}
                        </ul>
                      </details>
                    ) : action.otherChanges ? (
                      <p className="text-muted-foreground mt-1 text-xs">
                        Alterou repetições ou pagamentos parciais.
                      </p>
                    ) : null}
                  </div>
                  {action.undone ? (
                    <Badge variant="outline">Desfeita</Badge>
                  ) : (
                    <UndoAiButton actionId={action.id} label={action.summary} />
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

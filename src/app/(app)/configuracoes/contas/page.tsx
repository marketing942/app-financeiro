import type { Metadata } from "next";
import { Wallet } from "lucide-react";

import { getActiveWorkspace } from "@/server/workspaces/queries";
import { getAccounts } from "@/server/accounts/queries";
import { getCards } from "@/server/cards/queries";
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { AccountDialog } from "./account-dialog";
import { AccountCard } from "./account-card";
import { CardDialog } from "./card-dialog";
import { CardItem } from "./card-item";

export const metadata: Metadata = { title: "Contas e Cartões" };

export default async function ContasPage() {
  const { active } = await getActiveWorkspace();
  if (!active) return null;

  const [accounts, cards] = await Promise.all([
    getAccounts(active.id),
    getCards(active.id),
  ]);
  // Ativos primeiro.
  const sortedCards = [...cards].sort(
    (a, b) => Number(!!a.archivedAt) - Number(!!b.archivedAt)
  );
  const canManage = active.role === "owner";
  const activeAccounts = accounts.filter((a) => !a.archivedAt);
  const accountOptions = activeAccounts.map((a) => ({
    id: a.id,
    name: a.name,
  }));
  const archivedAccounts = accounts.filter((a) => a.archivedAt);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Contas</h2>
          <p className="text-muted-foreground text-sm">Onde o dinheiro está.</p>
        </div>
        {canManage && <AccountDialog />}
      </div>

      {activeAccounts.length === 0 ? (
        <Card className="border-dashed">
          <CardHeader className="items-center py-10 text-center">
            <Wallet
              className="text-muted-foreground mx-auto size-10"
              aria-hidden="true"
            />
            <CardTitle>Nenhuma conta cadastrada</CardTitle>
            <CardDescription>
              {canManage
                ? "Crie sua primeira conta para começar: conta corrente, dinheiro, carteira digital, poupança…"
                : "O proprietário do espaço ainda não cadastrou contas."}
            </CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <section aria-label="Contas ativas" className="flex flex-col gap-3">
          {activeAccounts.map((account) => (
            <AccountCard
              key={account.id}
              account={account}
              canManage={canManage}
            />
          ))}
        </section>
      )}

      {archivedAccounts.length > 0 && (
        <section aria-label="Contas arquivadas" className="flex flex-col gap-3">
          <h2 className="text-muted-foreground text-sm font-medium">
            Arquivadas
          </h2>
          {archivedAccounts.map((account) => (
            <AccountCard
              key={account.id}
              account={account}
              canManage={canManage}
            />
          ))}
        </section>
      )}

      <section aria-labelledby="cards-title" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 id="cards-title" className="text-lg font-semibold">
              Cartões de crédito
            </h2>
            <p className="text-muted-foreground text-sm">
              Usados nas despesas para calcular o vencimento da fatura.
            </p>
          </div>
          <CardDialog accounts={accountOptions} />
        </div>
        {sortedCards.length === 0 ? (
          <p className="text-muted-foreground rounded-lg border border-dashed p-6 text-center text-sm">
            Nenhum cartão cadastrado.
          </p>
        ) : (
          <ul className="bg-card divide-y rounded-lg border">
            {sortedCards.map((card) => (
              <CardItem
                key={card.id}
                card={card}
                canDelete={active.role === "owner"}
                accounts={accountOptions}
              />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

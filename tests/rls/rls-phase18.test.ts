import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

// Migration 0026: juros não abatem o saldo, e a quitação antecipada encerra
// (e devolve, se desfeita) as parcelas em aberto.

const databaseUrl = process.env.RLS_TEST_DATABASE_URL;
const pool = databaseUrl ? new Pool({ connectionString: databaseUrl }) : null;

let userId: string;
let workspaceId: string;

// Cada cenário roda numa transação desfeita ao final.
async function scenario<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool!.connect();
  try {
    await client.query("begin");
    await client.query("set local role authenticated");
    await client.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: userId }),
    ]);
    return await fn(client);
  } finally {
    await client.query("rollback").catch(() => {});
    client.release();
  }
}

// Dívida de 1.000 paga em 12 parcelas de 100 (200 de juros), vencendo a
// partir de janeiro de 2027.
async function createDebt(c: PoolClient): Promise<string> {
  const {
    rows: [debt],
  } = await c.query(
    `insert into liabilities (workspace_id, name, purpose_classification,
       original_amount, current_balance, installment_count,
       installment_amount, created_by)
     values ($1, 'Carro', 'personal_consumption', 1000, 1000, 12, 100, $2)
     returning id`,
    [workspaceId, userId]
  );
  const {
    rows: [series],
  } = await c.query(
    `insert into transaction_series (workspace_id, kind, nature, description,
       frequency, total_amount, installment_count, first_due_date,
       purpose_classification, liability_id, created_by)
     values ($1, 'installment', 'debt_payment', 'Parcela', 'monthly', 1200, 12,
       '2027-01-10', 'personal_consumption', $2, $3)
     returning id`,
    [workspaceId, debt.id, userId]
  );
  await c.query(`select generate_series_transactions($1, '2027-12-31')`, [
    series.id,
  ]);
  return debt.id;
}

async function settle(c: PoolClient, debtId: string, upTo: number) {
  await c.query(
    `update transactions set status = 'realized',
       actual_amount = planned_amount, realized_date = due_date
     where liability_id = $1 and installment_number <= $2`,
    [debtId, upTo]
  );
}

async function pay(
  c: PoolClient,
  debtId: string,
  kind: string,
  amount: number
): Promise<string> {
  const {
    rows: [tx],
  } = await c.query(
    `insert into transactions (workspace_id, nature, description,
       liability_id, debt_payment_kind, purpose_classification,
       planned_amount, actual_amount, competence_month, due_date,
       realized_date, status, created_by)
     values ($1, 'debt_payment', 'Avulso', $2, $3, 'personal_consumption',
       $4, $4, '2027-03-01', '2027-03-15', '2027-03-15', 'realized', $5)
     returning id`,
    [workspaceId, debtId, kind, amount, userId]
  );
  return tx.id;
}

async function summary(c: PoolClient, debtId: string) {
  const {
    rows: [debt],
  } = await c.query(
    `select current_balance, paid_amount, status, installments_remaining
       from liabilities where id = $1`,
    [debtId]
  );
  const { rows } = await c.query(
    `select status, closed_by_payoff, count(*)::int as n
       from transactions where liability_id = $1 and series_id is not null
      group by 1, 2 order by 1, 2`,
    [debtId]
  );
  return {
    ...debt,
    installments: rows.map(
      (r) => `${r.n} ${r.status}${r.closed_by_payoff ? " encerradas" : ""}`
    ),
  };
}

describe.skipIf(!databaseUrl)("Dívida com juros e quitação", () => {
  beforeAll(async () => {
    const {
      rows: [user],
    } = await pool!.query(
      `insert into auth.users (email) values ('owner-f18@teste.com') returning id`
    );
    userId = user.id;
    const {
      rows: [ws],
    } = await pool!.query(`select id from workspaces where owner_id = $1`, [
      userId,
    ]);
    workspaceId = ws.id;
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("juros não abatem o saldo: só quita na última parcela", async () => {
    await scenario(async (c) => {
      const debt = await createDebt(c);
      await settle(c, debt, 10);
      expect(await summary(c, debt)).toMatchObject({
        current_balance: "166.67",
        paid_amount: "1000.00",
        status: "current",
        installments_remaining: 2,
        installments: ["2 planned", "10 realized"],
      });
      await settle(c, debt, 12);
      expect(await summary(c, debt)).toMatchObject({
        current_balance: "0.00",
        status: "settled",
        installments: ["12 realized"],
      });
    });
  });

  it("a simulação devolve as parcelas que faltam e o que ainda sai", async () => {
    await scenario(async (c) => {
      const debt = await createDebt(c);
      await settle(c, debt, 10);
      const {
        rows: [sim],
      } = await c.query(`select * from simulate_liability_payoff($1, 0)`, [
        debt,
      ]);
      expect(sim.months_remaining).toBe(2);
      expect(sim.total_to_pay).toBe("200.00");
    });
  });

  it("amortização abate inteira e as parcelas continuam", async () => {
    await scenario(async (c) => {
      const debt = await createDebt(c);
      await pay(c, debt, "extra", 300);
      expect(await summary(c, debt)).toMatchObject({
        current_balance: "700.00",
        installments_remaining: 12,
        installments: ["12 planned"],
      });
    });
  });

  it("quitar com desconto encerra as parcelas; desfazer as devolve", async () => {
    await scenario(async (c) => {
      const debt = await createDebt(c);
      await settle(c, debt, 2);
      // Terceira parcela paga em parte antes da quitação.
      await c.query(
        `insert into transaction_installments
           (workspace_id, transaction_id, amount, created_by)
         select workspace_id, id, 40, $2 from transactions
          where liability_id = $1 and installment_number = 3`,
        [debt, userId]
      );
      const payoff = await pay(c, debt, "payoff", 700);

      expect(await summary(c, debt)).toMatchObject({
        current_balance: "0.00",
        paid_amount: "940.00",
        status: "settled",
        installments_remaining: 0,
        installments: [
          "2 realized",
          "1 realized encerradas",
          "9 canceled encerradas",
        ],
      });

      await c.query(
        `update transactions set status = 'planned', actual_amount = null,
           realized_date = null where id = $1`,
        [payoff]
      );
      expect(await summary(c, debt)).toMatchObject({
        current_balance: "800.00",
        paid_amount: "240.00",
        status: "current",
        installments_remaining: 10,
        installments: ["9 planned", "1 partially_realized", "2 realized"],
      });
    });
  });

  it("amortizar todo o saldo também encerra as parcelas", async () => {
    await scenario(async (c) => {
      const debt = await createDebt(c);
      await pay(c, debt, "extra", 1000);
      expect(await summary(c, debt)).toMatchObject({
        status: "settled",
        installments: ["12 canceled encerradas"],
      });
    });
  });

  it("última parcela paga em duas vezes não é marcada como encerrada", async () => {
    await scenario(async (c) => {
      const debt = await createDebt(c);
      await settle(c, debt, 11);
      for (const amount of [60, 40]) {
        await c.query(
          `insert into transaction_installments
             (workspace_id, transaction_id, amount, created_by)
           select workspace_id, id, $2, $3 from transactions
            where liability_id = $1 and installment_number = 12`,
          [debt, amount, userId]
        );
      }
      await c.query(
        `update transactions set status = 'realized'
          where liability_id = $1 and installment_number = 12`,
        [debt]
      );
      expect(await summary(c, debt)).toMatchObject({
        status: "settled",
        installments: ["12 realized"],
      });
    });
  });
});

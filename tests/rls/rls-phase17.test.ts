import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

// Migration 0025: isolamento de referências, visões somente leitura, próximos
// pagamentos, vencimento adiado, séries no dia 31 e limpeza de programações.

const databaseUrl = process.env.RLS_TEST_DATABASE_URL;
const pool = databaseUrl ? new Pool({ connectionString: databaseUrl }) : null;

let ownerId: string;
let ownerWs: string;
let otherId: string;
let otherWs: string;

async function createUser(email: string) {
  const {
    rows: [user],
  } = await pool!.query(
    `insert into auth.users (email) values ($1) returning id`,
    [email]
  );
  const {
    rows: [ws],
  } = await pool!.query(`select id from workspaces where owner_id = $1`, [
    user.id,
  ]);
  return [user.id as string, ws.id as string];
}

async function as<T>(
  userId: string,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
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

async function id(c: PoolClient, sql: string, params: unknown[]) {
  const { rows } = await c.query(sql, params);
  return rows[0].id as string;
}

describe.skipIf(!databaseUrl)("Correções da auditoria", () => {
  beforeAll(async () => {
    [ownerId, ownerWs] = await createUser("owner-f17@teste.com");
    [otherId, otherWs] = await createUser("other-f17@teste.com");
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("todo gatilho de isolamento aponta para colunas que existem", async () => {
    const { rows } = await pool!.query(
      `select c.relname as table_name,
              encode(t.tgargs, 'escape') as args
         from pg_trigger t join pg_class c on c.oid = t.tgrelid
        where t.tgname = 'same_workspace'`
    );
    expect(rows.length).toBe(14);
    for (const row of rows) {
      const args = (row.args as string).split("\\000").filter(Boolean);
      for (let i = 0; i < args.length; i += 2) {
        const { rowCount } = await pool!.query(
          `select 1 from information_schema.columns
            where table_schema = 'public' and table_name = $1
              and column_name = $2`,
          [row.table_name, args[i]]
        );
        expect(`${row.table_name}.${args[i]}:${rowCount}`).toBe(
          `${row.table_name}.${args[i]}:1`
        );
        const parent = await pool!.query(
          `select 1 from information_schema.columns
            where table_schema = 'public' and table_name = $1
              and column_name = 'workspace_id'`,
          [args[i + 1]]
        );
        expect(`${args[i + 1]}:${parent.rowCount}`).toBe(`${args[i + 1]}:1`);
      }
    }
  });

  it("não deixa apontar para registros de outro espaço", async () => {
    const {
      rows: [foreign],
    } = await pool!.query(
      `insert into investments (workspace_id, investment_group, name, created_by)
       values ($1, 'long_term', 'Alheio', $2) returning id`,
      [otherWs, otherId]
    );
    await expect(
      as(ownerId, (c) =>
        c.query(
          `insert into transactions (workspace_id, nature, description,
             planned_amount, competence_month, investment_id, created_by)
           values ($1, 'investment_contribution', 'x', 10, '2026-03-01',
             $2, $3)`,
          [ownerWs, foreign.id, ownerId]
        )
      )
    ).rejects.toThrow("same workspace");
  });

  it("visões não aceitam escrita", async () => {
    for (const view of ["account_balances", "payment_instructions_masked"]) {
      await expect(
        as(ownerId, (c) => c.query(`delete from ${view}`))
      ).rejects.toThrow("permission denied");
    }
  });

  it("próximos pagamentos ignoram receitas e mostram o que falta", async () => {
    const rows = await as(ownerId, async (c) => {
      const expense = await id(
        c,
        `insert into transactions (workspace_id, nature, description,
           planned_amount, competence_month, due_date, created_by)
         values ($1, 'consumer_expense', 'Luz', 100, date_trunc('month', current_date),
           current_date + 2, $2) returning id`,
        [ownerWs, ownerId]
      );
      await c.query(
        `insert into transaction_installments
           (workspace_id, transaction_id, amount, created_by)
         values ($1, $2, 30, $3)`,
        [ownerWs, expense, ownerId]
      );
      await c.query(
        `insert into transactions (workspace_id, nature, description,
           planned_amount, competence_month, due_date, created_by)
         values ($1, 'income', 'Salário', 500, date_trunc('month', current_date),
           current_date + 2, $2)`,
        [ownerWs, ownerId]
      );
      const result = await c.query(
        `select description, amount from upcoming_payments($1, 7)`,
        [ownerWs]
      );
      await c.query(`select recompute_alerts($1)`, [ownerWs]);
      return result.rows;
    });
    expect(rows).toEqual([{ description: "Luz", amount: "70.00" }]);
  });

  it("adiar um lançamento vencido tira o atraso", async () => {
    const status = await as(ownerId, async (c) => {
      const tx = await id(
        c,
        `insert into transactions (workspace_id, nature, description,
           planned_amount, competence_month, due_date, status, created_by)
         values ($1, 'consumer_expense', 'Água', 50, '2026-01-01',
           '2026-01-10', 'overdue', $2) returning id`,
        [ownerWs, ownerId]
      );
      await c.query(
        `update transactions set due_date = current_date + 5 where id = $1`,
        [tx]
      );
      const { rows } = await c.query(
        `select status from transactions where id = $1`,
        [tx]
      );
      return rows[0].status;
    });
    expect(status).toBe("planned");
  });

  it("série no dia 31 volta ao 31 depois de fevereiro", async () => {
    const dates = await as(ownerId, async (c) => {
      const series = await id(
        c,
        `insert into transaction_series (workspace_id, kind, nature,
           description, frequency, planned_amount, first_due_date, created_by)
         values ($1, 'recurring', 'consumer_expense', 'Aluguel', 'monthly',
           900, '2026-01-31', $2) returning id`,
        [ownerWs, ownerId]
      );
      await c.query(`select generate_series_transactions($1, '2026-04-30')`, [
        series,
      ]);
      const { rows } = await c.query(
        `select to_char(due_date, 'YYYY-MM-DD') as due from transactions
          where series_id = $1 order by due_date`,
        [series]
      );
      return rows.map((r) => r.due);
    });
    expect(dates).toEqual([
      "2026-01-31",
      "2026-02-28",
      "2026-03-31",
      "2026-04-30",
    ]);
  });

  it("excluir um investimento encerra a programação de aportes", async () => {
    const result = await as(ownerId, async (c) => {
      const investment = await id(
        c,
        `insert into investments (workspace_id, investment_group, name, created_by)
         values ($1, 'long_term', 'CDB', $2) returning id`,
        [ownerWs, ownerId]
      );
      const series = await id(
        c,
        `insert into transaction_series (workspace_id, kind, nature,
           description, frequency, planned_amount, first_due_date,
           investment_id, created_by)
         values ($1, 'recurring', 'investment_contribution', 'Aporte',
           'monthly', 100, '2026-01-10', $2, $3) returning id`,
        [ownerWs, investment, ownerId]
      );
      await c.query(`select generate_series_transactions($1, '2026-03-31')`, [
        series,
      ]);
      await c.query(`select soft_delete_investment($1)`, [investment]);
      const open = await c.query(
        `select 1 from transactions where series_id = $1`,
        [series]
      );
      const live = await c.query(
        `select 1 from transaction_series where id = $1 and deleted_at is null`,
        [series]
      );
      return [open.rowCount, live.rowCount];
    });
    expect(result).toEqual([0, 0]);
  });

  it("a função de datas usa o fuso de Recife", async () => {
    const { rows } = await pool!.query(
      `select proconfig::text as config from pg_proc
        where proname = 'mark_overdue_transactions'`
    );
    expect(rows[0].config).toContain("America/Recife");
  });
});

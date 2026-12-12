import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

// Refazer uma série inteira: remove tudo, mas nunca uma série com pagamentos.

const databaseUrl = process.env.RLS_TEST_DATABASE_URL;
const pool = databaseUrl ? new Pool({ connectionString: databaseUrl }) : null;

let userId: string;
let workspaceId: string;

async function asOwner<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool!.connect();
  try {
    await client.query("begin");
    await client.query("set local role authenticated");
    await client.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: userId }),
    ]);
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function newSeries(description: string): Promise<string> {
  const {
    rows: [series],
  } = await pool!.query(
    `insert into transaction_series (workspace_id, kind, nature, description,
       total_amount, installment_count, first_due_date, created_by)
     values ($1, 'installment', 'consumer_expense', $2, 300, 3,
       '2027-01-10', $3) returning id`,
    [workspaceId, description, userId]
  );
  await pool!.query(`select generate_series_transactions($1, '2027-06-30')`, [
    series.id,
  ]);
  return series.id;
}

describe.skipIf(!databaseUrl)("Refazer série inteira", () => {
  beforeAll(async () => {
    const {
      rows: [user],
    } = await pool!.query(
      `insert into auth.users (email) values ('owner-f16@teste.com') returning id`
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

  it("remove a série e todas as ocorrências em aberto", async () => {
    const id = await newSeries("Sofá");
    const ok = await asOwner(async (c) => {
      const { rows } = await c.query(
        `select remove_series_for_rebuild($1) as ok`,
        [id]
      );
      return rows[0].ok;
    });
    expect(ok).toBe(true);
    const {
      rows: [left],
    } = await pool!.query(
      `select count(*)::int as n from transactions
        where series_id = $1 and deleted_at is null`,
      [id]
    );
    expect(left.n).toBe(0);
  });

  it("dry run não apaga nada", async () => {
    const id = await newSeries("Geladeira");
    await asOwner((c) =>
      c.query(`select remove_series_for_rebuild($1, true)`, [id])
    );
    const {
      rows: [left],
    } = await pool!.query(
      `select count(*)::int as n from transactions
        where series_id = $1 and deleted_at is null`,
      [id]
    );
    expect(left.n).toBe(3);
  });

  it("recusa série com pagamento registrado", async () => {
    const id = await newSeries("Notebook");
    await pool!.query(
      `update transactions set status = 'realized', actual_amount = planned_amount,
         realized_date = '2027-01-10'
       where series_id = $1 and installment_number = 1`,
      [id]
    );
    await expect(
      asOwner((c) => c.query(`select remove_series_for_rebuild($1)`, [id]))
    ).rejects.toThrow(/series_has_payments/);
  });
});

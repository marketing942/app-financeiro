import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

// Parciais sobrevivem a adiar e reativar; cancelar é recusado.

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

describe.skipIf(!databaseUrl)("Pagamentos parciais", () => {
  beforeAll(async () => {
    const {
      rows: [user],
    } = await pool!.query(
      `insert into auth.users (email) values ('owner-f14@teste.com') returning id`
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

  it("despesa paga em parte segue parcial e não pode ser cancelada", async () => {
    await asOwner(async (c) => {
      const {
        rows: [tx],
      } = await c.query(
        `insert into transactions (workspace_id, nature, description,
           planned_amount, competence_month, due_date, created_by)
         values ($1, 'consumer_expense', 'Uber', 100.00, '2026-03-01',
           '2026-03-10', $2) returning id`,
        [workspaceId, userId]
      );
      await c.query(
        `insert into transaction_installments
           (workspace_id, transaction_id, amount, created_by)
         values ($1, $2, 40.00, $3)`,
        [workspaceId, tx.id, userId]
      );

      await c.query(`update transactions set status = $1 where id = $2`, [
        "planned",
        tx.id,
      ]);
      await c.query("savepoint closing");
      await expect(
        c.query(`update transactions set status = 'canceled' where id = $1`, [
          tx.id,
        ])
      ).rejects.toThrow("has_payments");
      await c.query("rollback to savepoint closing");

      const {
        rows: [after],
      } = await c.query(
        `select status, actual_amount from transactions where id = $1`,
        [tx.id]
      );
      expect(after).toEqual({
        status: "partially_realized",
        actual_amount: "40.00",
      });
    });
  });
});

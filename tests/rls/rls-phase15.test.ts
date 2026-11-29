import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

// Cartões: vencimento das séries preso ao dia do cartão e isolamento.

const databaseUrl = process.env.RLS_TEST_DATABASE_URL;
const pool = databaseUrl ? new Pool({ connectionString: databaseUrl }) : null;

let userId: string;
let workspaceId: string;
let otherWorkspaceId: string;
let cardId: string;

async function createWorkspace(email: string) {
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
  return { userId: user.id as string, workspaceId: ws.id as string };
}

describe.skipIf(!databaseUrl)("Cartões de crédito", () => {
  beforeAll(async () => {
    ({ userId, workspaceId } = await createWorkspace("owner-f15@teste.com"));
    ({ workspaceId: otherWorkspaceId } = await createWorkspace(
      "outro-f15@teste.com"
    ));
    const {
      rows: [card],
    } = await pool!.query(
      `insert into payment_methods
         (workspace_id, kind, label, closing_day, due_day)
       values ($1, 'credit', 'Teste', 20, 31) returning id`,
      [workspaceId]
    );
    cardId = card.id;
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("parcelas vencem no dia do cartão, sem derivar após fevereiro", async () => {
    const {
      rows: [series],
    } = await pool!.query(
      `insert into transaction_series (workspace_id, kind, nature,
         description, total_amount, installment_count, first_due_date,
         payment_method_id, created_by)
       values ($1, 'installment', 'consumer_expense', 'TV', 300, 3,
         '2027-01-31', $2, $3) returning id`,
      [workspaceId, cardId, userId]
    );
    await pool!.query(`select generate_series_transactions($1, '2027-04-30')`, [
      series.id,
    ]);
    const { rows } = await pool!.query(
      `select to_char(due_date, 'YYYY-MM-DD') as due from transactions
        where series_id = $1 order by installment_number`,
      [series.id]
    );
    expect(rows.map((r) => r.due)).toEqual([
      "2027-01-31",
      "2027-02-28",
      "2027-03-31",
    ]);
  });

  it("recusa cartão de outro espaço", async () => {
    await expect(
      pool!.query(
        `insert into transactions (workspace_id, nature, description,
           planned_amount, competence_month, payment_method_id)
         values ($1, 'consumer_expense', 'Intruso', 10, '2027-01-01', $2)`,
        [otherWorkspaceId, cardId]
      )
    ).rejects.toThrow(/same workspace/);
  });
});

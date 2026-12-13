import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

// Migration 0027: o que uma IA autorizada pode fazer é decidido pelo banco,
// e o que ela muda fica registrado e pode ser desfeito.

const databaseUrl = process.env.RLS_TEST_DATABASE_URL;
const pool = databaseUrl ? new Pool({ connectionString: databaseUrl }) : null;

const CLIENT = "client-claude";
const READER = "client-leitura";

let userId: string;
let workspaceId: string;
let categoryId: string;
let otherWorkspaceId: string;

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

// Cada cenário roda numa transação desfeita ao final.
async function scenario<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool!.connect();
  try {
    await client.query("begin");
    await client.query("set local role authenticated");
    await asPerson(client);
    return await fn(client);
  } finally {
    await client.query("rollback").catch(() => {});
    client.release();
  }
}

async function claims(
  c: PoolClient,
  payload: Record<string, unknown>,
  headers: Record<string, string> = {}
) {
  await c.query(
    `select set_config('request.jwt.claims', $1, true),
            set_config('request.headers', $2, true)`,
    [JSON.stringify(payload), JSON.stringify(headers)]
  );
}

const asPerson = (c: PoolClient, user = userId) => claims(c, { sub: user });

// Uma chamada de ferramenta da IA: token com client_id + id da ação.
async function asAi(c: PoolClient, client = CLIENT, user = userId) {
  const action = randomUUID();
  await claims(
    c,
    { sub: user, client_id: client },
    { "x-ai-action": action, "x-ai-tool": "teste" }
  );
  return action;
}

// Erro esperado sem perder a transação do cenário.
async function refused(c: PoolClient, sql: string, params: unknown[] = []) {
  await c.query("savepoint s");
  try {
    const result = await c.query(sql, params);
    await c.query("release savepoint s");
    return result.rowCount === 0 ? "nada" : "aceito";
  } catch (error) {
    await c.query("rollback to savepoint s");
    return (error as Error).message;
  }
}

const INSERT_EXPENSE = `insert into transactions (workspace_id, nature,
    description, category_id, planned_amount, competence_month, due_date,
    status, created_by)
  values ($1, 'consumer_expense', $2, $3, $4, '2027-03-01', '2027-03-15',
    'planned', $5) returning id`;

async function insertExpense(
  c: PoolClient,
  description = "Gasolina",
  amount = 180
) {
  const {
    rows: [tx],
  } = await c.query(INSERT_EXPENSE, [
    workspaceId,
    description,
    categoryId,
    amount,
    userId,
  ]);
  return tx.id as string;
}

async function row(c: PoolClient, id: string) {
  const { rows } = await c.query(
    `select description, planned_amount, actual_amount, status, deleted_at
       from transactions where id = $1`,
    [id]
  );
  return rows[0];
}

const seal = (c: PoolClient, action: string) =>
  c.query(`select seal_ai_action($1, 'teste')`, [action]);
const undo = (c: PoolClient, action: string) =>
  refused(c, `select undo_ai_action($1)`, [action]);

describe.skipIf(!databaseUrl)("Conector de IA", () => {
  beforeAll(async () => {
    [userId, workspaceId] = await createUser("owner-f19@teste.com");
    // Um segundo espaço do mesmo usuário, fora da conexão.
    const {
      rows: [ws],
    } = await pool!.query(
      `insert into workspaces (name, owner_id) values ('Outro', $1) returning id`,
      [userId]
    );
    otherWorkspaceId = ws.id;
    const {
      rows: [category],
    } = await pool!.query(
      `select id from categories where workspace_id = $1 and kind = 'expense'
        limit 1`,
      [workspaceId]
    );
    categoryId = category.id;
    await pool!.query(
      `insert into ai_connections
         (user_id, workspace_id, client_id, client_name, can_write)
       values ($1, $2, $3, 'Claude', true), ($1, $2, $4, 'Leitor', false)`,
      [userId, workspaceId, CLIENT, READER]
    );
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("IA sem conexão autorizada não vê nem grava nada", async () => {
    await scenario(async (c) => {
      await insertExpense(c);
      await asAi(c, "client-desconhecido");
      const { rows } = await c.query(`select id from transactions`);
      expect(rows).toEqual([]);
      expect(
        await refused(c, INSERT_EXPENSE, [
          workspaceId,
          "X",
          categoryId,
          1,
          userId,
        ])
      ).toMatch(/ai_not_allowed|row-level security/);
    });
  });

  it("conexão somente leitura consulta, mas não grava", async () => {
    await scenario(async (c) => {
      const id = await insertExpense(c);
      await asAi(c, READER);
      expect((await c.query(`select id from transactions`)).rows).toHaveLength(
        1
      );
      expect(
        await refused(c, INSERT_EXPENSE, [
          workspaceId,
          "X",
          categoryId,
          1,
          userId,
        ])
      ).toMatch(/ai_not_allowed|row-level security/);
      expect(
        await refused(c, `select soft_delete_transaction($1)`, [id])
      ).toMatch(/not_authorized/);
    });
  });

  it("a IA fica presa ao espaço conectado", async () => {
    await scenario(async (c) => {
      await asAi(c);
      const { rows } = await c.query(`select id from workspaces`);
      expect(rows.map((r) => r.id)).toEqual([workspaceId]);
      const { rows: categories } = await c.query(
        `select distinct workspace_id from categories`
      );
      expect(categories.map((r) => r.workspace_id)).toEqual([workspaceId]);
      expect(
        await refused(
          c,
          `insert into financial_accounts (workspace_id, name, type, created_by)
           values ($1, 'X', 'checking', $2)`,
          [otherWorkspaceId, userId]
        )
      ).not.toBe("aceito");
    });
  });

  it("conta, acessos e dados de pagamento ficam fora do alcance", async () => {
    await scenario(async (c) => {
      await c.query(
        `insert into payment_instructions (workspace_id, method, pix_key, created_by)
         values ($1, 'pix', 'chave-secreta', $2)`,
        [workspaceId, userId]
      );
      await asAi(c);
      for (const table of [
        "payment_instructions",
        "payment_instructions_masked",
        "workspace_invitations",
        "audit_logs",
      ]) {
        const { rows } = await c.query(`select * from ${table}`);
        expect(`${table}:${rows.length}`).toBe(`${table}:0`);
      }
      for (const sql of [
        `update profiles set full_name = 'x'`,
        `update workspaces set name = 'x'`,
        `update workspace_members set permissions = '{}'`,
        `update payment_instructions set pix_key = 'x'`,
        `update ai_connections set can_write = true`,
      ]) {
        expect(await refused(c, sql)).not.toBe("aceito");
      }
    });
  });

  it("a IA não se promove nem apaga o próprio histórico", async () => {
    await scenario(async (c) => {
      await asAi(c, READER);
      expect(
        await refused(
          c,
          `update ai_connections set can_write = true where client_id = $1`,
          [READER]
        )
      ).toBe("nada");
      await asAi(c);
      await insertExpense(c);
      expect(await refused(c, `delete from ai_actions`)).toMatch(
        /permission denied/
      );
      expect(
        await refused(c, `update ai_action_changes set before = null`)
      ).toMatch(/permission denied/);
    });
  });

  it("desconectar corta o acesso na hora", async () => {
    await scenario(async (c) => {
      await insertExpense(c);
      await c.query(
        `update ai_connections set revoked_at = now() where client_id = $1`,
        [CLIENT]
      );
      await asAi(c);
      expect((await c.query(`select id from transactions`)).rows).toEqual([]);
    });
  });

  it("o proprietário só consegue desligar a IA de outra pessoa", async () => {
    const [memberId] = await createUser("member-f19@teste.com");
    await scenario(async (c) => {
      await c.query("reset role");
      await c.query(
        `insert into workspace_members (workspace_id, user_id, role)
         values ($1, $2, 'assistant')`,
        [workspaceId, memberId]
      );
      await c.query(
        `insert into ai_connections
           (user_id, workspace_id, client_id, client_name, can_write)
         values ($1, $2, 'client-membro', 'Claude', false)`,
        [memberId, workspaceId]
      );
      await c.query("set local role authenticated");
      await asPerson(c);
      const change = (set: string) =>
        refused(c, `update ai_connections set ${set} where user_id = $1`, [
          memberId,
        ]);
      expect(await change("can_write = true")).toMatch(/not_authorized/);
      expect(await change("revoked_at = now()")).toBe("aceito");
      expect(await change("revoked_at = null")).toMatch(/not_authorized/);
    });
  });

  it("o que a pessoa faz no site não entra no histórico da IA", async () => {
    await scenario(async (c) => {
      await insertExpense(c);
      const { rows } = await c.query(`select * from ai_actions`);
      expect(rows).toEqual([]);
    });
  });

  it("desfaz um lançamento novo", async () => {
    await scenario(async (c) => {
      const action = await asAi(c);
      const id = await insertExpense(c);
      await seal(c, action);
      await asPerson(c);
      const {
        rows: [logged],
      } = await c.query(`select origin, client_name, tool from ai_actions`);
      expect(logged).toEqual({
        origin: "connector",
        client_name: "Claude",
        tool: "teste",
      });
      expect(await undo(c, action)).toBe("aceito");
      expect(await row(c, id)).toBeUndefined();
      expect(await undo(c, action)).toMatch(/already_undone/);
    });
  });

  it("desfaz uma edição e uma exclusão", async () => {
    await scenario(async (c) => {
      const id = await insertExpense(c);

      const edit = await asAi(c);
      await c.query(
        `update transactions set planned_amount = 200, description = 'Outro'
          where id = $1`,
        [id]
      );
      await seal(c, edit);
      await asPerson(c);
      expect(await undo(c, edit)).toBe("aceito");
      expect(await row(c, id)).toMatchObject({
        description: "Gasolina",
        planned_amount: "180.00",
      });

      const removal = await asAi(c);
      await c.query(`select soft_delete_transaction($1)`, [id]);
      await seal(c, removal);
      await asPerson(c);
      expect(await row(c, id)).toBeUndefined();
      expect(await undo(c, removal)).toBe("aceito");
      expect(await row(c, id)).toMatchObject({ description: "Gasolina" });
    });
  });

  it("não desfaz por cima de uma alteração posterior", async () => {
    await scenario(async (c) => {
      const action = await asAi(c);
      const id = await insertExpense(c);
      await seal(c, action);
      await asPerson(c);
      await c.query(
        `update transactions set planned_amount = 999 where id = $1`,
        [id]
      );
      expect(await undo(c, action)).toMatch(/changed_since/);
      expect(await row(c, id)).toMatchObject({ planned_amount: "999.00" });
    });
  });

  it("desfaz pagamento parcial e pagamento de várias despesas", async () => {
    await scenario(async (c) => {
      const first = await insertExpense(c, "Luz", 100);
      const second = await insertExpense(c, "Água", 50);
      // Uma parcial registrada pela própria pessoa, antes da IA agir.
      await c.query(
        `insert into transaction_installments
           (workspace_id, transaction_id, amount, created_by)
         values ($1, $2, 30, $3)`,
        [workspaceId, first, userId]
      );

      const action = await asAi(c);
      await c.query(
        `insert into transaction_installments
           (workspace_id, transaction_id, amount, created_by)
         values ($1, $2, 70, $3)`,
        [workspaceId, first, userId]
      );
      await c.query(
        `update transactions set status = 'realized', actual_amount = 50,
           realized_date = '2027-03-10' where id = $1`,
        [second]
      );
      await seal(c, action);
      await asPerson(c);
      expect(await row(c, first)).toMatchObject({ status: "realized" });

      expect(await undo(c, action)).toBe("aceito");
      expect(await row(c, first)).toMatchObject({
        status: "partially_realized",
        actual_amount: "30.00",
      });
      expect(await row(c, second)).toMatchObject({
        status: "planned",
        actual_amount: null,
      });
    });
  });

  it("desfaz a quitação de uma dívida e devolve as parcelas", async () => {
    await scenario(async (c) => {
      const {
        rows: [debt],
      } = await c.query(
        `insert into liabilities (workspace_id, name, purpose_classification,
           original_amount, current_balance, installment_count,
           installment_amount, created_by)
         values ($1, 'Carro', 'personal_consumption', 1000, 1000, 10, 100, $2)
         returning id`,
        [workspaceId, userId]
      );
      const {
        rows: [series],
      } = await c.query(
        `insert into transaction_series (workspace_id, kind, nature, description,
           frequency, total_amount, installment_count, first_due_date,
           purpose_classification, liability_id, created_by)
         values ($1, 'installment', 'debt_payment', 'Parcela', 'monthly', 1000,
           10, '2027-01-10', 'personal_consumption', $2, $3) returning id`,
        [workspaceId, debt.id, userId]
      );
      await c.query(`select generate_series_transactions($1, '2027-12-31')`, [
        series.id,
      ]);

      const action = await asAi(c);
      await c.query(
        `insert into transactions (workspace_id, nature, description,
           liability_id, debt_payment_kind, purpose_classification,
           planned_amount, actual_amount, competence_month, due_date,
           realized_date, status, created_by)
         values ($1, 'debt_payment', 'Quitação', $2, 'payoff',
           'personal_consumption', 900, 900, '2027-02-01', '2027-02-15',
           '2027-02-15', 'realized', $3)`,
        [workspaceId, debt.id, userId]
      );
      await seal(c, action);
      await asPerson(c);
      expect(await undo(c, action)).toBe("aceito");

      const { rows } = await c.query(
        `select status, count(*)::int as n from transactions
          where liability_id = $1 group by 1`,
        [debt.id]
      );
      expect(rows).toEqual([{ status: "planned", n: 10 }]);
      const {
        rows: [after],
      } = await c.query(
        `select current_balance, status from liabilities where id = $1`,
        [debt.id]
      );
      expect(after).toMatchObject({
        current_balance: "1000.00",
        status: "current",
      });
    });
  });

  it("assistente sem permissão de excluir não exclui nem pela IA", async () => {
    const [assistantId] = await createUser("assistant-f19@teste.com");
    await scenario(async (c) => {
      const id = await insertExpense(c);
      await c.query("reset role");
      await c.query(
        `insert into workspace_members (workspace_id, user_id, role)
         values ($1, $2, 'assistant')`,
        [workspaceId, assistantId]
      );
      await c.query(
        `insert into ai_connections
           (user_id, workspace_id, client_id, client_name)
         values ($1, $2, 'client-assistente', 'Claude')`,
        [assistantId, workspaceId]
      );
      await c.query("set local role authenticated");
      await asAi(c, "client-assistente", assistantId);
      expect(
        await refused(c, `select soft_delete_transaction($1)`, [id])
      ).toMatch(/not_authorized/);
    });
  });

  it("a IA só grava o que o histórico consegue desfazer", async () => {
    await scenario(async (c) => {
      const {
        rows: [account],
      } = await c.query(
        `insert into financial_accounts (workspace_id, name, type, created_by)
         values ($1, 'Carteira', 'checking', $2) returning id`,
        [workspaceId, userId]
      );
      const id = await insertExpense(c);
      const {
        rows: [unused],
      } = await c.query(
        `insert into categories (workspace_id, name, kind)
         values ($1, 'Sem uso', 'expense') returning id`,
        [workspaceId]
      );
      await asAi(c);
      for (const [sql, params] of [
        [
          `insert into financial_accounts (workspace_id, name, type, created_by)
           values ($1, 'Nova', 'checking', $2)`,
          [workspaceId, userId],
        ],
        [`delete from financial_accounts where id = $1`, [account.id]],
        [`update categories set name = 'x' where id = $1`, [categoryId]],
        [`select delete_category($1)`, [unused.id]],
        [`select soft_delete_account($1)`, [account.id]],
        [`select create_net_worth_snapshot($1, '2027-03-31')`, [workspaceId]],
      ] as [string, unknown[]][]) {
        expect(await refused(c, sql, params)).toMatch(/ai_forbidden/);
      }
      expect(
        await refused(c, `delete from transactions where id = $1`, [id])
      ).not.toBe("aceito");
    });
  });

  it("toda tabela com dados de um espaço passa pela trava da IA", async () => {
    const { rows } = await pool!.query(
      `select c.relname
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
         join pg_attribute a on a.attrelid = c.oid
        where n.nspname = 'public' and c.relkind = 'r'
          and a.attname = 'workspace_id' and not a.attisdropped
          and c.relname not in
              ('ai_connections', 'ai_actions', 'ai_action_changes')
          and not exists (
            select 1 from pg_trigger t
             where t.tgrelid = c.oid and t.tgname = 'aa_guard_ai_write')`
    );
    expect(rows).toEqual([]);
  });

  it("não desfaz por cima de edição feita sem a ação ser fechada", async () => {
    await scenario(async (c) => {
      const action = await asAi(c);
      const id = await insertExpense(c);
      await asPerson(c);
      await c.query(
        `update transactions set planned_amount = 999 where id = $1`,
        [id]
      );
      expect(await undo(c, action)).toMatch(/changed_since/);
    });
  });

  it("uma ação fechada não recebe mais alterações", async () => {
    await scenario(async (c) => {
      const action = await asAi(c);
      await insertExpense(c);
      await seal(c, action);
      expect(
        await refused(c, INSERT_EXPENSE, [
          workspaceId,
          "Escondida",
          categoryId,
          1,
          userId,
        ])
      ).toMatch(/invalid_ai_action/);
    });
  });

  it("desfazer uma despesa recorrente leva as contas geradas depois", async () => {
    await scenario(async (c) => {
      const action = await asAi(c);
      const {
        rows: [series],
      } = await c.query(
        `insert into transaction_series (workspace_id, kind, nature,
           description, frequency, planned_amount, category_id, first_due_date,
           created_by)
         values ($1, 'recurring', 'consumer_expense', 'Streaming', 'monthly',
           40, $2, '2027-03-05', $3) returning id`,
        [workspaceId, categoryId, userId]
      );
      await c.query(`select generate_series_transactions($1, '2027-05-31')`, [
        series.id,
      ]);
      await seal(c, action);

      // A rotina diária, depois, estende a série fora do histórico.
      await asPerson(c);
      await c.query(`select generate_series_transactions($1, '2027-08-31')`, [
        series.id,
      ]);
      const alive = async () => {
        const { rows } = await c.query(
          `select count(*)::int as n from transactions where series_id = $1`,
          [series.id]
        );
        return rows[0].n as number;
      };
      expect(await alive()).toBe(6);

      // Uma das contas novas já paga: não apaga o pagamento.
      await c.query("savepoint pago");
      await c.query(
        `update transactions set status = 'realized', actual_amount = 40,
           realized_date = '2027-08-05'
          where series_id = $1 and due_date = '2027-08-05'`,
        [series.id]
      );
      expect(await undo(c, action)).toMatch(/changed_since/);
      await c.query("rollback to savepoint pago");

      expect(await undo(c, action)).toBe("aceito");
      expect(await alive()).toBe(0);
    });
  });

  it("a IA não vê perfis por outro espaço da mesma pessoa", async () => {
    const [guestId] = await createUser("guest-f19@teste.com");
    await scenario(async (c) => {
      await c.query("reset role");
      await c.query(
        `insert into workspace_members (workspace_id, user_id, role)
         values ($1, $2, 'assistant')`,
        [otherWorkspaceId, guestId]
      );
      await c.query("set local role authenticated");
      await asPerson(c);
      const sees = async () =>
        (await c.query(`select id from profiles where id = $1`, [guestId])).rows
          .length;
      expect(await sees()).toBe(1);
      await asAi(c);
      expect(await sees()).toBe(0);
    });
  });

  it("outra pessoa não desfaz nem vê as ações", async () => {
    const [strangerId] = await createUser("stranger-f19@teste.com");
    await scenario(async (c) => {
      const action = await asAi(c);
      await insertExpense(c);
      await seal(c, action);
      await asPerson(c, strangerId);
      expect((await c.query(`select id from ai_actions`)).rows).toEqual([]);
      expect(await undo(c, action)).toMatch(/action_not_found/);
    });
  });
});

import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

// Migration 0030: excluir um bem, categorias de custo de projeto pela IA e o
// desfazer do que a IA passou a fazer (editar, transferir, limite).

const databaseUrl = process.env.RLS_TEST_DATABASE_URL;
const pool = databaseUrl ? new Pool({ connectionString: databaseUrl }) : null;

const CLIENT = "client-f21";
const READER = "client-f21-leitura";

let userId: string;
let workspaceId: string;
let categoryId: string;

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

async function asAi(c: PoolClient, client = CLIENT, user = userId) {
  const action = randomUUID();
  await claims(
    c,
    { sub: user, client_id: client },
    { "x-ai-action": action, "x-ai-tool": "teste" }
  );
  return action;
}

async function scenario(fn: (client: PoolClient) => Promise<void>) {
  const client = await pool!.connect();
  try {
    await client.query("begin");
    await client.query("set local role authenticated");
    await asPerson(client);
    await fn(client);
  } finally {
    await client.query("rollback").catch(() => {});
    client.release();
  }
}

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

async function one(c: PoolClient, sql: string, params: unknown[] = []) {
  return (await c.query(sql, params)).rows[0];
}

const undo = (c: PoolClient, action: string) =>
  refused(c, `select undo_ai_action($1)`, [action]);

// Uma ação completa da IA, depois volta a agir a pessoa.
async function aiDoes(c: PoolClient, fn: () => Promise<unknown>) {
  const action = await asAi(c);
  await fn();
  await c.query(`select seal_ai_action($1, 'teste')`, [action]);
  await asPerson(c);
  return action;
}

const newAsset = async (c: PoolClient) =>
  (
    await one(
      c,
      `insert into assets (workspace_id, name, type, purchase_value,
         current_value, created_by)
       values ($1, 'Terreno', 'land', 1000, 1000, $2) returning id`,
      [workspaceId, userId]
    )
  ).id as string;

const newProject = async (c: PoolClient) =>
  (
    await one(
      c,
      `insert into business_projects (workspace_id, name, type, created_by)
       values ($1, 'Casa', 'construction_for_sale', $2) returning id`,
      [workspaceId, userId]
    )
  ).id as string;

const newAccount = async (c: PoolClient, name: string) =>
  (
    await one(
      c,
      `insert into financial_accounts (workspace_id, name, type,
         initial_balance, created_by)
       values ($1, $2, 'checking', 500, $3) returning id`,
      [workspaceId, name, userId]
    )
  ).id as string;

const transfer = (c: PoolClient, from: string, to: string) =>
  c.query(
    `insert into transactions (workspace_id, nature, description, account_id,
       counter_account_id, planned_amount, actual_amount, competence_month,
       due_date, realized_date, status, created_by)
     values ($1, 'transfer', 'Para a poupança', $2, $3, 200, 200,
       '2027-03-01', '2027-03-10', '2027-03-10', 'realized', $4)`,
    [workspaceId, from, to, userId]
  );

const balance = async (c: PoolClient, account: string) =>
  (
    await one(c, `select balance from account_balances where account_id = $1`, [
      account,
    ])
  )?.balance;

describe.skipIf(!databaseUrl)("O que faltava para a IA", () => {
  beforeAll(async () => {
    [userId, workspaceId] = await createUser("owner-f21@teste.com");
    categoryId = (
      await pool!.query(
        `select id from categories where workspace_id = $1 and kind = 'expense'
          limit 1`,
        [workspaceId]
      )
    ).rows[0].id;
    await pool!.query(
      `insert into ai_connections
         (user_id, workspace_id, client_id, client_name, can_write)
       values ($1, $2, $3, 'Muse', true), ($1, $2, $4, 'Leitor', false)`,
      [userId, workspaceId, CLIENT, READER]
    );
  });

  afterAll(async () => {
    await pool?.end();
  });

  it("exclui um bem e desfaz", async () => {
    await scenario(async (c) => {
      const asset = await newAsset(c);
      const visible = async () =>
        (
          await one(c, `select count(*)::int as n from assets where id = $1`, [
            asset,
          ])
        ).n;
      const action = await aiDoes(c, () =>
        c.query(`select soft_delete_asset($1)`, [asset])
      );
      expect(await visible()).toBe(0);
      expect(await undo(c, action)).toBe("aceito");
      expect(await visible()).toBe(1);
    });
  });

  it("não exclui bem sem permissão nem em conexão de leitura", async () => {
    const [assistantId] = await createUser("assistant-f21@teste.com");
    await scenario(async (c) => {
      const asset = await newAsset(c);
      await c.query("reset role");
      await c.query(
        `insert into workspace_members (workspace_id, user_id, role)
         values ($1, $2, 'assistant')`,
        [workspaceId, assistantId]
      );
      await c.query("set local role authenticated");
      const sql = `select soft_delete_asset($1)`;
      await asPerson(c, assistantId);
      expect(await refused(c, sql, [asset])).toMatch(/not_authorized/);
      await asAi(c, READER);
      expect(await refused(c, sql, [asset])).toMatch(/not_authorized/);
    });
  });

  it("mantém categorias de custo e desfaz, devolvendo os custos a elas", async () => {
    await scenario(async (c) => {
      const project = await newProject(c);
      const category = (
        await one(
          c,
          `select id from project_cost_categories
            where project_id = $1 and name = 'Material'`,
          [project]
        )
      ).id;
      const cost = (
        await one(
          c,
          `insert into transactions (workspace_id, nature, description,
             project_id, project_cost_category_id, planned_amount,
             competence_month, due_date, status, created_by)
           values ($1, 'project_cost', 'Cimento', $2, $3, 50, '2027-03-01',
             '2027-03-10', 'planned', $4) returning id`,
          [workspaceId, project, category, userId]
        )
      ).id;
      const state = () =>
        one(
          c,
          `select
             (select count(*) from project_cost_categories
               where project_id = $1 and name = 'Extra')::int as extra,
             (select name from project_cost_categories c
               join transactions t on t.project_cost_category_id = c.id
              where t.id = $2) as do_custo`,
          [project, cost]
        );

      const created = await aiDoes(c, () =>
        c.query(
          `insert into project_cost_categories (workspace_id, project_id, name)
           values ($1, $2, 'Extra')`,
          [workspaceId, project]
        )
      );
      expect((await state()).extra).toBe(1);
      expect(await undo(c, created)).toBe("aceito");
      expect((await state()).extra).toBe(0);

      const removed = await aiDoes(c, () =>
        c.query(`delete from project_cost_categories where id = $1`, [category])
      );
      expect((await state()).do_custo).toBeNull();
      expect(await undo(c, removed)).toBe("aceito");
      expect((await state()).do_custo).toBe("Material");
    });
  });

  it("conexão de leitura não mexe em categoria de custo", async () => {
    await scenario(async (c) => {
      const project = await newProject(c);
      await asAi(c, READER);
      expect(
        await refused(
          c,
          `insert into project_cost_categories (workspace_id, project_id, name)
           values ($1, $2, 'Extra')`,
          [workspaceId, project]
        )
      ).not.toBe("aceito");
    });
  });

  it("edita projeto e etapa, remove a etapa e desfaz", async () => {
    await scenario(async (c) => {
      const project = await newProject(c);
      const stage = (
        await one(
          c,
          `insert into project_stages (workspace_id, project_id, name)
           values ($1, $2, 'Fundação') returning id`,
          [workspaceId, project]
        )
      ).id;
      const action = await aiDoes(c, async () => {
        await c.query(
          `update business_projects set name = 'Sobrado', budget = 10
            where id = $1`,
          [project]
        );
        await c.query(`delete from project_stages where id = $1`, [stage]);
      });
      expect(await undo(c, action)).toBe("aceito");
      expect(
        await one(
          c,
          `select p.name, p.budget, s.name as etapa
             from business_projects p
             join project_stages s on s.project_id = p.id
            where p.id = $1`,
          [project]
        )
      ).toEqual({ name: "Casa", budget: null, etapa: "Fundação" });
    });
  });

  it("transfere entre contas sem virar receita nem despesa, e desfaz", async () => {
    await scenario(async (c) => {
      const from = await newAccount(c, "Corrente");
      const to = await newAccount(c, "Poupança");
      const action = await aiDoes(c, () => transfer(c, from, to));
      expect(await balance(c, from)).toBe("300.00");
      expect(await balance(c, to)).toBe("700.00");
      const summary = await one(
        c,
        `select net_income_actual, outflows_actual, free_cash
           from dashboard_summary($1, '2027-03-01', '2027-03-31')`,
        [workspaceId]
      );
      expect(Object.values(summary).map(Number)).toEqual([0, 0, 0]);
      expect(await undo(c, action)).toBe("aceito");
      expect(await balance(c, from)).toBe("500.00");
      expect(await balance(c, to)).toBe("500.00");
    });
  });

  it("não desfaz a conta criada que já recebeu uma transferência", async () => {
    await scenario(async (c) => {
      const from = await newAccount(c, "Corrente");
      let to = "";
      const action = await aiDoes(c, async () => {
        to = await newAccount(c, "Nova");
      });
      await transfer(c, from, to);
      expect(await undo(c, action)).toMatch(/changed_since/);
    });
  });

  it("conexão de leitura vê os convites; assistente não vê", async () => {
    const [assistantId] = await createUser("convidada-f21@teste.com");
    await scenario(async (c) => {
      await c.query(
        `insert into workspace_invitations
           (workspace_id, email, token_hash, invited_by, expires_at)
         values ($1, 'bia@teste.com', 'hash-f21', $2, now() + interval '7 days')`,
        [workspaceId, userId]
      );
      await c.query("reset role");
      await c.query(
        `insert into workspace_members (workspace_id, user_id, role)
         values ($1, $2, 'assistant')`,
        [workspaceId, assistantId]
      );
      await c.query("set local role authenticated");
      const count = async () =>
        (
          await one(
            c,
            `select count(*)::int as n from workspace_invitations
              where workspace_id = $1`,
            [workspaceId]
          )
        ).n;
      await asAi(c, READER);
      expect(await count()).toBe(1);
      await asPerson(c, assistantId);
      expect(await count()).toBe(0);
    });
  });

  it("define, muda e remove o limite de uma categoria, desfazendo cada passo", async () => {
    await scenario(async (c) => {
      const limit = async () =>
        (
          await one(
            c,
            `select monthly_limit from category_limits
              where category_id = $1`,
            [categoryId]
          )
        )?.monthly_limit ?? null;
      const set = await aiDoes(c, () =>
        c.query(
          `insert into category_limits (workspace_id, category_id,
             monthly_limit, valid_from, created_by)
           values ($1, $2, 300, '2027-03-01', $3)`,
          [workspaceId, categoryId, userId]
        )
      );
      const changed = await aiDoes(c, () =>
        c.query(
          `update category_limits set monthly_limit = 400
            where category_id = $1`,
          [categoryId]
        )
      );
      const removed = await aiDoes(c, () =>
        c.query(`delete from category_limits where category_id = $1`, [
          categoryId,
        ])
      );
      expect(await limit()).toBeNull();
      expect(await undo(c, removed)).toBe("aceito");
      expect(await limit()).toBe("400.00");
      expect(await undo(c, changed)).toBe("aceito");
      expect(await limit()).toBe("300.00");
      expect(await undo(c, set)).toBe("aceito");
      expect(await limit()).toBeNull();
    });
  });
});

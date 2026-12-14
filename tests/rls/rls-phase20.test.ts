import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

// Migration 0028: a IA faz o que a pessoa faz no site (cadastros, patrimônio,
// metas, projetos, membros e dados de pagamento), e tudo pode ser desfeito.

const databaseUrl = process.env.RLS_TEST_DATABASE_URL;
const pool = databaseUrl ? new Pool({ connectionString: databaseUrl }) : null;

const CLIENT = "client-f20";
const READER = "client-f20-leitura";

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

const seal = (c: PoolClient, action: string) =>
  c.query(`select seal_ai_action($1, 'teste')`, [action]);

// Uma ação completa da IA, depois volta a agir a pessoa.
async function aiDoes(c: PoolClient, fn: () => Promise<unknown>) {
  const action = await asAi(c);
  await fn();
  await seal(c, action);
  await asPerson(c);
  return action;
}

const newInvestment = (c: PoolClient, name = "Tesouro") =>
  one(
    c,
    `insert into investments (workspace_id, investment_group, name,
       initial_amount, current_balance, created_by)
     values ($1, 'long_term', $2, 100, 100, $3) returning id`,
    [workspaceId, name, userId]
  );

const contribute = (c: PoolClient, investment: string, value: number) =>
  c.query(
    `insert into transactions (workspace_id, nature, description,
       investment_id, planned_amount, actual_amount, competence_month,
       due_date, realized_date, status, created_by)
     values ($1, 'investment_contribution', 'Aporte', $2, $3, $3,
       '2027-03-01', '2027-03-10', '2027-03-10', 'realized', $4)`,
    [workspaceId, investment, value, userId]
  );

describe.skipIf(!databaseUrl)("Acesso completo da IA", () => {
  beforeAll(async () => {
    [userId, workspaceId] = await createUser("owner-f20@teste.com");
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

  it("cadastra conta, categoria, cartão e meta, e desfaz tudo", async () => {
    await scenario(async (c) => {
      const action = await aiDoes(c, async () => {
        await c.query(
          `insert into financial_accounts (workspace_id, name, type, created_by)
           values ($1, 'Conta IA', 'checking', $2)`,
          [workspaceId, userId]
        );
        await c.query(
          `insert into categories (workspace_id, name, kind)
           values ($1, 'Categoria IA', 'expense')`,
          [workspaceId]
        );
        await c.query(
          `insert into payment_methods (workspace_id, label, kind, institution,
             closing_day, due_day)
           values ($1, 'Cartão IA', 'credit', 'Banco', 1, 10)`,
          [workspaceId]
        );
        await c.query(
          `insert into goals (workspace_id, name, type, target_value,
             start_date, end_date, created_by)
           values ($1, 'Meta IA', 'reserve', 100, '2027-01-01', '2027-12-31',
             $2)`,
          [workspaceId, userId]
        );
      });
      expect(await undo(c, action)).toBe("aceito");
      const left = await one(
        c,
        `select
           (select count(*) from financial_accounts where name = 'Conta IA')::int
             as contas,
           (select count(*) from categories where name = 'Categoria IA')::int
             as categorias,
           (select count(*) from payment_methods where label = 'Cartão IA')::int
             as cartoes,
           (select count(*) from goals
             where name = 'Meta IA' and archived_at is null)::int as metas`
      );
      expect(left).toEqual({
        contas: 0,
        categorias: 0,
        cartoes: 0,
        metas: 0,
      });
    });
  });

  it("desfaz a exclusão definitiva de uma categoria", async () => {
    await scenario(async (c) => {
      const category = await one(
        c,
        `insert into categories (workspace_id, name, kind)
         values ($1, 'Sem uso', 'expense') returning id`,
        [workspaceId]
      );
      await c.query(
        `insert into subcategories (workspace_id, category_id, name)
         values ($1, $2, 'Filha')`,
        [workspaceId, category.id]
      );
      const action = await aiDoes(c, () =>
        c.query(`select delete_category($1)`, [category.id])
      );
      expect(await undo(c, action)).toBe("aceito");
      expect(
        await one(
          c,
          `select count(*)::int as n from subcategories where category_id = $1`,
          [category.id]
        )
      ).toEqual({ n: 1 });
    });
  });

  it("não desfaz um cadastro que já foi usado", async () => {
    await scenario(async (c) => {
      let investment = "";
      const action = await aiDoes(c, async () => {
        investment = (await newInvestment(c)).id;
      });
      await contribute(c, investment, 50);
      expect(await undo(c, action)).toMatch(/changed_since/);
    });
  });

  it("um aporte posterior não impede desfazer a edição do investimento", async () => {
    await scenario(async (c) => {
      const investment = (await newInvestment(c)).id;
      const action = await aiDoes(c, () =>
        c.query(`update investments set name = 'Novo nome' where id = $1`, [
          investment,
        ])
      );
      await contribute(c, investment, 50);
      expect(await undo(c, action)).toBe("aceito");
      expect(
        await one(
          c,
          `select name, current_balance from investments where id = $1`,
          [investment]
        )
      ).toEqual({ name: "Tesouro", current_balance: "150.00" });
    });
  });

  it("desfaz o ajuste de saldo de um investimento", async () => {
    await scenario(async (c) => {
      const investment = (await newInvestment(c)).id;
      const action = await aiDoes(c, () =>
        c.query(`select set_investment_balance($1, 500)`, [investment])
      );
      expect(await undo(c, action)).toBe("aceito");
      expect(
        await one(c, `select current_balance from investments where id = $1`, [
          investment,
        ])
      ).toEqual({ current_balance: "100.00" });
    });
  });

  it("cadastra uma dívida com parcelas e desfaz", async () => {
    await scenario(async (c) => {
      let debt = "";
      const action = await aiDoes(c, async () => {
        debt = (
          await one(
            c,
            `insert into liabilities (workspace_id, name,
               purpose_classification, original_amount, current_balance,
               installment_count, installment_amount, created_by)
             values ($1, 'Terreno', 'commercial_project', 1000, 1000, 10, 100,
               $2) returning id`,
            [workspaceId, userId]
          )
        ).id;
        const series = await one(
          c,
          `insert into transaction_series (workspace_id, kind, nature,
             description, frequency, total_amount, installment_count,
             first_due_date, purpose_classification, liability_id, created_by)
           values ($1, 'installment', 'debt_payment', 'Parcela', 'monthly',
             1000, 10, '2027-01-10', 'commercial_project', $2, $3)
           returning id`,
          [workspaceId, debt, userId]
        );
        await c.query(`select generate_series_transactions($1, '2027-12-31')`, [
          series.id,
        ]);
      });
      expect(await undo(c, action)).toBe("aceito");
      expect(
        await one(
          c,
          `select
             (select count(*) from liabilities
               where id = $1 and deleted_at is null)::int as dividas,
             (select count(*) from transactions
               where liability_id = $1 and deleted_at is null)::int
               as parcelas`,
          [debt]
        )
      ).toEqual({ dividas: 0, parcelas: 0 });
    });
  });

  // Dívida de 10 parcelas com a primeira já paga, cadastrada pela pessoa.
  async function newDebt(c: PoolClient, { paid = true } = {}) {
    const debt = (
      await one(
        c,
        `insert into liabilities (workspace_id, name, purpose_classification,
           original_amount, current_balance, installment_count,
           installment_amount, created_by)
         values ($1, 'Lote 02', 'commercial_project', 1000, 1000, 10, 100, $2)
         returning id`,
        [workspaceId, userId]
      )
    ).id;
    const series = await one(
      c,
      `insert into transaction_series (workspace_id, kind, nature, description,
         frequency, total_amount, installment_count, first_due_date,
         purpose_classification, liability_id, created_by)
       values ($1, 'installment', 'debt_payment', 'Parcela', 'monthly', 1000,
         10, '2027-01-10', 'commercial_project', $2, $3)
       returning id`,
      [workspaceId, debt, userId]
    );
    await c.query(`select generate_series_transactions($1, '2027-12-31')`, [
      series.id,
    ]);
    if (paid) {
      await c.query(
        `update transactions set status = 'realized', actual_amount = 100,
         realized_date = due_date
        where liability_id = $1 and installment_number = 1`,
        [debt]
      );
    }
    return debt as string;
  }

  const debtState = (c: PoolClient, debt: string) =>
    one(
      c,
      `select
         (select count(*) from liabilities where id = $1)::int as dividas,
         (select count(*) from transactions
           where liability_id = $1 and deleted_at is null)::int as parcelas`,
      [debt]
    );

  it("exclui uma dívida, mantém o que foi pago e desfaz", async () => {
    await scenario(async (c) => {
      const debt = await newDebt(c);
      const action = await aiDoes(c, () =>
        c.query(`select soft_delete_liability($1)`, [debt])
      );
      expect(await debtState(c, debt)).toEqual({ dividas: 0, parcelas: 1 });
      expect(await undo(c, action)).toBe("aceito");
      expect(await debtState(c, debt)).toEqual({ dividas: 1, parcelas: 10 });
    });
  });

  it("não deixa excluir dívida sem permissão nem em conexão de leitura", async () => {
    const [assistantId] = await createUser("assistant2-f20@teste.com");
    await scenario(async (c) => {
      const debt = await newDebt(c);
      await c.query("reset role");
      await c.query(
        `insert into workspace_members (workspace_id, user_id, role)
         values ($1, $2, 'assistant')`,
        [workspaceId, assistantId]
      );
      await c.query("set local role authenticated");
      const sql = `select soft_delete_liability($1)`;
      await asPerson(c, assistantId);
      expect(await refused(c, sql, [debt])).toMatch(/not_authorized/);
      await asAi(c, READER);
      expect(await refused(c, sql, [debt])).toMatch(/not_authorized/);
    });
  });

  it("nenhuma função de excluir ou refazer é barrada para a IA", async () => {
    await scenario(async (c) => {
      const investment = (await newInvestment(c)).id;
      const account = (
        await one(
          c,
          `insert into financial_accounts (workspace_id, name, type, created_by)
           values ($1, 'Velha', 'checking', $2) returning id`,
          [workspaceId, userId]
        )
      ).id;
      const project = (
        await one(
          c,
          `insert into business_projects (workspace_id, name, type, created_by)
           values ($1, 'Antigo', 'construction_for_sale', $2) returning id`,
          [workspaceId, userId]
        )
      ).id;
      const earning = (
        await one(
          c,
          `insert into investment_yields (workspace_id, investment_id,
             competence_month, amount, created_by)
           values ($1, $2, '2027-03-01', 5, $3) returning id`,
          [workspaceId, investment, userId]
        )
      ).id;
      await c.query(`select create_net_worth_snapshot($1, '2027-04-30')`, [
        workspaceId,
      ]);
      const snapshot = (
        await one(
          c,
          `select id from net_worth_snapshots
            where workspace_id = $1 and snapshot_date = '2027-04-30'`,
          [workspaceId]
        )
      ).id;
      const bill = async () =>
        (
          await one(
            c,
            `insert into transactions (workspace_id, nature, description,
               category_id, planned_amount, competence_month, due_date, status,
               created_by)
             values ($1, 'consumer_expense', 'Água', $2, 10, '2027-03-01',
               '2027-03-15', 'planned', $3) returning id`,
            [workspaceId, categoryId, userId]
          )
        ).id;
      const single = await bill();
      const another = await bill();
      const debt = await newDebt(c, { paid: false });
      const series = await one(
        c,
        `select series_id as id from transactions
          where liability_id = $1 limit 1`,
        [debt]
      );

      await asAi(c);
      const calls: [string, unknown[]][] = [
        [`select soft_delete_account($1)`, [account]],
        [`select soft_delete_yield($1)`, [earning]],
        [`select soft_delete_investment($1)`, [investment]],
        [`select soft_delete_project($1)`, [project]],
        [`select delete_net_worth_snapshot($1)`, [snapshot]],
        [`select soft_delete_transaction($1)`, [single]],
        [`select soft_delete_series_from($1)`, [another]],
        [`select remove_series_for_rebuild($1)`, [series.id]],
        [`select recompute_alerts($1)`, [workspaceId]],
      ];
      for (const [sql, params] of calls) {
        expect([sql, await refused(c, sql, params)]).toEqual([sql, "aceito"]);
      }
    });
  });

  it("desfaz a avaliação e a venda de um bem", async () => {
    await scenario(async (c) => {
      const asset = await one(
        c,
        `insert into assets (workspace_id, name, type, purchase_value,
           current_value, created_by)
         values ($1, 'Lote', 'land', 1000, 1000, $2) returning id`,
        [workspaceId, userId]
      );
      const state = () =>
        one(c, `select current_value, status from assets where id = $1`, [
          asset.id,
        ]);
      const original = await state();

      const valuation = await aiDoes(c, () =>
        c.query(
          `insert into asset_valuations (workspace_id, asset_id, event_type,
             value, event_date, created_by)
           values ($1, $2, 'appraisal', 2000, '2099-01-01', $3)`,
          [workspaceId, asset.id, userId]
        )
      );
      expect((await state()).current_value).toBe("2000.00");
      expect(await undo(c, valuation)).toBe("aceito");
      expect(await state()).toEqual(original);

      const sale = await aiDoes(c, () =>
        c.query(`select sell_asset($1, 1500, '2027-03-01')`, [asset.id])
      );
      expect(await undo(c, sale)).toBe("aceito");
      expect(await state()).toEqual(original);
    });
  });

  it("cria um projeto, tira a foto do patrimônio e desfaz", async () => {
    await scenario(async (c) => {
      const action = await aiDoes(c, async () => {
        const project = await one(
          c,
          `insert into business_projects (workspace_id, name, type, created_by)
           values ($1, 'Obra', 'construction_for_sale', $2) returning id`,
          [workspaceId, userId]
        );
        await c.query(
          `insert into project_stages (workspace_id, project_id, name)
           values ($1, $2, 'Fundação')`,
          [workspaceId, project.id]
        );
        await c.query(`select create_net_worth_snapshot($1, '2027-03-31')`, [
          workspaceId,
        ]);
        // De novo no mesmo dia: atualiza, não cria outra.
        await c.query(`select create_net_worth_snapshot($1, '2027-03-31')`, [
          workspaceId,
        ]);
      });
      expect(await undo(c, action)).toBe("aceito");
    });
  });

  it("muda nomes e a reserva, e desfaz", async () => {
    await scenario(async (c) => {
      const read = () =>
        one(
          c,
          `select w.name as espaco, p.full_name as pessoa,
                  s.reserve_target_months as meses
             from workspaces w
             join workspace_settings s on s.workspace_id = w.id
             join profiles p on p.id = w.owner_id
            where w.id = $1`,
          [workspaceId]
        );
      const original = await read();
      const action = await aiDoes(c, async () => {
        await c.query(`update workspaces set name = 'Casa' where id = $1`, [
          workspaceId,
        ]);
        await c.query(`update profiles set full_name = 'Ana' where id = $1`, [
          userId,
        ]);
        await c.query(
          `update workspace_settings set reserve_target_months = 9
            where workspace_id = $1`,
          [workspaceId]
        );
      });
      expect(await read()).toEqual({
        espaco: "Casa",
        pessoa: "Ana",
        meses: 9,
      });
      expect(await undo(c, action)).toBe("aceito");
      expect(await read()).toEqual(original);
    });
  });

  it("convida e remove membros, e desfaz", async () => {
    const [memberId] = await createUser("member-f20@teste.com");
    await scenario(async (c) => {
      await c.query("reset role");
      const member = await one(
        c,
        `insert into workspace_members (workspace_id, user_id, role)
         values ($1, $2, 'assistant') returning id`,
        [workspaceId, memberId]
      );
      await c.query("set local role authenticated");
      await asPerson(c);
      const action = await aiDoes(c, async () => {
        await c.query(
          `insert into workspace_invitations (workspace_id, email, token_hash,
             expires_at, invited_by)
           values ($1, 'x@teste.com', 'hash-f20', now() + interval '7 days',
             $2)`,
          [workspaceId, userId]
        );
        await c.query(
          `update workspace_members set status = 'revoked' where id = $1`,
          [member.id]
        );
      });
      expect(await undo(c, action)).toBe("aceito");
      expect(
        await one(c, `select status from workspace_members where id = $1`, [
          member.id,
        ])
      ).toEqual({ status: "active" });
      expect(
        await one(
          c,
          `select status from workspace_invitations
            where token_hash = 'hash-f20'`
        )
      ).toEqual({ status: "revoked" });
    });
  });

  it("vê os dados de pagamento, mesmo somente lendo", async () => {
    await scenario(async (c) => {
      const instruction = await one(
        c,
        `insert into payment_instructions (workspace_id, method, pix_key,
           created_by)
         values ($1, 'pix', 'minha-chave', $2) returning id`,
        [workspaceId, userId]
      );
      await asAi(c, READER);
      expect(
        await one(c, `select pix_key from reveal_payment_instruction($1)`, [
          instruction.id,
        ])
      ).toEqual({ pix_key: "minha-chave" });
      // Somente leitura continua sem gravar nada.
      expect(
        await refused(
          c,
          `insert into categories (workspace_id, name, kind)
           values ($1, 'Não', 'expense')`,
          [workspaceId]
        )
      ).not.toBe("aceito");
      // A consulta fica na auditoria, que a IA não lê.
      await asPerson(c);
      expect(
        await one(
          c,
          `select count(*)::int as n from audit_logs
            where action = 'payment_instruction.revealed'`
        )
      ).toEqual({ n: 1 });
    });
  });

  it("assistente sem permissão não ganha nada usando a IA", async () => {
    const [assistantId] = await createUser("assistant-f20@teste.com");
    await scenario(async (c) => {
      await c.query("reset role");
      await c.query(
        `insert into workspace_members (workspace_id, user_id, role)
         values ($1, $2, 'assistant')`,
        [workspaceId, assistantId]
      );
      await c.query(
        `insert into ai_connections
           (user_id, workspace_id, client_id, client_name)
         values ($1, $2, 'client-f20-assistente', 'Claude')`,
        [assistantId, workspaceId]
      );
      await c.query("set local role authenticated");
      await asAi(c, "client-f20-assistente", assistantId);
      for (const sql of [
        `update workspaces set name = 'x'`,
        `update workspace_members set permissions = '{"delete_transactions":true}'`,
        `update categories set name = 'x'`,
      ]) {
        expect(await refused(c, sql)).not.toBe("aceito");
      }
      expect(
        await refused(
          c,
          `insert into workspace_invitations (workspace_id, email, token_hash,
             expires_at, invited_by)
           values ($1, 'y@teste.com', 'hash-a', now(), $2)`,
          [workspaceId, assistantId]
        )
      ).not.toBe("aceito");
    });
  });

  it("toda tabela que a IA grava entra no histórico", async () => {
    const { rows } = await pool!.query(
      `select c.relname
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r'
          and c.relname = any (regexp_split_to_array(
            (select substring(prosrc from 'all \\(array\\[([^\\]]*)\\]')
               from pg_proc where proname = 'guard_ai_write'), '[^a-z_]+'))
          and c.relname not in ('audit_logs', 'alerts')
          and not exists (
            select 1 from pg_trigger t
             where t.tgrelid = c.oid and t.tgname = 'ab_journal_ai_change')`
    );
    expect(rows).toEqual([]);
    const { rows: recorded } = await pool!.query(
      `select count(*)::int as n from pg_trigger
        where tgname = 'ab_journal_ai_change'`
    );
    expect(recorded[0].n).toBeGreaterThanOrEqual(23);
  });

  it("a despesa continua sendo lançada e desfeita", async () => {
    await scenario(async (c) => {
      const action = await aiDoes(c, () =>
        c.query(
          `insert into transactions (workspace_id, nature, description,
             category_id, planned_amount, competence_month, due_date, status,
             created_by)
           values ($1, 'consumer_expense', 'Luz', $2, 10, '2027-03-01',
             '2027-03-15', 'planned', $3)`,
          [workspaceId, categoryId, userId]
        )
      );
      expect(await undo(c, action)).toBe("aceito");
    });
  });
});

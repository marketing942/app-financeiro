-- Audit fixes (2026-12): workspace isolation, read-only views, anonymous
-- execution, hidden paid money, upcoming payments, alerts, series dates,
-- orphan schedules and the app time zone.

-- ── 1. A row may only reference parents of its own workspace ─────────────
-- Insert policies checked only the row's workspace_id, so a logged-in user
-- could point an installment, valuation or yield at someone else's record and
-- the definer triggers would change it. Arguments: (column, parent table)*.
create function app.assert_same_workspace()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  i int := 0;
  col text;
  val text;
  ok boolean;
begin
  while i < tg_nargs loop
    col := tg_argv[i];
    val := to_jsonb(new) ->> col;
    if val is not null
       and (tg_op = 'INSERT' or val is distinct from (to_jsonb(old) ->> col))
    then
      execute format(
        'select exists (select 1 from public.%I where id = $1 and workspace_id = $2)',
        tg_argv[i + 1]
      ) into ok using val::uuid, new.workspace_id;
      if not ok then
        raise exception '% must belong to the same workspace', col;
      end if;
    end if;
    i := i + 2;
  end loop;
  return new;
end;
$$;

create trigger same_workspace before insert or update on transactions
  for each row execute function app.assert_same_workspace(
    'account_id', 'financial_accounts',
    'counter_account_id', 'financial_accounts',
    'payment_instruction_id', 'payment_instructions',
    'series_id', 'transaction_series',
    'liability_id', 'liabilities',
    'investment_id', 'investments',
    'asset_id', 'assets',
    'project_id', 'business_projects',
    'project_cost_category_id', 'project_cost_categories');
create trigger same_workspace before insert or update on transaction_series
  for each row execute function app.assert_same_workspace(
    'account_id', 'financial_accounts',
    'category_id', 'categories',
    'payment_method_id', 'payment_methods',
    'payment_instruction_id', 'payment_instructions',
    'investment_id', 'investments',
    'liability_id', 'liabilities');
create trigger same_workspace before insert or update on transaction_installments
  for each row execute function app.assert_same_workspace(
    'transaction_id', 'transactions',
    'account_id', 'financial_accounts');
create trigger same_workspace before insert or update on asset_valuations
  for each row execute function app.assert_same_workspace(
    'asset_id', 'assets');
create trigger same_workspace before insert or update on investment_yields
  for each row execute function app.assert_same_workspace(
    'investment_id', 'investments');
create trigger same_workspace before insert or update on investment_contributions
  for each row execute function app.assert_same_workspace(
    'investment_id', 'investments',
    'transaction_id', 'transactions');
create trigger same_workspace before insert or update on liability_payments
  for each row execute function app.assert_same_workspace(
    'liability_id', 'liabilities',
    'transaction_id', 'transactions');
create trigger same_workspace before insert or update on assets
  for each row execute function app.assert_same_workspace(
    'liability_id', 'liabilities',
    'project_id', 'business_projects',
    'sale_account_id', 'financial_accounts');
create trigger same_workspace before insert or update on liabilities
  for each row execute function app.assert_same_workspace(
    'asset_id', 'assets',
    'project_id', 'business_projects',
    'payment_instruction_id', 'payment_instructions');
create trigger same_workspace before insert or update on investments
  for each row execute function app.assert_same_workspace(
    'account_id', 'financial_accounts',
    'asset_id', 'assets');
create trigger same_workspace before insert or update on project_stages
  for each row execute function app.assert_same_workspace(
    'project_id', 'business_projects');
create trigger same_workspace before insert or update on project_cost_categories
  for each row execute function app.assert_same_workspace(
    'project_id', 'business_projects');
create trigger same_workspace before insert or update on project_documents
  for each row execute function app.assert_same_workspace(
    'project_id', 'business_projects');
create trigger same_workspace before insert or update on project_members
  for each row execute function app.assert_same_workspace(
    'project_id', 'business_projects');

-- ── 2. The definer views are read-only ───────────────────────────────────
-- Supabase grants ALL on new views by default, which made them writable and
-- bypassed RLS on the underlying tables.
revoke insert, update, delete, truncate, references, trigger
  on account_balances, payment_instructions_masked from anon, authenticated;
revoke select on account_balances, payment_instructions_masked from anon;

-- ── 3. No anonymous execution of definer functions ───────────────────────
revoke execute on function public.generate_series_transactions(uuid, date)
  from public, anon;
revoke execute on function public.create_net_worth_snapshot(uuid, date)
  from public, anon;
revoke execute on function public.remove_series_for_rebuild(uuid, boolean)
  from public, anon;
grant execute on function public.generate_series_transactions(uuid, date)
  to authenticated, service_role;
grant execute on function public.create_net_worth_snapshot(uuid, date)
  to authenticated, service_role;
grant execute on function public.remove_series_for_rebuild(uuid, boolean)
  to authenticated;

-- ── 4. Paid money is never hidden by "canceled" / "no demand" ────────────
create function app.block_closing_paid()
returns trigger
language plpgsql
as $$
begin
  raise exception 'has_payments';
end;
$$;

-- Rows already hidden become settled with what was actually paid.
update transactions set status = 'realized'
 where status in ('canceled', 'no_demand')
   and actual_amount > 0
   and deleted_at is null;

create trigger zz_block_closing_paid
  before insert or update of status on transactions
  for each row
  when (new.status in ('canceled', 'no_demand') and new.actual_amount > 0)
  execute function app.block_closing_paid();

-- ── 5. A due date moved forward leaves "overdue" ─────────────────────────
create function app.clear_overdue()
returns trigger
language plpgsql
as $$
begin
  if new.due_date >= (now() at time zone 'America/Recife')::date then
    new.status := 'planned';
  end if;
  return new;
end;
$$;

create trigger clear_overdue
  before update of due_date on transactions
  for each row
  when (new.status = 'overdue' and new.due_date is distinct from old.due_date)
  execute function app.clear_overdue();

update transactions set status = 'planned'
 where status = 'overdue'
   and due_date >= (now() at time zone 'America/Recife')::date
   and deleted_at is null;

-- ── 6. Upcoming payments: money going out, amount still owed ─────────────
-- Expected income showed up as a bill and partially paid bills disappeared.
create or replace function public.upcoming_payments(
  p_workspace uuid,
  p_days int default 30
)
returns table (
  transaction_id uuid,
  description text,
  nature transaction_nature,
  category_name text,
  due_date date,
  amount numeric(14,2),
  status transaction_status
)
language sql stable
as $$
  select t.id, t.description, t.nature, c.name,
         t.due_date,
         greatest(coalesce(t.planned_amount, 0) - coalesce(t.actual_amount, 0), 0)::numeric(14,2),
         t.status
    from transactions t
    left join categories c on c.id = t.category_id
   where t.workspace_id = p_workspace
     and app.is_member(t.workspace_id)
     and t.deleted_at is null
     and t.nature in ('consumer_expense', 'consumer_financing', 'debt_payment',
                      'investment_contribution', 'project_cost', 'asset_acquisition')
     and t.status in ('planned', 'pending', 'overdue', 'partially_realized')
     and t.due_date is not null
     and t.due_date <= current_date + p_days
   order by t.due_date
   limit 100;
$$;

-- ── 7. Alerts ────────────────────────────────────────────────────────────
create or replace function public.recompute_alerts(
  p_workspace uuid,
  p_from date default date_trunc('month', current_date)::date,
  p_to date default current_date
)
returns int
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  month_ref date := date_trunc('month', p_from)::date;
  total int;
  s record;
  r record;
  reserve record;
begin
  if not app.is_member(p_workspace) then
    raise exception 'not_authorized';
  end if;

  drop table if exists _new_alerts;
  create temp table _new_alerts (
    rule_key text,
    severity alert_severity,
    title text,
    body text,
    amount numeric(14,2),
    reference_date date,
    action_url text,
    entity_type text,
    entity_id uuid
  ) on commit drop;

  select * into s from dashboard_summary(p_workspace, p_from, p_to);

  -- Saídas acima da receita (caixa livre negativo).
  if s.free_cash < 0 then
    insert into _new_alerts values ('negative_free_cash', 'critical',
      'Saídas acima da receita',
      'O caixa livre do período está negativo: as saídas realizadas superam a receita líquida.',
      s.free_cash, month_ref, '/relatorios', null, null);
  end if;

  -- Receita líquida abaixo do previsto (avaliada após o fim do período).
  if current_date > p_to and s.net_income_actual < s.net_income_planned then
    insert into _new_alerts values ('net_income_below_planned', 'attention',
      'Receita abaixo do previsto',
      'A receita líquida realizada ficou abaixo da prevista no período.',
      s.net_income_planned - s.net_income_actual, month_ref,
      '/receitas', null, null);
  end if;

  -- Regra 50/20/30 — igualdade exata está DENTRO; só ACIMA dispara.
  select * into r from rule_50_20_30(p_workspace, p_from, p_to);
  if r.net_income > 0 then
    if r.pct_expenses > 50 then
      insert into _new_alerts values ('expenses_above_50', 'critical',
        'Despesas acima de 50% da renda',
        format('Despesas de consumo em %s%% da renda líquida (limite: 50%%).', r.pct_expenses),
        r.expenses, month_ref, '/despesas', null, null);
    end if;
    if r.pct_financing > 20 then
      insert into _new_alerts values ('financing_above_20', 'critical',
        'Financiamentos acima de 20% da renda',
        format('Financiamentos e dívidas de consumo próprio em %s%% (limite: 20%%).', r.pct_financing),
        r.financing, month_ref, '/financiamentos', null, null);
    end if;
    if r.pct_investments < 30 then
      insert into _new_alerts values ('investments_below_30', 'attention',
        'Aportes abaixo de 30% da renda',
        format('Aportes em %s%% da renda líquida (mínimo: 30%%).', r.pct_investments),
        r.investments, month_ref, '/investimentos', null, null);
    end if;
  end if;

  -- Limites por categoria: 80% (atenção), exatamente 100% = atingido,
  -- SOMENTE acima de 100% = ultrapassado.
  insert into _new_alerts
  select case
           when spend.actual_total > cl.monthly_limit then 'category_limit_exceeded'
           when spend.actual_total = cl.monthly_limit then 'category_limit_reached'
           else 'category_limit_80'
         end,
         case
           when spend.actual_total > cl.monthly_limit then 'critical'::alert_severity
           else 'attention'::alert_severity
         end,
         case
           when spend.actual_total > cl.monthly_limit
             then format('Limite de "%s" ultrapassado', spend.category_name)
           when spend.actual_total = cl.monthly_limit
             then format('Limite de "%s" atingido', spend.category_name)
           else format('Categoria "%s" em %s%% do limite', spend.category_name,
                       round(spend.actual_total / cl.monthly_limit * 100))
         end,
         format('Gasto de %s de um limite mensal de %s.',
                spend.actual_total, cl.monthly_limit),
         spend.actual_total, month_ref, '/despesas', 'category', cl.category_id
    from category_spend(p_workspace, p_from, p_to) spend
    -- Um limite por categoria (o mais novo): dois ativos derrubavam o upsert.
    join (
      select distinct on (l.category_id) l.category_id, l.monthly_limit
        from category_limits l
       where l.workspace_id = p_workspace
         and l.active
         and l.subcategory_id is null
         and l.monthly_limit is not null
         and l.valid_from <= p_to
         and (l.valid_until is null or l.valid_until >= p_from)
       order by l.category_id, l.valid_from desc
    ) cl on cl.category_id = spend.category_id
   where spend.actual_total >= cl.monthly_limit * 0.8;

  -- Vencimento próximo (7 dias) e atraso, por transação.
  insert into _new_alerts
  select case when up.status = 'overdue' or up.due_date < current_date
              then 'payment_overdue' else 'payment_due_soon' end,
         case when up.status = 'overdue' or up.due_date < current_date
              then 'critical'::alert_severity else 'info'::alert_severity end,
         case when up.status = 'overdue' or up.due_date < current_date
              then format('Em atraso: %s', up.description)
              else format('Vence em breve: %s', up.description) end,
         format('Vencimento em %s.', to_char(up.due_date, 'DD/MM/YYYY')),
         up.amount, up.due_date, '/despesas', 'transaction', up.transaction_id
    from upcoming_payments(p_workspace, 7) up;

  -- Aporte planejado vencido e não realizado.
  insert into _new_alerts
  select 'contribution_missed', 'attention',
         format('Aporte não realizado: %s', t.description),
         format('Aporte planejado para %s ainda não foi realizado.',
                to_char(t.due_date, 'DD/MM/YYYY')),
         t.planned_amount, t.due_date, '/investimentos', 'transaction', t.id
    from transactions t
   where t.workspace_id = p_workspace
     and t.deleted_at is null
     and t.nature = 'investment_contribution'
     and t.status in ('planned', 'pending', 'overdue')
     and t.due_date < current_date;

  -- Reserva de emergência abaixo do alvo × limiar de alerta.
  select * into reserve from emergency_reserve_summary(p_workspace);
  if reserve.effective_target is not null and reserve.effective_target > 0 then
    if reserve.current_balance < reserve.effective_target
       * coalesce((select ws.alert_threshold from workspace_settings ws
                    where ws.workspace_id = p_workspace), 80) / 100 then
      insert into _new_alerts values ('reserve_below_target', 'attention',
        'Reserva de emergência abaixo do alvo',
        format('Saldo de %s para um alvo de %s.',
               reserve.current_balance, reserve.effective_target),
        reserve.current_balance, month_ref, '/investimentos', null, null);
    end if;
  end if;

  -- Projetos: acima do orçamento (só ACIMA) e margem negativa.
  insert into _new_alerts
  select 'project_over_budget', 'critical',
         format('Projeto "%s" acima do orçamento', bp.name),
         format('Custo realizado de %s para um orçamento de %s.',
                pf.actual_cost, bp.budget),
         pf.actual_cost, month_ref, '/projetos', 'business_project', bp.id
    from project_financials(p_workspace) pf
    join business_projects bp on bp.id = pf.project_id
   where bp.budget is not null
     and pf.actual_cost > bp.budget;

  insert into _new_alerts
  select 'project_negative_margin', 'critical',
         format('Projeto "%s" com resultado negativo', bp.name),
         format('Resultado líquido de %s.', pf.net_result),
         pf.net_result, month_ref, '/projetos', 'business_project', bp.id
    from project_financials(p_workspace) pf
    join business_projects bp on bp.id = pf.project_id
   where pf.net_result < 0
     and pf.revenue_actual > 0;

  -- Metas: atrasadas (atenção), vencidas (crítico), concluídas (sucesso).
  insert into _new_alerts
  select case gp.status
           when 'behind' then 'goal_behind'
           when 'expired' then 'goal_expired'
           else 'goal_completed' end,
         case gp.status
           when 'behind' then 'attention'::alert_severity
           when 'expired' then 'critical'::alert_severity
           else 'success'::alert_severity end,
         case gp.status
           when 'behind' then format('Meta atrasada: %s', gp.name)
           when 'expired' then format('Meta vencida: %s', gp.name)
           else format('Meta concluída: %s 🎉', gp.name) end,
         format('Atual: %s · Esperado: %s · Alvo: %s.',
                gp.current_value, gp.expected_value, gp.target_value),
         gp.current_value, month_ref, '/planejamento', 'goal', gp.goal_id
    from goal_progress(p_workspace) gp
   where gp.status in ('behind', 'expired', 'completed');

  -- Contas a vencer sem instrução de pagamento cadastrada.
  insert into _new_alerts
  select 'payment_data_missing', 'info',
         format('Sem dados de pagamento: %s', t.description),
         'Conta próxima do vencimento sem instrução de pagamento cadastrada.',
         t.planned_amount, t.due_date, '/despesas', 'transaction', t.id
    from transactions t
   where t.workspace_id = p_workspace
     and t.deleted_at is null
     and t.nature in ('consumer_expense', 'consumer_financing', 'debt_payment')
     and t.status in ('planned', 'pending')
     and t.payment_instruction_id is null
     and t.payment_method_id is null -- cartão cadastrado já diz como pagar
     and t.due_date between current_date and current_date + 7;

  -- Upsert idempotente (preserva seen_at) + resolve o que sumiu.
  insert into alerts (workspace_id, rule_key, severity, title, body, amount,
    reference_date, action_url, entity_type, entity_id)
  select p_workspace, n.rule_key, n.severity, n.title, n.body, n.amount,
         n.reference_date, n.action_url, n.entity_type, n.entity_id
    from _new_alerts n
  on conflict (workspace_id, rule_key, entity_id, reference_date)
  do update set severity = excluded.severity,
                title = excluded.title,
                body = excluded.body,
                amount = excluded.amount,
                resolved_at = null;

  update alerts a
     set resolved_at = now()
   where a.workspace_id = p_workspace
     and a.resolved_at is null
     and a.rule_key <> 'nylo_insight'
     -- No mês corrente, tudo o que deixou de valer é resolvido (conta paga
     -- há 60 dias não fica "em atraso"); ao rever o passado, só aquele mês.
     and (month_ref = date_trunc('month', current_date)::date
          or a.reference_date = month_ref)
     and not exists (
       select 1 from _new_alerts n
        where n.rule_key = a.rule_key
          and n.entity_id is not distinct from a.entity_id
          and n.reference_date = a.reference_date);

  select count(*)::int into total from _new_alerts;
  return total;
end;
$$;

-- ── 8. Monthly series keep their day ─────────────────────────────────────
create or replace function public.generate_series_transactions(p_series_id uuid, p_until date)
returns int
language plpgsql security definer
set search_path = public
as $$
declare
  s transaction_series%rowtype;
  occurrence_date date;
  n int := 1;
  created int := 0;
  amount numeric(14,2);
  base numeric(14,2);
  remainder numeric(14,2);
begin
  select * into s from transaction_series where id = p_series_id;
  if not found or s.deleted_at is not null then
    return 0;
  end if;

  if auth.uid() is not null and not app.is_member(s.workspace_id) then
    raise exception 'not_authorized';
  end if;

  if s.kind = 'installment' then
    base := trunc(s.total_amount / s.installment_count, 2);
    remainder := s.total_amount - base * (s.installment_count - 1);
  end if;

  occurrence_date := s.first_due_date;
  while occurrence_date <= p_until loop
    exit when s.kind = 'installment' and n > s.installment_count;
    exit when s.end_date is not null and occurrence_date > s.end_date;

    if s.canceled_from_installment is null or n < s.canceled_from_installment then
      if s.kind = 'installment' then
        amount := case when n = s.installment_count then remainder else base end;
      else
        amount := s.planned_amount;
      end if;

      insert into transactions (
        workspace_id, nature, description, account_id, category_id,
        subcategory_id, income_class, purpose_classification,
        planned_amount, gross_amount_planned, tax_amount_planned,
        social_security_amount_planned, fee_amount_planned,
        commission_amount_planned, other_deductions_amount_planned,
        competence_month, due_date, status, series_id,
        installment_number, installment_count,
        payment_method_id, payment_instruction_id, investment_id, liability_id,
        origin, note, created_by
      ) values (
        s.workspace_id, s.nature, s.description, s.account_id, s.category_id,
        s.subcategory_id, s.income_class, s.purpose_classification,
        amount, s.gross_amount_planned, s.tax_amount_planned,
        s.social_security_amount_planned, s.fee_amount_planned,
        s.commission_amount_planned, s.other_deductions_amount_planned,
        date_trunc('month', occurrence_date)::date, occurrence_date,
        'planned', s.id,
        n, s.installment_count,
        s.payment_method_id, s.payment_instruction_id, s.investment_id, s.liability_id,
        'series', s.note, s.created_by
      )
      on conflict (series_id, installment_number)
        where series_id is not null
        do nothing;

      if found then
        created := created + 1;
      end if;
    end if;

    -- A partir da primeira data: somando mês a mês, o dia 31 virava 28.
    occurrence_date := (s.first_due_date
      + app.series_step(s.frequency, s.custom_interval_days) * n)::date;
    n := n + 1;
  end loop;

  return created;
end;
$$;

-- ── 9. Daily maintenance survives one bad workspace ──────────────────────
create or replace function public.run_daily_maintenance()
returns table (
  overdue_marked int,
  series_extended int,
  alerts_recomputed int,
  conversations_purged int
)
language plpgsql security definer
set search_path = public
as $$
declare
  ws record;
  s record;
  v_overdue int;
  v_series int := 0;
  v_alerts int := 0;
  v_purged int;
begin
  if auth.uid() is not null then
    raise exception 'not_authorized'; -- somente service_role/cron
  end if;

  v_overdue := mark_overdue_transactions();

  for s in select ts.id from transaction_series ts
            where ts.kind = 'recurring'
              and ts.deleted_at is null
              and (ts.end_date is null or ts.end_date >= current_date) loop
    -- Um dado ruim num espaço não pode parar a manutenção de todos.
    begin
      perform generate_series_transactions(
        s.id, (current_date + interval '12 months')::date);
      v_series := v_series + 1;
    exception when others then
      raise warning 'series % not extended: %', s.id, sqlerrm;
    end;
  end loop;

  for ws in select w.id, w.owner_id from workspaces w
             where w.deleted_at is null loop
    perform set_config('request.jwt.claims',
      json_build_object('sub', ws.owner_id)::text, true);
    begin
      v_alerts := v_alerts + recompute_alerts(ws.id);
    exception when others then
      raise warning 'alerts for workspace % failed: %', ws.id, sqlerrm;
    end;
  end loop;
  perform set_config('request.jwt.claims', '{}', true);

  v_purged := purge_expired_ai_conversations();

  return query select v_overdue, v_series, v_alerts, v_purged;
end;
$$;

-- ── 10. Deleting an investment or project ends its schedule ──────────────
create function app.end_schedule_on_delete()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  if tg_table_name = 'investments' then
    update transaction_series set deleted_at = now()
     where investment_id = new.id and deleted_at is null;
    update transactions set deleted_at = now()
     where investment_id = new.id and deleted_at is null
       and status in ('planned', 'pending', 'overdue');
  else
    update transactions set deleted_at = now()
     where project_id = new.id and deleted_at is null
       and status in ('planned', 'pending', 'overdue');
  end if;
  return new;
end;
$$;

create trigger end_schedule after update of deleted_at on investments
  for each row when (old.deleted_at is null and new.deleted_at is not null)
  execute function app.end_schedule_on_delete();
create trigger end_schedule after update of deleted_at on business_projects
  for each row when (old.deleted_at is null and new.deleted_at is not null)
  execute function app.end_schedule_on_delete();

-- Same clean-up for what was deleted before this migration.
update transaction_series s set deleted_at = now()
  from investments i
 where s.investment_id = i.id and i.deleted_at is not null and s.deleted_at is null;
update transactions t set deleted_at = now()
  from investments i
 where t.investment_id = i.id and i.deleted_at is not null and t.deleted_at is null
   and t.status in ('planned', 'pending', 'overdue');
update transactions t set deleted_at = now()
  from business_projects p
 where t.project_id = p.id and p.deleted_at is not null and t.deleted_at is null
   and t.status in ('planned', 'pending', 'overdue');

create or replace function public.investment_yield_total(
  p_workspace uuid, p_from date, p_to date
)
returns numeric(14,2)
language sql stable
as $$
  select coalesce(sum(y.amount), 0)::numeric(14,2)
    from investment_yields y
    join investments i on i.id = y.investment_id and i.deleted_at is null
   where y.workspace_id = p_workspace
     and y.deleted_at is null
     and app.is_member(p_workspace)
     and y.competence_month
           between date_trunc('month', p_from)::date
               and date_trunc('month', p_to)::date;
$$;

-- ── 11. A debt's purpose reaches its open installments (20% rule) ────────
create function app.sync_liability_purpose()
returns trigger
language plpgsql security definer
set search_path = public
as $$
begin
  update transaction_series set purpose_classification = new.purpose_classification
   where liability_id = new.id;
  update transactions set purpose_classification = new.purpose_classification
   where liability_id = new.id
     and status in ('planned', 'pending', 'overdue')
     and deleted_at is null;
  return new;
end;
$$;

create trigger sync_liability_purpose
  after update of purpose_classification on liabilities
  for each row
  when (old.purpose_classification is distinct from new.purpose_classification)
  execute function app.sync_liability_purpose();

-- ── 12. Nylo daily limit is per user, across workspaces ──────────────────
create or replace function public.nylo_rate_status(p_workspace uuid)
returns table (
  user_messages_today int,
  workspace_messages_month int,
  monthly_limit int
)
language sql stable security definer
set search_path = public
as $$
  select
    (select count(*)::int from ai_usage_logs u
      where u.user_id = auth.uid()
        and u.created_at >= date_trunc('day', now())),
    (select count(*)::int from ai_usage_logs u
      where u.workspace_id = p_workspace
        and u.created_at >= date_trunc('month', now())),
    (select ws.nylo_monthly_message_limit from workspace_settings ws
      where ws.workspace_id = p_workspace)
  where app.is_member(p_workspace);
$$;

-- ── 13. Acquisition goal without a chosen investment counts all of them ──
-- The form offers "empty = all", but it always showed zero.
create or replace function app.goal_current_value(g goals)
returns numeric(14,2)
language sql stable
as $$
  select case g.type
    when 'income' then (
      select coalesce(sum(coalesce(t.net_amount_actual, t.actual_amount)), 0)
        from transactions t
       where t.workspace_id = g.workspace_id
         and t.nature = 'income'
         and t.status in ('realized', 'partially_realized')
         and t.deleted_at is null
         and t.competence_month >= date_trunc('month', g.start_date)::date
         and t.competence_month <= g.end_date
         and (g.related_entity_type is distinct from 'category'
              or t.category_id = g.related_entity_id))
    when 'expense_limit' then (
      select coalesce(sum(t.actual_amount), 0)
        from transactions t
       where t.workspace_id = g.workspace_id
         and t.nature in ('consumer_expense', 'consumer_financing')
         and t.status in ('realized', 'partially_realized')
         and t.deleted_at is null
         and t.competence_month >= date_trunc('month', g.start_date)::date
         and t.competence_month <= g.end_date
         and (g.related_entity_type is distinct from 'category'
              or t.category_id = g.related_entity_id))
    when 'contribution' then (
      select coalesce(sum(t.actual_amount), 0)
        from transactions t
       where t.workspace_id = g.workspace_id
         and t.nature = 'investment_contribution'
         and t.status in ('realized', 'partially_realized')
         and t.deleted_at is null
         and t.competence_month >= date_trunc('month', g.start_date)::date
         and t.competence_month <= g.end_date
         and (g.related_entity_type is distinct from 'investment'
              or t.investment_id = g.related_entity_id))
    when 'reserve' then (
      select coalesce(sum(i.current_balance), 0)
        from investments i
       where i.workspace_id = g.workspace_id
         and i.deleted_at is null and i.archived_at is null
         and case
               when g.related_entity_type = 'investment'
                 then i.id = g.related_entity_id
               else i.investment_group = 'emergency_opportunity'
             end)
    when 'investment' then (
      select coalesce(sum(i.current_balance), 0)
        from investments i
       where i.workspace_id = g.workspace_id
         and i.deleted_at is null and i.archived_at is null
         and (g.related_entity_type is distinct from 'investment'
              or i.id = g.related_entity_id))
    when 'acquisition' then (
      select coalesce(sum(i.current_balance), 0)
        from investments i
       where i.workspace_id = g.workspace_id
         and i.deleted_at is null and i.archived_at is null
         and (g.related_entity_type is distinct from 'investment'
              or i.id = g.related_entity_id))
    when 'debt_payoff' then (
      select coalesce(sum(l.paid_amount), 0)
        from liabilities l
       where l.workspace_id = g.workspace_id
         and l.deleted_at is null
         and (g.related_entity_type is distinct from 'liability'
              or l.id = g.related_entity_id))
    when 'gross_worth' then
      (select n.gross_worth from net_worth_current(g.workspace_id) n)
    when 'liability_reduction' then
      (select n.total_liabilities from net_worth_current(g.workspace_id) n)
    when 'net_worth' then
      (select n.net_worth from net_worth_current(g.workspace_id) n)
    when 'project' then app.goal_project_value(g)
    when 'custom' then coalesce(g.current_value_override, g.initial_value)
  end::numeric(14,2);
$$;

-- ── 14. "Today" follows the product time zone, not UTC ───────────────────
-- Without this, from 21:00 to midnight in Recife bills turned overdue a day
-- early. Applies to every app function that reads the current date.
do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as signature
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'app')
       and p.prokind = 'f'
       and p.prolang in (select l.oid from pg_language l
                          where l.lanname in ('sql', 'plpgsql'))
       and (p.prosrc ilike '%current_date%' or p.prosrc ilike '%now()%')
  loop
    execute format('alter function %s set timezone to %L', f.signature, 'America/Recife');
  end loop;
end;
$$;

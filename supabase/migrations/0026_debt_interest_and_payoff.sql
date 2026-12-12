-- Debts with interest showed as settled while installments remained (balance
-- was original minus everything paid), and paying a debt off early left the
-- scheduled installments open.

alter table transactions
  add column debt_payment_kind text
    check (debt_payment_kind in ('installment', 'extra', 'payoff')),
  -- Open installment ended because the debt was paid off; restored if the
  -- payoff is undone.
  add column closed_by_payoff boolean not null default false;

-- ── Balance ──────────────────────────────────────────────────────────────
-- An installment pays down only its principal share (original / total of the
-- installments); what is above that is interest. Extra payments and payoffs
-- come off the balance in full. A row without a kind is an installment when it
-- belongs to the schedule, and an extra payment otherwise.
create or replace function app.recompute_liability(p_liability uuid)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  l liabilities%rowtype;
  v_schedule_total numeric;
  v_total_paid numeric(14,2);
  v_installment_base numeric;
  v_extra numeric;
  v_principal numeric(14,2);
  v_balance numeric(14,2);
  v_paid_count int;
  v_payoff boolean;
  v_settled boolean;
  v_next_due date;
  v_today date := (now() at time zone 'America/Recife')::date;
begin
  select * into l from liabilities where id = p_liability;
  if not found then
    return;
  end if;

  v_schedule_total := coalesce(
    (select s.total_amount from transaction_series s
      where s.liability_id = p_liability
        and s.kind = 'installment'
        and s.deleted_at is null
      order by s.created_at desc
      limit 1),
    l.installment_count * l.installment_amount);

  select
    coalesce(sum(t.actual_amount), 0),
    coalesce(sum(
      case
        when not coalesce(t.debt_payment_kind = 'installment',
                          t.series_id is not null) then 0
        -- Settled: the whole installment is paid, even with a discount or a fine.
        when t.status = 'realized' and not t.closed_by_payoff
          then coalesce(t.planned_amount, t.actual_amount)
        else least(t.actual_amount, coalesce(t.planned_amount, t.actual_amount))
      end), 0),
    coalesce(sum(t.actual_amount) filter (
      where not coalesce(t.debt_payment_kind = 'installment',
                         t.series_id is not null)), 0),
    count(*) filter (
      where t.status = 'realized'
        and not t.closed_by_payoff
        and coalesce(t.debt_payment_kind, 'installment') = 'installment'),
    coalesce(bool_or(t.debt_payment_kind = 'payoff' and t.status = 'realized'),
             false)
    into v_total_paid, v_installment_base, v_extra, v_paid_count, v_payoff
    from transactions t
   where t.liability_id = p_liability
     and t.nature = 'debt_payment'
     and t.status in ('realized', 'partially_realized')
     and t.deleted_at is null;

  v_principal := round(
    v_installment_base
      * case when v_schedule_total > l.original_amount
             then l.original_amount / v_schedule_total
             else 1 end, 2) + v_extra;
  v_balance := greatest(0, l.original_amount - v_principal);
  v_settled := v_payoff or (v_balance = 0 and v_principal > 0);

  if v_settled and l.status <> 'canceled' and l.deleted_at is null then
    -- Installments with money already on them only close on an explicit
    -- payoff; otherwise the payment being recorded would close itself.
    update transactions
       set status = case when coalesce(actual_amount, 0) > 0
                         then 'realized'::transaction_status
                         else 'canceled'::transaction_status end,
           closed_by_payoff = true
     where liability_id = p_liability
       and nature = 'debt_payment'
       and deleted_at is null
       and (status in ('planned', 'pending', 'overdue')
            or (v_payoff and status = 'partially_realized'
                and debt_payment_kind is distinct from 'payoff'));
  elsif not v_settled then
    update transactions
       set status = case
             when coalesce(actual_amount, 0) > 0
               then 'partially_realized'::transaction_status
             when due_date < v_today then 'overdue'::transaction_status
             else 'planned'::transaction_status end,
           purpose_classification = l.purpose_classification,
           closed_by_payoff = false
     where liability_id = p_liability
       and closed_by_payoff
       and deleted_at is null;
  end if;

  select min(t.due_date) into v_next_due
    from transactions t
   where t.liability_id = p_liability
     and t.nature = 'debt_payment'
     and t.status in ('planned', 'pending', 'overdue', 'partially_realized')
     and t.deleted_at is null;

  update liabilities
     set paid_amount = v_total_paid,
         current_balance = case when v_settled then 0 else v_balance end,
         installments_remaining = case
           when installment_count is null then null
           when v_settled then 0
           else greatest(0, installment_count - v_paid_count)
         end,
         next_due_date = v_next_due,
         status = case
           when status in ('canceled', 'renegotiated') then status
           when v_settled then 'settled'
           when exists (
             select 1 from transactions t
              where t.liability_id = p_liability
                and t.nature = 'debt_payment'
                and t.status = 'overdue'
                and t.deleted_at is null
           ) then 'overdue'
           else 'current'
         end
   where id = p_liability;
end;
$$;

-- ── Payoff simulation on the same rule ───────────────────────────────────
-- Each month pays down the installment's principal share plus the extra, and
-- "total to pay" is what still leaves the account, interest included.
create or replace function public.simulate_liability_payoff(
  p_liability uuid,
  p_extra_monthly numeric(14,2) default 0
)
returns table (
  months_remaining int,
  projected_finish date,
  monthly_payment numeric(14,2),
  total_to_pay numeric(14,2)
)
language sql stable
set timezone to 'America/Recife'
as $$
  with debt as (
    select l.current_balance as balance,
           l.installment_amount + coalesce(p_extra_monthly, 0) as monthly,
           l.installment_amount * case
             when coalesce(s.total_amount,
                           l.installment_count * l.installment_amount)
                  > l.original_amount
             then l.original_amount / coalesce(s.total_amount,
                    l.installment_count * l.installment_amount)
             else 1 end
             + coalesce(p_extra_monthly, 0) as principal_per_month
      from liabilities l
      left join lateral (
        select ts.total_amount from transaction_series ts
         where ts.liability_id = l.id
           and ts.kind = 'installment'
           and ts.deleted_at is null
         order by ts.created_at desc
         limit 1
      ) s on true
     where l.id = p_liability
       and app.is_member(l.workspace_id)
       and l.deleted_at is null
  )
  select
    -- round() first: 2.000004 months is 2, not 3.
    case when principal_per_month > 0
         then ceil(round(balance / principal_per_month, 3))::int end,
    case when principal_per_month > 0
         then (current_date + make_interval(
                 months => ceil(round(balance / principal_per_month, 3))::int))::date end,
    monthly::numeric(14,2),
    case when principal_per_month > 0
         then round(monthly * balance / principal_per_month, 2)
         else balance end::numeric(14,2)
  from debt;
$$;

-- ── "Pay off debt" goals follow the balance, not the cash spent ──────────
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
      select coalesce(sum(l.original_amount - l.current_balance), 0)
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

-- ── Apply the rule to existing debts and show the result ─────────────────
do $$
declare
  d record;
begin
  for d in select id from liabilities where deleted_at is null loop
    perform app.recompute_liability(d.id);
  end loop;
end;
$$;

select l.name as divida,
       l.current_balance as saldo_devedor,
       l.status as situacao,
       (select count(*) from transactions t
         where t.liability_id = l.id and t.closed_by_payoff
           and t.deleted_at is null) as parcelas_encerradas
  from liabilities l
 where l.deleted_at is null
 order by l.name;

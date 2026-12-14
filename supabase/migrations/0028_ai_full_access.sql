-- An AI may now do what the person can do on the site: registrations, debts,
-- assets, goals, projects, members and payment data. It still acts with the
-- person's permissions, only in the connected workspace, and every change is
-- journaled and can be undone.

-- ── 1. Payment data can be read by an AI ─────────────────────────────────

create or replace function app.has_permission(ws uuid, perm text)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select
    case
      when perm in ('export_reports', 'use_nylo_advanced',
                    'view_full_payment_data')
        then app.ai_allows(ws, false)
      else app.ai_allows(ws, true)
    end
    and exists (
      select 1 from workspace_members m
      where m.workspace_id = ws
        and m.user_id = auth.uid()
        and m.status = 'active'
        and (
          m.role = 'owner'
          or coalesce(
               (m.permissions ->> perm)::boolean,
               (select rp.granted from role_permissions rp
                 where rp.role = m.role and rp.permission = perm),
               false
             )
        )
    );
$$;

drop policy ai_hidden on payment_instructions;
drop policy ai_hidden on workspace_invitations;

create or replace view payment_instructions_masked
with (security_invoker = false)
as
select
  id,
  workspace_id,
  method,
  payee,
  pix_key_type,
  case when pix_key is null then null
       else '•••' || right(pix_key, 4) end as pix_key_masked,
  bank_name,
  case when account_number is null then null
       else '•••' || right(account_number, 2) end as account_number_masked,
  case when digitable_line is null then null
       else '•••' || right(digitable_line, 6) end as digitable_line_masked,
  payment_link is not null as has_payment_link,
  card_last4,
  note
from payment_instructions
where app.is_member(workspace_id);

-- ── 2. What an AI may write ──────────────────────────────────────────────

create or replace function app.guard_ai_write()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  client text := app.ai_client_id();
  target jsonb;
  ws uuid;
begin
  if client is not null then
    if tg_nargs > 0 then
      raise exception 'ai_forbidden' using errcode = '42501';
    end if;
    if tg_op = 'DELETE' then
      target := to_jsonb(old);
    else
      target := to_jsonb(new);
    end if;
    -- Depth 1 is what the client writes itself, directly or through a
    -- function it calls. Rows that other triggers change run deeper.
    if pg_trigger_depth() = 1
       and (
         tg_table_name::text <> all (array[
           'transactions', 'transaction_series', 'transaction_installments',
           'audit_logs', 'alerts',
           'financial_accounts', 'categories', 'subcategories',
           'category_limits', 'payment_methods', 'payment_instructions',
           'investments', 'investment_yields', 'liabilities', 'assets',
           'asset_valuations', 'net_worth_snapshots', 'goals',
           'business_projects', 'project_stages',
           'profiles', 'workspaces', 'workspace_settings',
           'workspace_members', 'workspace_invitations'])
         -- Only what the site itself hard-deletes.
         or (tg_op = 'DELETE'
             and tg_table_name::text <> all (array[
               'transaction_installments', 'alerts', 'categories',
               'subcategories', 'category_limits', 'payment_methods',
               'payment_instructions', 'asset_valuations',
               'net_worth_snapshots', 'project_stages']))
       ) then
      raise exception 'ai_forbidden' using errcode = '42501';
    end if;

    if tg_table_name = 'profiles' then
      -- A profile has no workspace: only the person's own name.
      if (target ->> 'id')::uuid is distinct from auth.uid()
         or not exists (
           select 1 from ai_connections c
            where c.user_id = auth.uid() and c.client_id = client
              and c.can_write and c.revoked_at is null) then
        raise exception 'ai_not_allowed' using errcode = '42501';
      end if;
    else
      if tg_table_name = 'workspaces' then
        ws := (target ->> 'id')::uuid;
      else
        ws := (target ->> 'workspace_id')::uuid;
      end if;
      -- Reading payment data leaves an audit entry, also for a reader.
      if not app.ai_allows(ws, tg_table_name <> 'audit_logs') then
        raise exception 'ai_not_allowed' using errcode = '42501';
      end if;
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

do $$
declare
  t text;
begin
  foreach t in array array[
    'profiles', 'workspaces', 'workspace_members', 'workspace_invitations',
    'workspace_settings', 'payment_instructions'
  ] loop
    execute format('drop trigger aa_guard_ai_write on public.%I', t);
    execute format(
      'create trigger aa_guard_ai_write before insert or update or delete
         on public.%I for each row execute function app.guard_ai_write()', t);
  end loop;
end;
$$;

-- ── 3. Journal every table an AI can change ──────────────────────────────

-- With the argument 'direct', only what was written on purpose is recorded:
-- balances that triggers recompute are recomputed again by the undo.
create or replace function app.journal_ai_change()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  headers json := nullif(current_setting('request.headers', true), '')::json;
  client text := app.ai_client_id();
  action uuid := app.ai_action_id();
  ws uuid;
  rid uuid;
  target jsonb;
  old_row jsonb;
begin
  if auth.uid() is not null and action is not null
     and not (tg_nargs > 0 and pg_trigger_depth() > 1) then
    if tg_op = 'INSERT' then
      target := to_jsonb(new);
    else
      target := to_jsonb(old);
      old_row := target;
    end if;
    rid := coalesce(target ->> 'id', target ->> 'workspace_id')::uuid;
    ws := case tg_table_name::text
            when 'workspaces' then rid
            else (target ->> 'workspace_id')::uuid
          end;
    if ws is null then
      -- A profile belongs to no workspace: it goes with the current one.
      ws := coalesce(
        (select c.workspace_id from ai_connections c
          where c.user_id = auth.uid() and c.client_id = client),
        (headers ->> 'x-ai-workspace')::uuid);
    end if;

    insert into ai_actions (id, workspace_id, user_id, origin, client_name, tool)
    values (
      action, ws, auth.uid(),
      case when client is null then 'nylo' else 'connector' end,
      (select c.client_name from ai_connections c
        where c.user_id = auth.uid() and c.client_id = client),
      coalesce(left(headers ->> 'x-ai-tool', 60), 'api')
    )
    on conflict (id) do nothing;

    -- Never append to someone else's action, nor to a closed one.
    if not exists (
      select 1 from ai_actions a
       where a.id = action and a.user_id = auth.uid()
         and a.workspace_id = ws and a.sealed_at is null
         and a.undone_at is null
    ) then
      raise exception 'invalid_ai_action';
    end if;

    insert into ai_action_changes (action_id, workspace_id, table_name, row_id, op, before)
    values (action, ws, tg_table_name, rid, lower(tg_op), old_row);
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create or replace function app.journal_ai_result()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  action uuid := app.ai_action_id();
  target jsonb := to_jsonb(new);
begin
  if auth.uid() is not null and action is not null
     and not (tg_nargs > 0 and pg_trigger_depth() > 1) then
    update ai_action_changes
       set after = target
     where id = (
       select max(c.id) from ai_action_changes c
        where c.action_id = action and c.table_name = tg_table_name::text
          and c.row_id
              = coalesce(target ->> 'id', target ->> 'workspace_id')::uuid
          and c.after is null);
  end if;
  return null;
end;
$$;

do $$
declare
  t text;
  mode text;
begin
  foreach t in array array[
    -- Recorded at any depth: deleting or appraising changes them by cascade.
    'categories', 'subcategories', 'category_limits', 'assets',
    'financial_accounts', 'payment_methods', 'payment_instructions',
    'investments', 'investment_yields', 'liabilities', 'asset_valuations',
    'net_worth_snapshots', 'goals', 'business_projects', 'project_stages',
    'profiles', 'workspaces', 'workspace_settings', 'workspace_members',
    'workspace_invitations'
  ] loop
    mode := case when t = any (array['categories', 'subcategories',
                                     'category_limits', 'assets'])
                 then '' else '''direct''' end;
    execute format(
      'create trigger ab_journal_ai_change before insert or update or delete
         on public.%I for each row execute function app.journal_ai_change(%s)',
      t, mode);
    execute format(
      'create trigger aa_journal_ai_result after insert or update
         on public.%I for each row execute function app.journal_ai_result(%s)',
      t, mode);
  end loop;
end;
$$;

-- ── 4. Undo ──────────────────────────────────────────────────────────────

-- Ignores what changes on its own: timestamps, a due date becoming overdue
-- and balances computed from the transactions.
create function app.ai_comparable(tbl text, j jsonb)
returns jsonb
language sql immutable
as $$
  select case
    when tbl = 'transactions'
         and j ->> 'status' in ('planned', 'pending', 'overdue')
      then jsonb_set(j - 'updated_at' - 'updated_by', '{status}', '"open"')
    when tbl = 'investments'
      then j - 'updated_at' - 'updated_by' - 'current_balance'
    when tbl = 'liabilities'
      then j - array['updated_at', 'updated_by', 'current_balance',
                     'paid_amount', 'installments_remaining',
                     'next_due_date', 'status']
    when tbl = 'workspace_members'
      then j - 'updated_at' - 'last_access_at'
    else j - 'updated_at' - 'updated_by'
  end;
$$;

-- Columns that can be written back.
create function app.ai_columns(tbl text, skip text[])
returns text
language sql stable
as $$
  select string_agg(quote_ident(attname), ', ' order by attnum)
    from pg_attribute
   where attrelid = ('public.' || tbl)::regclass
     and attnum > 0 and not attisdropped and attgenerated = ''
     and attname <> all (skip);
$$;

create or replace function public.undo_ai_action(p_action uuid)
returns int
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  a ai_actions%rowtype;
  r record;
  current_state jsonb;
  cols text;
  key text;
  total int := 0;
  inserted uuid[];
begin
  select * into a from ai_actions where id = p_action for update;
  if not found
     or not app.is_member(a.workspace_id)
     or (a.user_id <> auth.uid() and not app.is_owner(a.workspace_id)) then
    raise exception 'action_not_found';
  end if;
  if not app.ai_allows(a.workspace_id, true) then
    raise exception 'ai_not_allowed';
  end if;
  if a.undone_at is not null then
    raise exception 'already_undone';
  end if;

  drop table if exists _undo_rows;
  create temp table _undo_rows on commit drop as
    select c.table_name,
           c.row_id,
           (array_agg(c.op order by c.id))[1] as first_op,
           (array_agg(c.op order by c.id desc))[1] as last_op,
           (array_agg(c.before order by c.id))[1] as original,
           (array_agg(c.after order by c.id desc))[1] as result
      from ai_action_changes c
     where c.action_id = p_action
     group by c.table_name, c.row_id;

  -- Rows that never came to exist (an upsert that updated instead), or that
  -- the action itself created and removed.
  delete from _undo_rows
   where first_op = 'insert'
     and (last_op = 'delete' or (last_op = 'insert' and result is null));

  -- Nothing is touched unless every row is still as the AI left it.
  for r in select * from _undo_rows loop
    key := case r.table_name
             when 'workspace_settings' then 'workspace_id' else 'id' end;
    execute format(
      'select to_jsonb(t) from public.%I t where %I = $1 for update',
      r.table_name, key)
      into current_state using r.row_id;
    if r.last_op = 'delete' then
      if current_state is not null then
        raise exception 'changed_since';
      end if;
    elsif current_state is null or r.result is null
       or app.ai_comparable(r.table_name, current_state)
          <> app.ai_comparable(r.table_name, r.result) then
      if r.table_name = 'workspace_invitations'
         and current_state ->> 'status' = 'accepted' then
        raise exception 'invitation_accepted';
      end if;
      raise exception 'changed_since';
    end if;
  end loop;

  -- A schedule the AI created keeps getting bills from the daily maintenance.
  -- They are not in the journal; one already paid blocks the undo.
  if exists (
    select 1
      from _undo_rows u
      join transactions t on t.series_id = u.row_id
     where u.table_name = 'transaction_series' and u.first_op = 'insert'
       and t.deleted_at is null
       and (t.status in ('realized', 'partially_realized')
            or t.actual_amount is not null)
       and not exists (
         select 1 from _undo_rows x
          where x.table_name = 'transactions' and x.row_id = t.id)
  ) then
    raise exception 'changed_since';
  end if;

  -- Something the AI registered that has been used since stays.
  select coalesce(array_agg(row_id), '{}') into inserted
    from _undo_rows where first_op = 'insert';
  if exists (
    select 1 from transactions t
     where t.workspace_id = a.workspace_id and t.deleted_at is null
       and (t.account_id = any (inserted) or t.category_id = any (inserted)
            or t.payment_method_id = any (inserted)
            or t.investment_id = any (inserted)
            or t.liability_id = any (inserted)
            or t.asset_id = any (inserted) or t.project_id = any (inserted))
       and t.id <> all (inserted)
       and (t.series_id is null or t.series_id <> all (inserted))
  ) then
    raise exception 'changed_since';
  end if;

  -- The same permissions as doing it by hand.
  if exists (
    select 1 from _undo_rows
     where table_name in ('financial_accounts', 'workspaces',
       'workspace_settings', 'workspace_members', 'workspace_invitations')
  ) and not app.is_owner(a.workspace_id) then
    raise exception 'not_authorized';
  end if;
  if exists (
    select 1 from _undo_rows
     where first_op = 'insert'
       and table_name in ('transactions', 'transaction_series',
                          'transaction_installments')
  ) and not app.has_permission(a.workspace_id, 'delete_transactions') then
    raise exception 'not_authorized';
  end if;
  if exists (
    select 1
      from _undo_rows u
      join (values ('categories', 'edit_categories'),
                   ('subcategories', 'edit_categories'),
                   ('category_limits', 'edit_categories'),
                   ('investments', 'edit_investments'),
                   ('investment_yields', 'edit_investments'),
                   ('liabilities', 'edit_liabilities'),
                   ('net_worth_snapshots', 'edit_assets'),
                   ('goals', 'edit_goals'),
                   ('business_projects', 'edit_projects'),
                   ('project_stages', 'edit_projects')) p (tbl, perm)
        on p.tbl = u.table_name
     where not app.has_permission(a.workspace_id, p.perm)
  ) then
    raise exception 'not_authorized';
  end if;

  if exists (
    select 1 from _undo_rows
     where table_name = 'assets' and first_op = 'insert'
  ) and not app.has_permission(a.workspace_id, 'edit_assets') then
    raise exception 'not_authorized';
  end if;

  begin
    -- Partial payments first: their triggers recompute the parent, which is
    -- then restored below.
    delete from transaction_installments t using _undo_rows u
     where u.table_name = 'transaction_installments'
       and u.first_op = 'insert' and t.id = u.row_id;

    -- Bring back what was removed for good, parents first.
    for r in
      select * from _undo_rows
       where first_op <> 'insert' and last_op = 'delete'
       order by array_position(array['categories', 'subcategories'],
                               table_name) nulls last
    loop
      cols := app.ai_columns(r.table_name, '{}');
      execute format(
        'insert into public.%1$I (%2$s)
         select %2$s from jsonb_populate_record(null::public.%1$I, $1)',
        r.table_name, cols)
        using r.original;
    end loop;

    -- New rows go before restoring old ones: a payoff being undone must be
    -- gone first, or it would close the installments again.
    for r in
      select * from _undo_rows
       where first_op = 'insert'
         and table_name <> 'transaction_installments'
       order by coalesce(array_position(array[
         'transactions', 'transaction_series', 'investment_yields',
         'asset_valuations', 'net_worth_snapshots', 'project_stages', 'goals',
         'liabilities', 'investments', 'assets', 'business_projects',
         'workspace_invitations', 'subcategories', 'categories',
         'payment_methods', 'payment_instructions', 'financial_accounts'
       ], table_name), 99)
    loop
      if r.table_name = 'workspace_invitations' then
        update workspace_invitations set status = 'revoked'
         where id = r.row_id;
      elsif r.table_name = 'goals' then
        update goals set archived_at = now(), updated_by = auth.uid()
         where id = r.row_id;
      elsif exists (
        select 1 from pg_attribute
         where attrelid = ('public.' || r.table_name)::regclass
           and attname = 'deleted_at' and not attisdropped
      ) then
        execute format(
          'update public.%I set deleted_at = now()
            where id = $1 and deleted_at is null', r.table_name)
          using r.row_id;
      else
        begin
          execute format('delete from public.%I where id = $1', r.table_name)
            using r.row_id;
        exception when foreign_key_violation then
          -- Still referenced by removed history: archive instead.
          execute format(
            'update public.%I set archived_at = now() where id = $1',
            r.table_name)
            using r.row_id;
        end;
      end if;
    end loop;
    -- Occurrences the maintenance added to a schedule being undone.
    update transactions t set deleted_at = now(), updated_by = auth.uid()
      from _undo_rows u
     where u.table_name = 'transaction_series' and u.first_op = 'insert'
       and t.series_id = u.row_id and t.deleted_at is null;

    for r in
      select * from _undo_rows
       where first_op = 'update' and last_op <> 'delete'
         and table_name <> 'transaction_installments'
       order by coalesce(array_position(
         array['transaction_series', 'transactions'], table_name), 0)
    loop
      key := case r.table_name
               when 'workspace_settings' then 'workspace_id' else 'id' end;
      cols := app.ai_columns(r.table_name,
        array[key, 'created_at', 'updated_at'] ||
        case r.table_name
          when 'investments' then array['current_balance']
          when 'liabilities' then array['current_balance', 'paid_amount',
            'installments_remaining', 'next_due_date']
          when 'workspace_members' then array['last_access_at']
          else '{}'::text[]
        end);
      execute format(
        'update public.%1$I set (%2$s) =
           (select %2$s from jsonb_populate_record(null::public.%1$I, $1))
         where %3$I = $2',
        r.table_name, cols, key)
        using r.original, r.row_id;
    end loop;

    for r in select row_id from _undo_rows where table_name = 'investments' loop
      perform app.recompute_investment_balance(r.row_id);
    end loop;
    for r in select row_id from _undo_rows where table_name = 'liabilities' loop
      perform app.recompute_liability(r.row_id);
    end loop;
  exception when unique_violation or foreign_key_violation then
    -- Something registered since takes the same place.
    raise exception 'changed_since';
  end;

  select count(*)::int into total from _undo_rows;
  update ai_actions set undone_at = now() where id = p_action;
  perform app.log_audit(a.workspace_id, 'ai.action_undone', 'ai_action', p_action,
    'Ação da IA desfeita: ' || a.summary);
  return total;
end;
$$;

drop function app.ai_comparable(jsonb);

-- ── 5. Who had connected before ──────────────────────────────────────────

-- They authorized an AI that could not see payment data nor touch members.
-- Each person disconnects and connects again, reading what it can do now.
update ai_connections set revoked_at = now() where revoked_at is null;

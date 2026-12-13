-- External AI assistants (Claude, ChatGPT...) act with an OAuth access token
-- that carries a `client_id` claim. Everything an AI may or may not do is
-- enforced HERE, so it holds even if the token is used outside our endpoint.
-- Changes made by an AI (external or Nylo) are journaled and can be undone.

-- ── 1. Which AI a user connected, to which workspace ─────────────────────

create table ai_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles (id) on delete cascade,
  workspace_id uuid not null references workspaces (id) on delete cascade,
  client_id text not null,
  client_name text not null check (char_length(client_name) between 1 and 120),
  can_write boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  unique (user_id, client_id)
);

create index ai_connections_workspace_idx on ai_connections (workspace_id);

create trigger set_updated_at before update on ai_connections
  for each row execute function app.set_updated_at();

create function app.ai_client_id()
returns text
language sql stable
as $$
  select nullif(
    nullif(current_setting('request.jwt.claims', true), '')::jsonb
      ->> 'client_id',
    ''
  );
$$;

-- True for people; for an AI token, only inside its connected workspace.
create function app.ai_allows(ws uuid, for_write boolean)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select app.ai_client_id() is null or exists (
    select 1 from ai_connections c
     where c.user_id = auth.uid()
       and c.client_id = app.ai_client_id()
       and c.workspace_id = ws
       and c.revoked_at is null
       and (c.can_write or not for_write)
  );
$$;

grant execute on function app.ai_client_id() to authenticated, anon;
grant execute on function app.ai_allows(uuid, boolean) to authenticated, anon;

-- Every policy and definer function already asks these three, so gating them
-- limits an AI to one workspace and, when connected as read-only, to reading.
create or replace function app.is_member(ws uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select (app.ai_client_id() is null or app.ai_allows(ws, false)) and exists (
    select 1 from workspace_members m
    where m.workspace_id = ws
      and m.user_id = auth.uid()
      and m.status = 'active'
  );
$$;

create or replace function app.is_owner(ws uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select (app.ai_client_id() is null or app.ai_allows(ws, true)) and exists (
    select 1 from workspace_members m
    where m.workspace_id = ws
      and m.user_id = auth.uid()
      and m.status = 'active'
      and m.role = 'owner'
  );
$$;

create or replace function app.has_permission(ws uuid, perm text)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select
    case
      -- Full Pix keys and bank data never reach an AI.
      when perm = 'view_full_payment_data' then app.ai_client_id() is null
      when perm in ('export_reports', 'use_nylo_advanced')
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

-- Also decides whose profile is visible, without going through is_member.
create or replace function app.shares_workspace(profile_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1
    from workspace_members mine
    join workspace_members theirs on theirs.workspace_id = mine.workspace_id
    where mine.user_id = auth.uid()
      and mine.status = 'active'
      and app.ai_allows(mine.workspace_id, false)
      and theirs.user_id = profile_id
      and theirs.status = 'active'
  );
$$;

alter table ai_connections enable row level security;

-- The workspace owner also sees (and can disconnect) the members' AIs.
create policy ai_connections_select on ai_connections for select
  using (
    (user_id = auth.uid()
      and (app.ai_client_id() is null or client_id = app.ai_client_id()))
    or (app.ai_client_id() is null and app.is_owner(workspace_id))
  );
create policy ai_connections_insert on ai_connections for insert
  with check (
    user_id = auth.uid()
    and app.ai_client_id() is null
    and app.is_member(workspace_id)
  );
create policy ai_connections_update on ai_connections for update
  using (
    app.ai_client_id() is null
    and (user_id = auth.uid() or app.is_owner(workspace_id))
  )
  with check (
    app.ai_client_id() is null
    and (user_id = auth.uid() or app.is_owner(workspace_id))
  );

revoke all on ai_connections from anon, authenticated;
grant select, insert, update on ai_connections to authenticated;

-- Someone else's connection (the owner's view) can only be switched off.
create function app.guard_ai_connection_update()
returns trigger
language plpgsql
as $$
begin
  if new.user_id <> old.user_id or new.client_id <> old.client_id then
    raise exception 'not_authorized';
  end if;
  if auth.uid() is not null and auth.uid() <> old.user_id
     and (new.workspace_id <> old.workspace_id
          or new.can_write <> old.can_write
          or new.client_name <> old.client_name
          or new.revoked_at is null) then
    raise exception 'not_authorized';
  end if;
  return new;
end;
$$;

create trigger guard_ai_connection_update before update on ai_connections
  for each row execute function app.guard_ai_connection_update();

create function public.touch_ai_connection()
returns void
language sql security definer
set search_path = public
as $$
  update ai_connections
     set last_used_at = now()
   where user_id = auth.uid()
     and client_id = app.ai_client_id()
     and revoked_at is null
     and (last_used_at is null or last_used_at < now() - interval '5 minutes');
$$;

revoke execute on function public.touch_ai_connection() from public, anon;
grant execute on function public.touch_ai_connection() to authenticated;

-- ── 2. Writes: refused by the database, whatever the path ────────────────
-- Fires inside security definer functions too, where RLS does not apply.

create function app.guard_ai_write()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  ws uuid;
begin
  if app.ai_client_id() is not null then
    if tg_nargs > 0 then
      raise exception 'ai_forbidden' using errcode = '42501';
    end if;
    -- Depth 1 is what the client writes itself, directly or through a
    -- function it calls: only what the journal can undo. Rows that other
    -- triggers change as a consequence (balances) run deeper.
    if pg_trigger_depth() = 1
       and (
         tg_table_name::text <> all (array['transactions', 'transaction_series',
           'transaction_installments', 'audit_logs'])
         -- Undo does not bring back hard-deleted rows.
         or (tg_op = 'DELETE'
             and tg_table_name::text <> 'transaction_installments')
       ) then
      raise exception 'ai_forbidden' using errcode = '42501';
    end if;
    if tg_op = 'DELETE' then
      ws := old.workspace_id;
    else
      ws := new.workspace_id;
    end if;
    if not app.ai_allows(ws, true) then
      raise exception 'ai_not_allowed' using errcode = '42501';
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
  -- Account, access and payment data: an AI never writes these.
  forbidden text[] := array[
    'profiles', 'user_preferences', 'workspaces', 'workspace_members',
    'workspace_invitations', 'workspace_settings', 'payment_instructions',
    'ai_conversations', 'ai_messages', 'ai_tool_calls', 'ai_feedback',
    'ai_usage_logs'
  ];
begin
  foreach t in array forbidden loop
    execute format(
      'create trigger aa_guard_ai_write before insert or update or delete
         on public.%I for each row execute function app.guard_ai_write(''never'')',
      t);
  end loop;

  for t in
    select c.relname
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid
     where n.nspname = 'public'
       and c.relkind = 'r'
       and a.attname = 'workspace_id'
       and not a.attisdropped
       and c.relname <> all (forbidden)
       and c.relname <> 'ai_connections'
  loop
    execute format(
      'create trigger aa_guard_ai_write before insert or update or delete
         on public.%I for each row execute function app.guard_ai_write()',
      t);
  end loop;
end;
$$;

-- ── 3. Reads an AI never gets ────────────────────────────────────────────

do $$
declare
  t text;
begin
  foreach t in array array[
    'user_preferences', 'workspace_invitations', 'payment_instructions',
    'audit_logs', 'ai_conversations', 'ai_messages', 'ai_tool_calls',
    'ai_feedback', 'ai_usage_logs'
  ] loop
    execute format(
      'create policy ai_hidden on public.%I as restrictive for select
         using (app.ai_client_id() is null)',
      t);
  end loop;
end;
$$;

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
where app.is_member(workspace_id) and app.ai_client_id() is null;

-- ── 4. Journal of what an AI changed ─────────────────────────────────────

create table ai_actions (
  id uuid primary key,
  workspace_id uuid not null references workspaces (id) on delete cascade,
  user_id uuid not null references profiles (id) on delete cascade,
  origin text not null check (origin in ('connector', 'nylo')),
  client_name text,
  tool text not null,
  summary text not null default '',
  created_at timestamptz not null default now(),
  -- A closed action takes no further changes.
  sealed_at timestamptz,
  undone_at timestamptz
);

create index ai_actions_workspace_idx
  on ai_actions (workspace_id, created_at desc);
create index ai_actions_user_idx on ai_actions (user_id, created_at desc);

create table ai_action_changes (
  id bigint generated always as identity primary key,
  action_id uuid not null references ai_actions (id) on delete cascade,
  workspace_id uuid not null references workspaces (id) on delete cascade,
  table_name text not null,
  row_id uuid not null,
  op text not null check (op in ('insert', 'update', 'delete')),
  before jsonb,
  -- State right after the change, used to refuse undoing over newer edits.
  after jsonb
);

create index ai_action_changes_action_idx on ai_action_changes (action_id);

alter table ai_actions enable row level security;
alter table ai_action_changes enable row level security;

create policy ai_actions_select on ai_actions for select
  using (
    app.is_member(workspace_id)
    and (user_id = auth.uid() or app.is_owner(workspace_id))
  );
create policy ai_action_changes_select on ai_action_changes for select
  using (exists (select 1 from ai_actions a where a.id = action_id));

-- Written only by the trigger and functions below.
revoke all on ai_actions, ai_action_changes from anon, authenticated;
grant select on ai_actions, ai_action_changes to authenticated;

-- The action a write belongs to: the server names it with the x-ai-action
-- header; a bare AI token gets one per database transaction. Null for what
-- people do.
create function app.ai_action_id()
returns uuid
language plpgsql
as $$
declare
  headers json := nullif(current_setting('request.headers', true), '')::json;
begin
  if (headers ->> 'x-ai-action') ~ '^[0-9a-fA-F-]{36}$' then
    return (headers ->> 'x-ai-action')::uuid;
  end if;
  if app.ai_client_id() is not null then
    return md5(app.ai_client_id() || ':' || txid_current())::uuid;
  end if;
  return null;
end;
$$;

-- BEFORE trigger: entries come in the order rows were really changed, even
-- when other triggers change further rows.
create function app.journal_ai_change()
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
  old_row jsonb;
begin
  if auth.uid() is not null and action is not null then
    if tg_op = 'INSERT' then
      ws := new.workspace_id;
      rid := new.id;
    else
      ws := old.workspace_id;
      rid := old.id;
      old_row := to_jsonb(old);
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

create trigger ab_journal_ai_change before insert or update or delete
  on transactions for each row execute function app.journal_ai_change();
create trigger ab_journal_ai_change before insert or update or delete
  on transaction_series for each row execute function app.journal_ai_change();
create trigger ab_journal_ai_change before insert or update or delete
  on transaction_installments for each row execute function app.journal_ai_change();

-- AFTER trigger, named to run before the ones that change further rows.
create function app.journal_ai_result()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  action uuid := app.ai_action_id();
begin
  if auth.uid() is not null and action is not null then
    update ai_action_changes
       set after = to_jsonb(new)
     where id = (
       select max(c.id) from ai_action_changes c
        where c.action_id = action and c.table_name = tg_table_name::text
          and c.row_id = new.id and c.after is null);
  end if;
  return null;
end;
$$;

create trigger aa_journal_ai_result after insert or update
  on transactions for each row execute function app.journal_ai_result();
create trigger aa_journal_ai_result after insert or update
  on transaction_series for each row execute function app.journal_ai_result();
create trigger aa_journal_ai_result after insert or update
  on transaction_installments
  for each row execute function app.journal_ai_result();

-- The server closes an action and describes it.
create function public.seal_ai_action(p_action uuid, p_summary text)
returns void
language sql security definer
set search_path = public
as $$
  update ai_actions
     set summary = left(p_summary, 300), sealed_at = now()
   where id = p_action and user_id = auth.uid() and sealed_at is null
     and app.ai_allows(workspace_id, true);
$$;

revoke execute on function public.seal_ai_action(uuid, text) from public, anon;
grant execute on function public.seal_ai_action(uuid, text) to authenticated;

-- ── 5. Undo ──────────────────────────────────────────────────────────────

-- Ignores what changes on its own (timestamps, a due date becoming overdue).
create function app.ai_comparable(j jsonb)
returns jsonb
language sql immutable
as $$
  select case
    when j ->> 'status' in ('planned', 'pending', 'overdue')
      then jsonb_set(j - 'updated_at' - 'updated_by', '{status}', '"open"')
    else j - 'updated_at' - 'updated_by'
  end;
$$;

create function public.undo_ai_action(p_action uuid)
returns int
language plpgsql security definer
set search_path = public, pg_temp
as $$
declare
  a ai_actions%rowtype;
  r record;
  current_state jsonb;
  cols text;
  total int := 0;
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

  -- Nothing is touched unless every row is still as the AI left it.
  for r in select * from _undo_rows loop
    execute format(
      'select to_jsonb(t) from public.%I t where id = $1 for update', r.table_name)
      into current_state using r.row_id;
    if r.last_op = 'delete' then
      if current_state is not null then
        raise exception 'changed_since';
      end if;
    elsif current_state is null or r.result is null
       or app.ai_comparable(current_state) <> app.ai_comparable(r.result) then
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

  -- Taking rows back out is a deletion, with the same permission as one.
  if exists (select 1 from _undo_rows where first_op = 'insert')
     and not app.has_permission(a.workspace_id, 'delete_transactions') then
    raise exception 'not_authorized';
  end if;

  -- Partial payments first: their triggers recompute the parent, which is
  -- then restored below.
  delete from transaction_installments t using _undo_rows u
   where u.table_name = 'transaction_installments'
     and u.first_op = 'insert' and t.id = u.row_id;

  insert into transaction_installments
    select (jsonb_populate_record(null::transaction_installments, u.original)).*
      from _undo_rows u
     where u.table_name = 'transaction_installments'
       and u.first_op <> 'insert' and u.last_op = 'delete';

  -- New rows go before restoring old ones: a payoff being undone must be gone
  -- first, or it would close the installments again.
  update transactions t set deleted_at = now(), updated_by = auth.uid()
    from _undo_rows u
   where u.table_name = 'transactions' and u.first_op = 'insert'
     and t.id = u.row_id and t.deleted_at is null;
  update transaction_series t set deleted_at = now(), updated_by = auth.uid()
    from _undo_rows u
   where u.table_name = 'transaction_series' and u.first_op = 'insert'
     and t.id = u.row_id and t.deleted_at is null;
  update transactions t set deleted_at = now(), updated_by = auth.uid()
    from _undo_rows u
   where u.table_name = 'transaction_series' and u.first_op = 'insert'
     and t.series_id = u.row_id and t.deleted_at is null;

  for r in
    select * from _undo_rows
     where first_op = 'update'
       and table_name in ('transaction_series', 'transactions')
     order by (table_name = 'transactions')
  loop
    select string_agg(quote_ident(attname), ', ' order by attnum) into cols
      from pg_attribute
     where attrelid = ('public.' || r.table_name)::regclass
       and attnum > 0 and not attisdropped and attgenerated = ''
       and attname not in ('id', 'created_at', 'updated_at');
    execute format(
      'update public.%1$I set (%2$s) =
         (select %2$s from jsonb_populate_record(null::public.%1$I, $1))
       where id = $2',
      r.table_name, cols)
      using r.original, r.row_id;
  end loop;

  select count(*)::int into total from _undo_rows;
  update ai_actions set undone_at = now() where id = p_action;
  perform app.log_audit(a.workspace_id, 'ai.action_undone', 'ai_action', p_action,
    'Ação da IA desfeita: ' || a.summary);
  return total;
end;
$$;

revoke execute on function public.undo_ai_action(uuid) from public, anon;
grant execute on function public.undo_ai_action(uuid) to authenticated;

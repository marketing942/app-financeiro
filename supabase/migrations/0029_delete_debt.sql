-- A debt registered by mistake could not be removed by anyone: the update
-- policy refuses to set deleted_at, and no function did it.
--
-- Soft delete. The schedule stops and what was never paid leaves with it;
-- payments already made stay, because the money did leave.

create function public.soft_delete_liability(p_liability uuid)
returns boolean
language plpgsql security definer
set search_path = public
as $$
declare
  l liabilities%rowtype;
begin
  select * into l from liabilities
   where id = p_liability and deleted_at is null
   for update;
  if not found then
    return false;
  end if;
  if not app.has_permission(l.workspace_id, 'edit_liabilities')
     or not app.has_permission(l.workspace_id, 'delete_transactions') then
    raise exception 'not_authorized';
  end if;

  update transaction_series
     set deleted_at = now(), updated_by = auth.uid()
   where liability_id = l.id and workspace_id = l.workspace_id
     and deleted_at is null;

  update transactions
     set deleted_at = now(), updated_by = auth.uid()
   where liability_id = l.id and workspace_id = l.workspace_id
     and deleted_at is null
     and status in ('planned', 'pending', 'overdue', 'canceled', 'no_demand');

  update liabilities
     set deleted_at = now(), updated_by = auth.uid()
   where id = l.id;

  perform app.log_audit(l.workspace_id, 'liability.deleted', 'liability', l.id,
    'Dívida "' || l.name || '" excluída (exclusão lógica)');
  return true;
end;
$$;

revoke execute on function public.soft_delete_liability(uuid) from public, anon;
grant execute on function public.soft_delete_liability(uuid) to authenticated;

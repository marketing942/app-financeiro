-- Soft-deletes a whole series (every occurrence still on record) so it can be
-- rebuilt from scratch. Refuses series with payments so history is never
-- duplicated or lost. `p_dry_run` only checks permission and payments.
create function public.remove_series_for_rebuild(
  p_series_id uuid,
  p_dry_run boolean default false
)
returns boolean
language plpgsql security definer
set search_path = public
as $$
declare
  s transaction_series%rowtype;
begin
  select * into s from transaction_series
   where id = p_series_id and deleted_at is null
   for update;
  if not found then
    return false;
  end if;

  if not app.has_permission(s.workspace_id, 'delete_transactions') then
    raise exception 'not_authorized';
  end if;

  if exists (
    select 1 from transactions
     where series_id = s.id
       and deleted_at is null
       and status in ('realized', 'partially_realized')
  ) then
    raise exception 'series_has_payments';
  end if;

  if p_dry_run then
    return true;
  end if;

  update transaction_series
     set deleted_at = now(), updated_by = auth.uid()
   where id = s.id;

  update transactions
     set deleted_at = now(), updated_by = auth.uid()
   where series_id = s.id
     and deleted_at is null;

  perform app.log_audit(s.workspace_id, 'series.deleted',
    'transaction_series', s.id,
    'Série "' || s.description || '" removida para ser refeita');
  return true;
end;
$$;

grant execute on function public.remove_series_for_rebuild(uuid, boolean) to authenticated;

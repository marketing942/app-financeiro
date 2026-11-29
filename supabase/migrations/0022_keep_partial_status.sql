-- A partially paid transaction that was postponed or reactivated went back
-- to 'planned', so what had already been paid dropped out of every total.
-- The database now keeps it 'partially_realized' whatever path writes it,
-- and rows already affected are repaired below.

create function app.keep_partial_status()
returns trigger
language plpgsql
as $$
begin
  new.status := 'partially_realized';
  return new;
end;
$$;

-- "zz_": triggers run in name order and this one needs the actual_amount
-- already derived by sync_income_amounts.
create trigger zz_keep_partial_status
  before insert or update on transactions
  for each row
  when (new.status in ('planned', 'pending', 'overdue')
        and new.actual_amount > 0
        and new.nature <> 'adjustment')
  execute function app.keep_partial_status();

update transactions
   set status = 'partially_realized'
 where status in ('planned', 'pending', 'overdue')
   and actual_amount > 0
   and nature <> 'adjustment';

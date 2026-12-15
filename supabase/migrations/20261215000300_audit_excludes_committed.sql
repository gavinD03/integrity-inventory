-- Build mode: a built system's parts are physically in the built unit, not on the shelf, but stay in warehouse
-- stock (committed) until the tech loads the job. Warehouse audit counts therefore expect shelf stock minus
-- committed parts, so counting the shelf doesn't flag them missing and completing the audit doesn't write them off.
create or replace function public.save_count(p_audit uuid, p_item uuid, p_location uuid, p_counted numeric, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_expected numeric; v_committed numeric := 0;
begin
  if not exists (select 1 from public.audits where id = p_audit and status = 'open') then raise exception 'Audit is not open'; end if;
  if not public.is_manager() and p_location is distinct from public.my_truck() then
    raise exception 'You can only count your own truck';
  end if;
  if p_counted is null or p_counted < 0 then raise exception 'Count must be zero or more'; end if;
  v_expected := public.ledger_qty(p_item, p_location);
  if exists (select 1 from public.locations where id = p_location and kind = 'warehouse') then
    select coalesce(sum(c.qty), 0) into v_committed from public.committed_stock() c where c.item_id = p_item;
    v_expected := v_expected - least(v_committed, greatest(v_expected, 0));
  end if;
  insert into public.audit_counts (audit_id, item_id, location_id, expected, counted, reason, counted_by, counted_at)
  values (p_audit, p_item, p_location, v_expected, p_counted, nullif(trim(p_reason), ''), auth.uid(), now())
  on conflict (audit_id, item_id, location_id)
  do update set expected = excluded.expected, counted = excluded.counted, reason = excluded.reason,
                counted_by = excluded.counted_by, counted_at = excluded.counted_at;
  return jsonb_build_object('expected', v_expected, 'counted', p_counted, 'committed', v_committed);
end $$;

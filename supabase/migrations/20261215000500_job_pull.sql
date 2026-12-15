-- Scan a job label → parts list → submit. No truck assignment involved: whoever scans can pull the job.
-- The submit takes the checked parts out of warehouse stock in one job ticket, sends Swap/Remove
-- parts back to stock, and closes the job (which releases anything it still had committed).

create or replace function public.job_parts(p_number bigint)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare j public.jobs%rowtype; o public.orders%rowtype; v_tech text; v_lines jsonb;
begin
  if not public.has_role('tech','shop','manager','owner') then raise exception 'Not allowed'; end if;
  select * into j from public.jobs where number = p_number;
  if not found then raise exception 'JOB-% isn''t in the system', lpad(p_number::text, 6, '0'); end if;
  select * into o from public.orders where id = j.order_id;
  select full_name into v_tech from public.profiles where id = o.tech_id;
  select coalesce(jsonb_agg(jsonb_build_object('item_id', x.item_id, 'qty', x.q, 'build', x.b > 0) order by x.b desc, x.item_id), '[]')
    into v_lines
    from (select u.item_id, sum(u.q) q, sum(u.b) b from (
            select ji.item_id, ji.qty q, 0::numeric b from public.job_items ji where ji.job_id = j.id and ji.item_id is not null
            union all
            select m.item_id, m.qty_out, m.qty_out from public.job_build_material(j.id) m
             where m.qty_out > 0 and public.job_build_moves_on_load(j.id)
          ) u group by u.item_id having sum(u.q) > 0) x;
  return jsonb_build_object(
    'job_id', j.id, 'job_ref', 'O-' || lpad(o.number::text, 4, '0') || ' job ' || j.seq,
    'customer_name', o.customer_name, 'address', o.address, 'install_date', o.requested_install_date,
    'tech_name', v_tech, 'order_status', o.status, 'closed_at', j.closed_at, 'lines', v_lines);
end $$;

create or replace function public.pull_job(p_job uuid, p_lines jsonb, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare j public.jobs%rowtype; o public.orders%rowtype; v_wh uuid; v_ref text; v_t uuid; v_back uuid; v_lines jsonb;
begin
  if not public.has_role('tech','shop','manager','owner') then raise exception 'Not allowed'; end if;
  select * into j from public.jobs where id = p_job for update;
  if not found then raise exception 'Job not found'; end if;
  if j.closed_at is not null then raise exception 'This job was already pulled'; end if;
  select * into o from public.orders where id = j.order_id for update;
  if o.status = 'cancelled' then raise exception 'This order was cancelled'; end if;
  select id into v_wh from public.locations where kind = 'warehouse' and active order by sort limit 1;
  v_ref := 'O-' || lpad(o.number::text, 4, '0') || ' job ' || j.seq;

  select coalesce(jsonb_agg(jsonb_build_object('item_id', (l->>'item_id')::uuid, 'qty', (l->>'qty')::numeric)), '[]') into v_lines
    from jsonb_array_elements(coalesce(p_lines, '[]')) l where (l->>'qty')::numeric > 0;

  if jsonb_array_length(v_lines) > 0 then
    insert into public.tickets (type, status, from_location_id, to_location_id, job_ref, note, created_by)
    values ('job', 'applied', v_wh, null, v_ref || coalesce(' · ' || nullif(o.customer_name, ''), ''), nullif(trim(p_note), ''), auth.uid())
    returning id into v_t;
    insert into public.ticket_lines (ticket_id, item_id, qty)
    select v_t, (l->>'item_id')::uuid, sum((l->>'qty')::numeric) from jsonb_array_elements(v_lines) l group by 2;
  end if;

  -- Parts the build's Swap/Remove lines take out of base units go back on the shelf, once per job.
  if j.build_return_ticket_id is null and public.job_build_moves_on_load(p_job)
     and exists (select 1 from public.job_build_material(p_job) where qty_back > 0) then
    insert into public.tickets (type, status, from_location_id, to_location_id, job_ref, note, created_by)
    values ('build', 'applied', null, v_wh, v_ref, 'Swapped/removed parts back to stock (job pull)', auth.uid()) returning id into v_back;
    insert into public.ticket_lines (ticket_id, item_id, qty) select v_back, item_id, qty_back from public.job_build_material(p_job) where qty_back > 0;
  end if;

  update public.jobs set closed_at = now(), closed_by = auth.uid(), closed_ticket_id = v_t,
         build_return_ticket_id = coalesce(build_return_ticket_id, v_back) where id = p_job;
  if not exists (select 1 from public.jobs where order_id = o.id and closed_at is null) then
    update public.orders set status = 'installed' where id = o.id;
  end if;
  return jsonb_build_object('ticket_id', v_t, 'job_ref', v_ref,
    'order_installed', not exists (select 1 from public.jobs where order_id = o.id and closed_at is null));
end $$;

revoke all on function public.job_parts(bigint) from public, anon;
revoke all on function public.pull_job(uuid, jsonb, text) from public, anon;
grant execute on function public.job_parts(bigint) to authenticated;
grant execute on function public.pull_job(uuid, jsonb, text) to authenticated;

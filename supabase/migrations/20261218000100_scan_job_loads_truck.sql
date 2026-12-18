-- Scan job, two steps:
--   1) Load: checked parts move Warehouse → the scanner's truck (or the truck a manager picks), job_ref = the job.
--   2) Close: scanning the same label again lists what was loaded; checked parts come off that truck as used.
-- Unchecked parts at close stay on the truck as truck stock.
alter table public.jobs add column if not exists loaded_at timestamptz;
alter table public.jobs add column if not exists loaded_by uuid references public.profiles(id);
alter table public.jobs add column if not exists loaded_truck_id uuid references public.locations(id);
alter table public.jobs add column if not exists loaded_ticket_id uuid references public.tickets(id);

create or replace function public.job_parts(p_number bigint)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare j public.jobs%rowtype; o public.orders%rowtype; v_tech text; v_lines jsonb; v_ref text; v_truck text;
begin
  if not public.has_role('tech','shop','manager','owner') then raise exception 'Not allowed'; end if;
  select * into j from public.jobs where number = p_number;
  if not found then raise exception 'JOB-% isn''t in the system', lpad(p_number::text, 6, '0'); end if;
  select * into o from public.orders where id = j.order_id;
  select full_name into v_tech from public.profiles where id = o.tech_id;
  v_ref := 'O-' || lpad(o.number::text, 4, '0') || ' job ' || j.seq;
  if j.loaded_at is not null then
    select name into v_truck from public.locations where id = j.loaded_truck_id;
    -- What's on the truck for this job: loads minus returns tagged with the job.
    select coalesce(jsonb_agg(jsonb_build_object('item_id', x.item_id, 'qty', x.q, 'build', false) order by x.item_id), '[]') into v_lines
      from (select tl.item_id, sum(case when t.type = 'load' then tl.qty else -tl.qty end) q
              from public.tickets t join public.ticket_lines tl on tl.ticket_id = t.id
             where t.job_ref = v_ref and t.status = 'applied' and t.reversed_by_ticket_id is null and t.type in ('load','return')
               and ((t.type = 'load' and t.to_location_id = j.loaded_truck_id) or (t.type = 'return' and t.from_location_id = j.loaded_truck_id))
             group by tl.item_id having sum(case when t.type = 'load' then tl.qty else -tl.qty end) > 0) x;
  else
    select coalesce(jsonb_agg(jsonb_build_object('item_id', x.item_id, 'qty', x.q, 'build', x.b > 0) order by x.b desc, x.item_id), '[]') into v_lines
      from (select u.item_id, sum(u.q) q, sum(u.b) b from (
              select ji.item_id, ji.qty q, 0::numeric b from public.job_items ji where ji.job_id = j.id and ji.item_id is not null
              union all
              select m.item_id, m.qty_out, m.qty_out from public.job_build_material(j.id) m
               where m.qty_out > 0 and public.job_build_moves_on_load(j.id)
            ) u group by u.item_id having sum(u.q) > 0) x;
  end if;
  return jsonb_build_object(
    'job_id', j.id, 'job_ref', v_ref,
    'customer_name', o.customer_name, 'address', o.address, 'install_date', o.requested_install_date,
    'tech_name', v_tech, 'order_status', o.status, 'closed_at', j.closed_at,
    'loaded_at', j.loaded_at, 'loaded_truck_id', j.loaded_truck_id, 'loaded_truck', v_truck, 'lines', v_lines);
end $$;

-- Step 1: load the checked parts onto a truck.
drop function if exists public.pull_job(uuid, jsonb, text);
create or replace function public.pull_job(p_job uuid, p_lines jsonb, p_truck uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare j public.jobs%rowtype; o public.orders%rowtype; v_wh uuid; v_truck uuid; v_ref text; v_t uuid; v_back uuid; v_lines jsonb;
begin
  if not public.has_role('tech','shop','manager','owner') then raise exception 'Not allowed'; end if;
  v_truck := coalesce(case when public.is_manager() then p_truck end, public.my_truck(), p_truck);
  if v_truck is null or not exists (select 1 from public.locations where id = v_truck and kind = 'truck' and active) then
    raise exception 'Pick the truck these parts are going on';
  end if;
  if not public.is_manager() and public.my_truck() is not null and v_truck <> public.my_truck() then
    raise exception 'You can only load your own truck';
  end if;
  select * into j from public.jobs where id = p_job for update;
  if not found then raise exception 'Job not found'; end if;
  if j.closed_at is not null then raise exception 'This job is already closed'; end if;
  if j.loaded_at is not null then raise exception 'This job is already loaded. Scan it again to close it.'; end if;
  select * into o from public.orders where id = j.order_id for update;
  if o.status = 'cancelled' then raise exception 'This order was cancelled'; end if;
  select id into v_wh from public.locations where kind = 'warehouse' and active order by sort limit 1;
  v_ref := 'O-' || lpad(o.number::text, 4, '0') || ' job ' || j.seq;

  select coalesce(jsonb_agg(jsonb_build_object('item_id', (l->>'item_id')::uuid, 'qty', (l->>'qty')::numeric)), '[]') into v_lines
    from jsonb_array_elements(coalesce(p_lines, '[]')) l where (l->>'qty')::numeric > 0;
  if jsonb_array_length(v_lines) = 0 then
    if not exists (select 1 from public.job_loaded_qty(v_ref) where qty > 0) then raise exception 'Check at least one part to load'; end if;
  else
  insert into public.tickets (type, status, from_location_id, to_location_id, job_ref, note, created_by)
  values ('load', 'applied', v_wh, v_truck, v_ref, 'Scan job load' || coalesce(' · ' || nullif(o.customer_name, ''), ''), auth.uid())
  returning id into v_t;
  insert into public.ticket_lines (ticket_id, item_id, qty)
  select v_t, (l->>'item_id')::uuid, sum((l->>'qty')::numeric) from jsonb_array_elements(v_lines) l group by 2;
  end if;

  -- Parts the build's Swap/Remove lines take out of base units go back on the shelf, once per job.
  if j.build_return_ticket_id is null and public.job_build_moves_on_load(p_job)
     and exists (select 1 from public.job_build_material(p_job) where qty_back > 0) then
    insert into public.tickets (type, status, from_location_id, to_location_id, job_ref, note, created_by)
    values ('build', 'applied', null, v_wh, v_ref, 'Swapped/removed parts back to stock (job load)', auth.uid()) returning id into v_back;
    insert into public.ticket_lines (ticket_id, item_id, qty) select v_back, item_id, qty_back from public.job_build_material(p_job) where qty_back > 0;
  end if;

  update public.jobs set loaded_at = now(), loaded_by = auth.uid(), loaded_truck_id = v_truck, loaded_ticket_id = v_t,
         build_return_ticket_id = coalesce(build_return_ticket_id, v_back) where id = p_job;
  return jsonb_build_object('ticket_id', v_t, 'job_ref', v_ref, 'truck', (select name from public.locations where id = v_truck));
end $$;

-- Step 2: close the job; checked parts come off the truck it was loaded on.
create or replace function public.close_pulled_job(p_job uuid, p_lines jsonb, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare j public.jobs%rowtype; o public.orders%rowtype; v_ref text; v_t uuid; v_lines jsonb;
begin
  if not public.has_role('tech','shop','manager','owner') then raise exception 'Not allowed'; end if;
  select * into j from public.jobs where id = p_job for update;
  if not found then raise exception 'Job not found'; end if;
  if j.closed_at is not null then raise exception 'This job is already closed'; end if;
  if j.loaded_at is null then raise exception 'Load this job before closing it'; end if;
  select * into o from public.orders where id = j.order_id for update;
  v_ref := 'O-' || lpad(o.number::text, 4, '0') || ' job ' || j.seq;
  select coalesce(jsonb_agg(jsonb_build_object('item_id', (l->>'item_id')::uuid, 'qty', (l->>'qty')::numeric)), '[]') into v_lines
    from jsonb_array_elements(coalesce(p_lines, '[]')) l where (l->>'qty')::numeric > 0;
  if jsonb_array_length(v_lines) > 0 then
    insert into public.tickets (type, status, from_location_id, to_location_id, job_ref, note, created_by)
    values ('job', 'applied', j.loaded_truck_id, null, v_ref || coalesce(' · ' || nullif(o.customer_name, ''), ''), nullif(trim(p_note), ''), auth.uid())
    returning id into v_t;
    insert into public.ticket_lines (ticket_id, item_id, qty)
    select v_t, (l->>'item_id')::uuid, sum((l->>'qty')::numeric) from jsonb_array_elements(v_lines) l group by 2;
  end if;
  update public.jobs set closed_at = now(), closed_by = auth.uid(), closed_ticket_id = v_t where id = p_job;
  if not exists (select 1 from public.jobs where order_id = o.id and closed_at is null) then
    update public.orders set status = 'installed' where id = o.id;
  end if;
  return jsonb_build_object('ticket_id', v_t, 'job_ref', v_ref,
    'order_installed', not exists (select 1 from public.jobs where order_id = o.id and closed_at is null));
end $$;

revoke all on function public.pull_job(uuid, jsonb, uuid) from public, anon;
revoke all on function public.close_pulled_job(uuid, jsonb, text) from public, anon;
grant execute on function public.pull_job(uuid, jsonb, uuid) to authenticated;
grant execute on function public.close_pulled_job(uuid, jsonb, text) to authenticated;

-- Open jobs: loaded onto a truck, not closed yet. Close a job lists these to pick from.
create or replace function public.open_jobs(p_truck uuid default null)
returns table(job_number bigint, job_ref text, customer_name text, address text, truck text, truck_id uuid, loaded_at timestamptz)
language sql stable security definer set search_path = public as $$
  select j.number, 'O-' || lpad(o.number::text, 4, '0') || ' job ' || j.seq, o.customer_name, o.address, l.name, l.id, j.loaded_at
    from public.jobs j join public.orders o on o.id = j.order_id join public.locations l on l.id = j.loaded_truck_id
   where j.loaded_at is not null and j.closed_at is null and o.status <> 'cancelled'
     and (p_truck is null or j.loaded_truck_id = p_truck)
     and public.has_role('tech','shop','manager','owner')
   order by j.loaded_at
$$;
revoke all on function public.open_jobs(uuid) from public, anon;
grant execute on function public.open_jobs(uuid) to authenticated;

-- Already-loaded parts (e.g. an earlier Load truck ticket for the job) aren't offered again.
create or replace function public.job_loaded_qty(p_ref text)
returns table(item_id uuid, qty numeric, truck_id uuid) language sql stable security definer set search_path = public as $$
  select tl.item_id, sum(case when t.type = 'load' then tl.qty else -tl.qty end),
         (array_agg(case when t.type = 'load' then t.to_location_id else t.from_location_id end order by t.created_at desc))[1]
    from public.tickets t join public.ticket_lines tl on tl.ticket_id = t.id
   where t.job_ref = p_ref and t.status = 'applied' and t.reversed_by_ticket_id is null and t.type in ('load','return')
   group by tl.item_id
$$;
revoke all on function public.job_loaded_qty(text) from public, anon;

create or replace function public.job_parts(p_number bigint)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare j public.jobs%rowtype; o public.orders%rowtype; v_tech text; v_lines jsonb; v_ref text; v_truck text;
begin
  if not public.has_role('tech','shop','manager','owner') then raise exception 'Not allowed'; end if;
  select * into j from public.jobs where number = p_number;
  if not found then raise exception 'JOB-% isn''t in the system', lpad(p_number::text, 6, '0'); end if;
  select * into o from public.orders where id = j.order_id;
  select full_name into v_tech from public.profiles where id = o.tech_id;
  v_ref := 'O-' || lpad(o.number::text, 4, '0') || ' job ' || j.seq;
  if j.loaded_at is not null then
    select name into v_truck from public.locations where id = j.loaded_truck_id;
    select coalesce(jsonb_agg(jsonb_build_object('item_id', x.item_id, 'qty', x.qty, 'build', false) order by x.item_id), '[]') into v_lines
      from public.job_loaded_qty(v_ref) x where x.qty > 0;
  else
    -- Still to load: the job's parts minus anything already loaded for it.
    select coalesce(jsonb_agg(jsonb_build_object('item_id', x.item_id, 'qty', x.q, 'build', x.b > 0) order by x.b desc, x.item_id), '[]') into v_lines
      from (select u.item_id, sum(u.q) - coalesce(max(ld.qty), 0) q, sum(u.b) b from (
              select ji.item_id, ji.qty q, 0::numeric b from public.job_items ji where ji.job_id = j.id and ji.item_id is not null
              union all
              select m.item_id, m.qty_out, m.qty_out from public.job_build_material(j.id) m
               where m.qty_out > 0 and public.job_build_moves_on_load(j.id)
            ) u left join public.job_loaded_qty(v_ref) ld on ld.item_id = u.item_id
            group by u.item_id having sum(u.q) - coalesce(max(ld.qty), 0) > 0) x;
  end if;
  return jsonb_build_object(
    'job_id', j.id, 'job_ref', v_ref,
    'customer_name', o.customer_name, 'address', o.address, 'install_date', o.requested_install_date,
    'tech_name', v_tech, 'order_status', o.status, 'closed_at', j.closed_at,
    'loaded_at', j.loaded_at, 'loaded_truck_id', j.loaded_truck_id, 'loaded_truck', v_truck,
    'already_loaded', (select coalesce(sum(qty), 0) from public.job_loaded_qty(v_ref) where qty > 0),
    'lines', v_lines);
end $$;

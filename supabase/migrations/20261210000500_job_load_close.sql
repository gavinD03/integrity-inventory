-- Split stock flow: the shop build takes only the head/tank build parts; install materials on the job
-- (pipe, fittings, pumps…) go warehouse → truck when the tech loads the job, and truck → job when they close it.
alter table public.jobs
  add column if not exists closed_at timestamptz,
  add column if not exists closed_by uuid references public.profiles(id),
  add column if not exists closed_ticket_id uuid references public.tickets(id);

create or replace function public.job_ref(p_job uuid) returns text
language sql stable security definer set search_path = public as $$
  select 'O-' || lpad(o.number::text, 4, '0') || ' job ' || j.seq from public.jobs j join public.orders o on o.id = j.order_id where j.id = p_job
$$;

-- Build parts only: everything on the job's components (heads, tanks, swaps), not the job's install materials.
create or replace function public.job_build_material(p_job uuid)
returns table(item_id uuid, qty_out numeric, qty_back numeric)
language sql stable set search_path = public as $$
  with lines as (
    select c.base_item_id as item_id, c.base_qty as q_out, 0::numeric as q_back
      from public.job_components jc join public.components c on c.id = jc.component_id
     where jc.job_id = p_job and c.base_item_id is not null
    union all
    select cp.item_id, cp.qty, 0 from public.job_components jc join public.component_parts cp on cp.component_id = jc.component_id
     where jc.job_id = p_job and cp.action in ('add','swap')
    union all
    select cp.returns_item_id, 0, cp.qty from public.job_components jc join public.component_parts cp on cp.component_id = jc.component_id
     where jc.job_id = p_job and cp.action = 'swap'
    union all
    select cp.item_id, 0, cp.qty from public.job_components jc join public.component_parts cp on cp.component_id = jc.component_id
     where jc.job_id = p_job and cp.action = 'remove'
  )
  select item_id, sum(q_out), sum(q_back) from lines where item_id is not null group by item_id
$$;

create or replace function public.post_build(p_job uuid, p_mode text, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  j public.jobs%rowtype; o public.orders%rowtype; v_wh uuid; v_build uuid;
  v_out uuid; v_back uuid; v_ref text; v_move boolean;
begin
  if not public.has_role('shop','manager','owner') then raise exception 'Only the shop or the inventory manager can post builds'; end if;
  if p_mode not in ('build_now','already_built') then raise exception 'Invalid build mode'; end if;
  select * into j from public.jobs where id = p_job for update;
  if not found then raise exception 'Job not found'; end if;
  select * into o from public.orders where id = j.order_id;
  if o.status = 'cancelled' then raise exception 'This order was cancelled'; end if;
  if exists (select 1 from public.builds where job_id = p_job and reversed_at is null) then raise exception 'This job was already built'; end if;
  select id into v_wh from public.locations where kind = 'warehouse' and active order by sort limit 1;
  v_ref := 'O-' || lpad(o.number::text, 4, '0') || ' job ' || j.seq;
  v_move := p_mode = 'build_now' or (select already_built_deducts from public.app_settings where id = 1);

  if v_move then
    if exists (select 1 from public.job_build_material(p_job) where qty_out > 0) then
      insert into public.tickets (type, status, from_location_id, to_location_id, job_ref, note, created_by)
      values ('build', 'applied', v_wh, null, v_ref, coalesce(nullif(trim(p_note), ''), 'Build'), auth.uid()) returning id into v_out;
      insert into public.ticket_lines (ticket_id, item_id, qty) select v_out, item_id, qty_out from public.job_build_material(p_job) where qty_out > 0;
    end if;
    if exists (select 1 from public.job_build_material(p_job) where qty_back > 0) then
      insert into public.tickets (type, status, from_location_id, to_location_id, job_ref, note, created_by)
      values ('build', 'applied', null, v_wh, v_ref, 'Swapped/removed parts back to stock', auth.uid()) returning id into v_back;
      insert into public.ticket_lines (ticket_id, item_id, qty) select v_back, item_id, qty_back from public.job_build_material(p_job) where qty_back > 0;
    end if;
  end if;

  insert into public.builds (job_id, mode, note, out_ticket_id, return_ticket_id)
  values (p_job, p_mode, nullif(trim(p_note), ''), v_out, v_back) returning id into v_build;

  if not exists (select 1 from public.jobs jj where jj.order_id = o.id
       and not exists (select 1 from public.builds b where b.job_id = jj.id and b.reversed_at is null)) then
    update public.orders set status = 'built' where id = o.id and status in ('pending','ready','printed');
  end if;
  return jsonb_build_object('build_id', v_build, 'moved_stock', v_move and (v_out is not null or v_back is not null));
end $$;

-- Open jobs for a truck (the tech assigned to the order drives it), with install materials and what's been loaded for each.
create or replace function public.truck_jobs(p_truck uuid)
returns table(job_id uuid, job_ref text, order_id uuid, order_number bigint, customer_name text, address text, install_date date,
              order_status text, seq int, job_type text, tech_name text, built boolean, lines jsonb)
language sql stable security definer set search_path = public as $$
  select j.id, 'O-' || lpad(o.number::text, 4, '0') || ' job ' || j.seq, o.id, o.number, o.customer_name, o.address, o.requested_install_date,
         o.status, j.seq, j.job_type, p.full_name,
         exists (select 1 from public.builds b where b.job_id = j.id and b.reversed_at is null),
         coalesce((
           select jsonb_agg(jsonb_build_object('item_id', x.item_id, 'planned', x.planned, 'loaded', coalesce(ld.q, 0)) order by x.item_id)
             from (select ji.item_id, sum(ji.qty) planned from public.job_items ji where ji.job_id = j.id and ji.item_id is not null group by ji.item_id) x
             left join lateral (
               select sum(case when t.type = 'load' then tl.qty else -tl.qty end) q
                 from public.tickets t join public.ticket_lines tl on tl.ticket_id = t.id
                where t.job_ref = 'O-' || lpad(o.number::text, 4, '0') || ' job ' || j.seq and tl.item_id = x.item_id
                  and t.status = 'applied' and t.reversed_by_ticket_id is null
                  and ((t.type = 'load' and t.to_location_id = p_truck) or (t.type = 'return' and t.from_location_id = p_truck))
             ) ld on true), '[]'::jsonb)
    from public.orders o
    join public.jobs j on j.order_id = o.id
    join public.profiles p on p.id = o.tech_id
   where p.truck_id = p_truck
     and o.status in ('pending','ready','printed','built')
     and j.closed_at is null
     and (public.is_manager() or p_truck = public.my_truck())
   order by o.requested_install_date nulls last, o.number, j.seq
$$;

-- Close a job in one go: the parts used come off the truck on one job ticket, the job is marked closed,
-- and the order is marked installed when its last job closes.
create or replace function public.close_job(p_job uuid, p_lines jsonb, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare j public.jobs%rowtype; o public.orders%rowtype; v_truck uuid; v_ref text; v_t jsonb; v_tid uuid; v_lines jsonb;
begin
  select * into j from public.jobs where id = p_job for update;
  if not found then raise exception 'Job not found'; end if;
  if j.closed_at is not null then raise exception 'This job is already closed'; end if;
  select * into o from public.orders where id = j.order_id;
  if o.status = 'cancelled' then raise exception 'This order was cancelled'; end if;
  if not (public.is_manager() or o.tech_id = auth.uid()) then raise exception 'This job isn''t assigned to you'; end if;
  select truck_id into v_truck from public.profiles where id = o.tech_id;
  if v_truck is null then raise exception 'The assigned tech has no truck'; end if;
  v_ref := 'O-' || lpad(o.number::text, 4, '0') || ' job ' || j.seq;
  select coalesce(jsonb_agg(l), '[]') into v_lines from jsonb_array_elements(coalesce(p_lines, '[]')) l where (l->>'qty')::numeric > 0;
  if jsonb_array_length(v_lines) > 0 then
    v_t := public.submit_ticket('job', v_truck, null, v_lines, v_ref || coalesce(' · ' || nullif(o.customer_name, ''), ''), p_note);
    v_tid := (v_t->>'id')::uuid;
  end if;
  update public.jobs set closed_at = now(), closed_by = auth.uid(), closed_ticket_id = v_tid where id = p_job;
  if not exists (select 1 from public.jobs where order_id = o.id and closed_at is null) then
    update public.orders set status = 'installed' where id = o.id;
  end if;
  return jsonb_build_object('ticket', v_t, 'order_installed', not exists (select 1 from public.jobs where order_id = o.id and closed_at is null));
end $$;

revoke all on function public.truck_jobs(uuid) from public, anon;
revoke all on function public.close_job(uuid, jsonb, text) from public, anon;
revoke all on function public.job_ref(uuid) from public, anon;
grant execute on function public.truck_jobs(uuid) to authenticated;
grant execute on function public.close_job(uuid, jsonb, text) to authenticated;
grant execute on function public.job_ref(uuid) to authenticated;

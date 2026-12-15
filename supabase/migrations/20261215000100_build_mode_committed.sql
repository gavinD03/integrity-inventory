-- Build mode: the shop builds a system without moving stock. Its parts are committed (held for the job)
-- until the tech loads the job, which moves them warehouse → truck. Swapped/removed parts go back to the
-- warehouse at that load. Closing the job takes what was used off the truck. Verify lines never move stock.

alter table public.jobs add column if not exists build_return_ticket_id uuid references public.tickets(id);

-- True while a job's build parts still have to move with the tech: no build yet, or a build that didn't move stock
-- (Build mode, or "already built" with deducting turned off). False once a shop build already took them from stock.
create or replace function public.job_build_moves_on_load(p_job uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select not exists (select 1 from public.builds b where b.job_id = p_job and b.reversed_at is null
                       and (b.out_ticket_id is not null or b.return_ticket_id is not null))
$$;

-- Shop builds: new 'committed' mode records the build and moves nothing.
create or replace function public.post_build(p_job uuid, p_mode text, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  j public.jobs%rowtype; o public.orders%rowtype; v_wh uuid; v_build uuid;
  v_out uuid; v_back uuid; v_ref text; v_move boolean;
begin
  if not public.has_role('shop','manager','owner') then raise exception 'Only the shop or the inventory manager can post builds'; end if;
  if p_mode not in ('build_now','already_built','committed') then raise exception 'Invalid build mode'; end if;
  select * into j from public.jobs where id = p_job for update;
  if not found then raise exception 'Job not found'; end if;
  select * into o from public.orders where id = j.order_id;
  if o.status = 'cancelled' then raise exception 'This order was cancelled'; end if;
  if exists (select 1 from public.builds where job_id = p_job and reversed_at is null) then raise exception 'This job was already built'; end if;
  select id into v_wh from public.locations where kind = 'warehouse' and active order by sort limit 1;
  v_ref := 'O-' || lpad(o.number::text, 4, '0') || ' job ' || j.seq;
  v_move := case when p_mode = 'committed' then false
                 else p_mode = 'build_now' or (select already_built_deducts from public.app_settings where id = 1) end;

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

-- Truck jobs: lines now carry the build parts too (when they still move with the tech), with how many of each
-- line is build material, plus the job's Verify lines as a checklist that never moves stock.
drop function if exists public.truck_jobs(uuid);
create function public.truck_jobs(p_truck uuid)
returns table(job_id uuid, job_ref text, order_id uuid, order_number bigint, customer_name text, address text, install_date date,
              order_status text, seq int, job_type text, tech_name text, built boolean, lines jsonb, verify jsonb)
language sql stable security definer set search_path = public as $$
  select j.id, 'O-' || lpad(o.number::text, 4, '0') || ' job ' || j.seq, o.id, o.number, o.customer_name, o.address, o.requested_install_date,
         o.status, j.seq, j.job_type, p.full_name,
         exists (select 1 from public.builds b where b.job_id = j.id and b.reversed_at is null),
         coalesce((
           select jsonb_agg(jsonb_build_object('item_id', x.item_id, 'planned', x.planned, 'build', x.build, 'loaded', coalesce(ld.q, 0)) order by x.item_id)
             from (
               select u.item_id, sum(u.q) planned, sum(u.b) build from (
                 select ji.item_id, ji.qty q, 0::numeric b from public.job_items ji where ji.job_id = j.id and ji.item_id is not null
                 union all
                 select m.item_id, m.qty_out, m.qty_out from public.job_build_material(j.id) m
                  where m.qty_out > 0 and public.job_build_moves_on_load(j.id)
               ) u group by u.item_id
             ) x
             left join lateral (
               select sum(case when t.type = 'load' then tl.qty else -tl.qty end) q
                 from public.tickets t join public.ticket_lines tl on tl.ticket_id = t.id
                where t.job_ref = 'O-' || lpad(o.number::text, 4, '0') || ' job ' || j.seq and tl.item_id = x.item_id
                  and t.status = 'applied' and t.reversed_by_ticket_id is null
                  and ((t.type = 'load' and t.to_location_id = p_truck) or (t.type = 'return' and t.from_location_id = p_truck))
             ) ld on true), '[]'::jsonb),
         coalesce((
           select jsonb_agg(jsonb_build_object('item_id', cp.item_id, 'qty', cp.qty, 'label', coalesce(nullif(cp.label, ''), nullif(cp.spec, ''), c.code), 'page', c.code)
                            order by c.code, cp.line_no)
             from public.job_components jc
             join public.components c on c.id = jc.component_id
             join public.component_parts cp on cp.component_id = c.id
            where jc.job_id = j.id and cp.action = 'verify'), '[]'::jsonb)
    from public.orders o
    join public.jobs j on j.order_id = o.id
    join public.profiles p on p.id = o.tech_id
   where p.truck_id = p_truck
     and o.status in ('pending','ready','printed','built')
     and j.closed_at is null
     and (public.is_manager() or p_truck = public.my_truck())
   order by o.requested_install_date nulls last, o.number, j.seq
$$;

-- After a job load: the parts its Swap and Remove lines take out of base units go back to warehouse stock, once per job.
create or replace function public.post_job_load_returns(p_job uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare j public.jobs%rowtype; o public.orders%rowtype; v_wh uuid; v_t uuid; v_tech_truck uuid;
begin
  select * into j from public.jobs where id = p_job for update;
  if not found then raise exception 'Job not found'; end if;
  select * into o from public.orders where id = j.order_id;
  select truck_id into v_tech_truck from public.profiles where id = o.tech_id;
  if not (public.is_manager() or (v_tech_truck is not null and v_tech_truck = public.my_truck())) then
    raise exception 'Only the assigned tech or the inventory manager can load this job';
  end if;
  if j.build_return_ticket_id is not null or not public.job_build_moves_on_load(p_job)
     or not exists (select 1 from public.job_build_material(p_job) where qty_back > 0) then
    return jsonb_build_object('ticket', null);
  end if;
  select id into v_wh from public.locations where kind = 'warehouse' and active order by sort limit 1;
  insert into public.tickets (type, status, from_location_id, to_location_id, job_ref, note, created_by)
  values ('build', 'applied', null, v_wh, 'O-' || lpad(o.number::text, 4, '0') || ' job ' || j.seq, 'Swapped/removed parts back to stock (job load)', auth.uid())
  returning id into v_t;
  insert into public.ticket_lines (ticket_id, item_id, qty) select v_t, item_id, qty_back from public.job_build_material(p_job) where qty_back > 0;
  update public.jobs set build_return_ticket_id = v_t where id = p_job;
  return jsonb_build_object('ticket', v_t);
end $$;

-- Committed stock: build parts held for jobs built in Build mode that haven't been loaded yet (per item).
create or replace function public.committed_stock()
returns table(item_id uuid, qty numeric, jobs int)
language sql stable security definer set search_path = public as $$
  with held as (
    select j.id job_id, 'O-' || lpad(o.number::text, 4, '0') || ' job ' || j.seq ref, m.item_id, m.qty_out
      from public.jobs j
      join public.orders o on o.id = j.order_id
      join public.builds b on b.job_id = j.id and b.reversed_at is null and b.mode = 'committed'
      cross join lateral public.job_build_material(j.id) m
     where j.closed_at is null and o.status <> 'cancelled' and m.qty_out > 0
  ), net as (
    select h.item_id, h.job_id, greatest(h.qty_out - coalesce((
             select sum(case when t.type = 'load' then tl.qty else -tl.qty end)
               from public.tickets t join public.ticket_lines tl on tl.ticket_id = t.id
              where t.job_ref = h.ref and tl.item_id = h.item_id and t.status = 'applied' and t.reversed_by_ticket_id is null
                and t.type in ('load','return')), 0), 0) q
      from held h
  )
  select item_id, sum(q), count(distinct job_id)::int from net where q > 0 group by item_id
$$;

revoke all on function public.job_build_moves_on_load(uuid) from public, anon;
revoke all on function public.truck_jobs(uuid) from public, anon;
revoke all on function public.post_job_load_returns(uuid) from public, anon;
revoke all on function public.committed_stock() from public, anon;
grant execute on function public.job_build_moves_on_load(uuid) to authenticated;
grant execute on function public.truck_jobs(uuid) to authenticated;
grant execute on function public.post_job_load_returns(uuid) to authenticated;
grant execute on function public.committed_stock() to authenticated;

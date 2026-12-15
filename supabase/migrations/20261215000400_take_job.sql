-- Any tech can take a job by scanning its label: the order moves to them (plans change in the field).
-- Blocked when the job's parts are already loaded on another truck, so a close never deducts parts
-- from a truck that doesn't have them. Every move is logged for the manager.
create table if not exists public.job_reassignments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  job_id uuid references public.jobs(id) on delete set null,
  from_tech uuid references public.profiles(id),
  to_tech uuid not null references public.profiles(id),
  by_user uuid not null references public.profiles(id),
  at timestamptz not null default now()
);
alter table public.job_reassignments enable row level security;
drop policy if exists "managers read reassignments" on public.job_reassignments;
create policy "managers read reassignments" on public.job_reassignments for select to authenticated using (public.is_manager());

create or replace function public.take_job(p_number bigint, p_truck uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare j public.jobs%rowtype; o public.orders%rowtype; v_truck uuid; v_tech uuid; v_tech_name text;
        v_ref text; v_from text; v_other text;
begin
  if public.is_manager() and p_truck is not null then v_truck := p_truck; else v_truck := public.my_truck(); end if;
  if v_truck is null then raise exception 'You don''t have a truck, so you can''t take a job'; end if;
  select id, full_name into v_tech, v_tech_name from public.profiles where truck_id = v_truck and active order by (id = auth.uid()) desc limit 1;
  if v_tech is null then raise exception 'No tech is set up on that truck'; end if;

  select * into j from public.jobs where number = p_number for update;
  if not found then raise exception 'JOB-% isn''t a job in the system', lpad(p_number::text, 6, '0'); end if;
  select * into o from public.orders where id = j.order_id for update;
  v_ref := 'O-' || lpad(o.number::text, 4, '0') || ' job ' || j.seq;
  if j.closed_at is not null then raise exception '% is already closed', v_ref; end if;
  if o.status in ('installed','cancelled') then raise exception '% is %', v_ref, o.status; end if;
  if o.tech_id = v_tech then return jsonb_build_object('taken', false, 'job_id', j.id, 'job_ref', v_ref); end if;

  -- Parts for any job on this order already loaded on another truck stay with that truck.
  select l.name into v_other
    from public.tickets t join public.ticket_lines tl on tl.ticket_id = t.id
    join public.locations l on l.id = case when t.type = 'load' then t.to_location_id else t.from_location_id end
   where t.job_ref in (select 'O-' || lpad(o.number::text, 4, '0') || ' job ' || x.seq from public.jobs x where x.order_id = o.id)
     and t.status = 'applied' and t.reversed_by_ticket_id is null and t.type in ('load','return')
     and l.kind = 'truck' and l.id <> v_truck
   group by l.name
  having sum(case when t.type = 'load' then tl.qty else -tl.qty end) > 0
   limit 1;
  if v_other is not null then
    raise exception '%''s parts are already loaded on %. Return them to the warehouse (or transfer them to your truck), or ask the office to move it.', v_ref, v_other;
  end if;

  select full_name into v_from from public.profiles where id = o.tech_id;
  update public.orders set tech_id = v_tech where id = o.id;
  insert into public.job_reassignments (order_id, job_id, from_tech, to_tech, by_user) values (o.id, j.id, o.tech_id, v_tech, auth.uid());
  return jsonb_build_object('taken', true, 'job_id', j.id, 'job_ref', v_ref, 'from', v_from, 'to', v_tech_name);
end $$;
revoke all on function public.take_job(bigint, uuid) from public, anon;
grant execute on function public.take_job(bigint, uuid) to authenticated;

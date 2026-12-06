-- Build book + orders/jobs + builds, merged into the existing app:
--   parts            -> public.items (existing)
--   inventory ledger -> public.tickets / ticket_lines (type 'build'), so builds show in stock, audits and reorder
--   user_roles       -> profiles.role ('sales','dispatch','shop' added next to tech/manager/owner)
-- Compatibility is stored as exceptions (pairs that can NOT go together); everything else is allowed.

-- ---------- role helpers ----------
create or replace function public.has_role(variadic p_roles text[]) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select active and role::text = any(p_roles) from public.profiles where id = auth.uid()), false)
$$;
revoke execute on function public.has_role(text[]) from public, anon;
grant execute on function public.has_role(text[]) to authenticated;

-- ---------- settings ----------
alter table public.app_settings add column if not exists already_built_deducts boolean not null default false;

-- ---------- 1. build book ----------
create table public.components (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique check (code = upper(code) and code ~ '^[A-Z0-9][A-Z0-9-]*$'),  -- "H1-10", also the page barcode
  section     text not null check (section in ('finish','tank','head','brine')),
  name        text not null,
  revision    text not null default 'A',
  revised_on  date not null default current_date,
  notes       text,                       -- footer notes; presence = SEE NOTE on the build sheet
  is_none     boolean not null default false, -- F0 / B0 "none" codes
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

create table public.component_parts (
  id               uuid primary key default gen_random_uuid(),
  component_id     uuid not null references public.components(id) on delete cascade,
  line_no          int not null,
  action           text not null check (action in ('verify','swap','add','remove')),
  item_id          uuid references public.items(id),
  returns_item_id  uuid references public.items(id),
  spec             text,
  qty              numeric not null default 1 check (qty > 0),
  unique (component_id, line_no),
  check (action <> 'swap' or (item_id is not null and returns_item_id is not null)),
  check (action not in ('add','remove') or item_id is not null)
);
create index on public.component_parts (item_id);
create index on public.component_parts (returns_item_id);

create table public.component_conflicts (
  component_a uuid not null references public.components(id) on delete cascade,
  component_b uuid not null references public.components(id) on delete cascade,
  note        text,
  primary key (component_a, component_b),
  check (component_a < component_b)
);
create index on public.component_conflicts (component_b);

-- ---------- 2. orders & jobs ----------
create table public.orders (
  id                     uuid primary key default gen_random_uuid(),
  number                 bigint generated always as identity,
  customer_name          text not null,
  address                text not null,
  requested_install_date date not null,
  tech_id                uuid references public.profiles(id),
  status                 text not null default 'pending'
                           check (status in ('pending','ready','printed','built','installed','cancelled')),
  notes                  text,
  created_by             uuid references public.profiles(id) default auth.uid(),
  created_at             timestamptz not null default now()
);
create index on public.orders (status, requested_install_date);
create index on public.orders (created_by);
create index on public.orders (tech_id);

create table public.jobs (
  id              uuid primary key default gen_random_uuid(),
  number          bigint generated always as identity,   -- label barcode JOB-000123
  order_id        uuid not null references public.orders(id) on delete cascade,
  seq             int not null,
  job_type        text not null check (job_type in ('treatment','water_heater','well_pump','bladder_tank')),
  pipe1_type text, pipe1_size_in text, pipe1_length_ft numeric,
  pipe2_type text, pipe2_size_in text, pipe2_length_ft numeric,
  digging         boolean not null default false,
  pad             boolean not null default false,
  pad_size_in     text,
  wall_drill      boolean not null default false,
  wall_type       text,
  wall_hole_size_in numeric,
  water_source    text check (water_source in ('city','well')),
  goals           text[],
  house_size      text,
  water_test_photo text,
  suggested_codes text[],
  override_reason text,
  wh_fuel         text check (wh_fuel in ('gas','electric')),
  wh_gallons      int,
  wh_drain_pan    boolean,
  wh_expansion_tank boolean,
  pump_type       text,
  bladder_tank_size text,
  notes           text,
  unique (order_id, seq),
  check (not wall_drill or (wall_type is not null and wall_hole_size_in is not null))
);
create unique index jobs_number_key on public.jobs (number);

create table public.job_components (
  job_id        uuid not null references public.jobs(id) on delete cascade,
  component_id  uuid not null references public.components(id),
  section       text not null check (section in ('finish','tank','head','brine')),
  primary key (job_id, section)
);
create index on public.job_components (component_id);

create or replace function public.job_components_section() returns trigger
language plpgsql set search_path = public as $$
begin
  select section into new.section from public.components where id = new.component_id;
  if new.section is null then raise exception 'Unknown component'; end if;
  return new;
end $$;
create trigger job_components_section before insert or update on public.job_components
for each row execute function public.job_components_section();

create table public.job_items (
  id       uuid primary key default gen_random_uuid(),
  job_id   uuid not null references public.jobs(id) on delete cascade,
  item_id  uuid not null references public.items(id),
  qty      numeric not null default 1 check (qty > 0)
);
create index on public.job_items (job_id);
create index on public.job_items (item_id);

-- ---------- 3. builds ----------
create table public.builds (
  id               uuid primary key default gen_random_uuid(),
  job_id           uuid not null references public.jobs(id),
  mode             text not null check (mode in ('build_now','already_built')),
  built_by         uuid references public.profiles(id) default auth.uid(),
  built_at         timestamptz not null default now(),
  note             text,
  out_ticket_id    uuid references public.tickets(id),
  return_ticket_id uuid references public.tickets(id),
  reversed_at      timestamptz,
  reversed_by      uuid references public.profiles(id)
);
create unique index builds_one_active_per_job on public.builds (job_id) where reversed_at is null;
create index on public.builds (built_by);
create index on public.builds (reversed_by);
create index on public.builds (out_ticket_id);
create index on public.builds (return_ticket_id);

-- What a job takes out of stock and puts back (pieces, per item).
create or replace function public.job_material(p_job uuid)
returns table (item_id uuid, qty_out numeric, qty_back numeric)
language sql stable set search_path = public as $$
  with lines as (
    select cp.item_id, cp.qty as q_out, 0::numeric as q_back
      from public.job_components jc join public.component_parts cp on cp.component_id = jc.component_id
     where jc.job_id = p_job and cp.action in ('add','swap')
    union all
    select cp.returns_item_id, 0, cp.qty
      from public.job_components jc join public.component_parts cp on cp.component_id = jc.component_id
     where jc.job_id = p_job and cp.action = 'swap'
    union all
    select cp.item_id, 0, cp.qty
      from public.job_components jc join public.component_parts cp on cp.component_id = jc.component_id
     where jc.job_id = p_job and cp.action = 'remove'
    union all
    select ji.item_id, ji.qty, 0 from public.job_items ji where ji.job_id = p_job
  )
  select item_id, sum(q_out), sum(q_back) from lines where item_id is not null group by item_id
$$;

-- Scan-submit from the shop. Posts a 'build' ticket out of the warehouse and, for swaps/removes,
-- a 'build' ticket back in. "Already built" moves stock only if the setting says so.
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
  if exists (select 1 from public.builds where job_id = p_job and reversed_at is null) then
    raise exception 'This job was already built';
  end if;
  select id into v_wh from public.locations where kind = 'warehouse' and active order by sort limit 1;
  v_ref := 'O-' || lpad(o.number::text, 4, '0') || ' job ' || j.seq;
  v_move := p_mode = 'build_now' or (select already_built_deducts from public.app_settings where id = 1);

  if v_move then
    if exists (select 1 from public.job_material(p_job) where qty_out > 0) then
      insert into public.tickets (type, status, from_location_id, to_location_id, job_ref, note, created_by)
      values ('build', 'applied', v_wh, null, v_ref, coalesce(nullif(trim(p_note), ''), 'Build'), auth.uid())
      returning id into v_out;
      insert into public.ticket_lines (ticket_id, item_id, qty)
      select v_out, item_id, qty_out from public.job_material(p_job) where qty_out > 0;
    end if;
    if exists (select 1 from public.job_material(p_job) where qty_back > 0) then
      insert into public.tickets (type, status, from_location_id, to_location_id, job_ref, note, created_by)
      values ('build', 'applied', null, v_wh, v_ref, 'Swapped/removed parts back to stock', auth.uid())
      returning id into v_back;
      insert into public.ticket_lines (ticket_id, item_id, qty)
      select v_back, item_id, qty_back from public.job_material(p_job) where qty_back > 0;
    end if;
  end if;

  insert into public.builds (job_id, mode, note, out_ticket_id, return_ticket_id)
  values (p_job, p_mode, nullif(trim(p_note), ''), v_out, v_back) returning id into v_build;

  if not exists (
    select 1 from public.jobs jj where jj.order_id = o.id
       and not exists (select 1 from public.builds b where b.job_id = jj.id and b.reversed_at is null)
  ) then
    update public.orders set status = 'built' where id = o.id and status in ('pending','ready','printed');
  end if;

  return jsonb_build_object('build_id', v_build, 'moved_stock', v_move and (v_out is not null or v_back is not null));
end $$;

-- Undo a wrong scan: reverses both tickets and frees the job to be built again.
create or replace function public.reverse_build(p_build uuid) returns void
language plpgsql security definer set search_path = public as $$
declare b public.builds%rowtype;
begin
  if not public.is_manager() then raise exception 'Only the inventory manager can undo a build'; end if;
  select * into b from public.builds where id = p_build for update;
  if not found or b.reversed_at is not null then raise exception 'Build not found or already undone'; end if;
  if b.out_ticket_id is not null then perform public.reverse_ticket(b.out_ticket_id, 'Build undone'); end if;
  if b.return_ticket_id is not null then perform public.reverse_ticket(b.return_ticket_id, 'Build undone'); end if;
  update public.builds set reversed_at = now(), reversed_by = auth.uid() where id = p_build;
  update public.orders o set status = 'printed'
   where o.id = (select order_id from public.jobs where id = b.job_id) and o.status = 'built';
end $$;

-- Day-before pull list: net pieces needed for orders installing in a date range (not yet built).
create or replace function public.pull_list(p_from date, p_to date)
returns table (item_id uuid, qty_out numeric, qty_back numeric, jobs int)
language sql stable security definer set search_path = public as $$
  select m.item_id, sum(m.qty_out), sum(m.qty_back), count(distinct j.id)::int
    from public.orders o
    join public.jobs j on j.order_id = o.id
    cross join lateral public.job_material(j.id) m
   where public.has_role('dispatch','shop','manager','owner')
     and o.status in ('pending','ready','printed')
     and o.requested_install_date between p_from and p_to
     and not exists (select 1 from public.builds b where b.job_id = j.id and b.reversed_at is null)
   group by m.item_id
$$;

revoke execute on function public.post_build(uuid, text, text) from public, anon;
revoke execute on function public.reverse_build(uuid) from public, anon;
revoke execute on function public.pull_list(date, date) from public, anon;
revoke execute on function public.job_material(uuid) from public, anon;
grant execute on function public.post_build(uuid, text, text) to authenticated;
grant execute on function public.reverse_build(uuid) to authenticated;
grant execute on function public.pull_list(date, date) to authenticated;
grant execute on function public.job_material(uuid) to authenticated;
revoke execute on function public.job_components_section() from public, anon, authenticated;

-- ---------- security ----------
alter table public.components enable row level security;
alter table public.component_parts enable row level security;
alter table public.component_conflicts enable row level security;
alter table public.orders enable row level security;
alter table public.jobs enable row level security;
alter table public.job_components enable row level security;
alter table public.job_items enable row level security;
alter table public.builds enable row level security;

-- Build book: everyone signed in reads it; only the inventory manager/owner edits it.
create policy "read" on public.components for select to authenticated using (true);
create policy "manage" on public.components for all to authenticated using ((select public.is_manager())) with check ((select public.is_manager()));
create policy "read" on public.component_parts for select to authenticated using (true);
create policy "manage" on public.component_parts for all to authenticated using ((select public.is_manager())) with check ((select public.is_manager()));
create policy "read" on public.component_conflicts for select to authenticated using (true);
create policy "manage" on public.component_conflicts for all to authenticated using ((select public.is_manager())) with check ((select public.is_manager()));

-- Orders: sales sees and edits only their own pending orders; dispatch, shop and managers see all;
-- the assigned tech sees their own orders.
create or replace function public.can_see_order(p_order uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.has_role('dispatch','shop','manager','owner')
      or exists (select 1 from public.orders o where o.id = p_order and (o.created_by = auth.uid() or o.tech_id = auth.uid()))
$$;
create or replace function public.can_edit_order(p_order uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.has_role('dispatch','manager','owner')
      or exists (select 1 from public.orders o where o.id = p_order and o.created_by = auth.uid()
                 and o.status = 'pending' and public.has_role('sales'))
$$;
revoke execute on function public.can_see_order(uuid) from public, anon;
revoke execute on function public.can_edit_order(uuid) from public, anon;
grant execute on function public.can_see_order(uuid) to authenticated;
grant execute on function public.can_edit_order(uuid) to authenticated;

create policy "see" on public.orders for select to authenticated using ((select public.can_see_order(id)));
create policy "create" on public.orders for insert to authenticated
  with check ((select public.has_role('sales','dispatch','manager','owner')) and created_by = (select auth.uid()));
create policy "edit" on public.orders for update to authenticated
  using ((select public.can_edit_order(id))) with check ((select public.can_see_order(id)));
create policy "remove" on public.orders for delete to authenticated using ((select public.can_edit_order(id)));

create policy "see" on public.jobs for select to authenticated using ((select public.can_see_order(order_id)));
create policy "edit" on public.jobs for all to authenticated using ((select public.can_edit_order(order_id))) with check ((select public.can_edit_order(order_id)));
create policy "see" on public.job_components for select to authenticated
  using (exists (select 1 from public.jobs j where j.id = job_id and (select public.can_see_order(j.order_id))));
create policy "edit" on public.job_components for all to authenticated
  using (exists (select 1 from public.jobs j where j.id = job_id and (select public.can_edit_order(j.order_id))))
  with check (exists (select 1 from public.jobs j where j.id = job_id and (select public.can_edit_order(j.order_id))));
create policy "see" on public.job_items for select to authenticated
  using (exists (select 1 from public.jobs j where j.id = job_id and (select public.can_see_order(j.order_id))));
create policy "edit" on public.job_items for all to authenticated
  using (exists (select 1 from public.jobs j where j.id = job_id and (select public.can_edit_order(j.order_id))))
  with check (exists (select 1 from public.jobs j where j.id = job_id and (select public.can_edit_order(j.order_id))));

-- Builds: read by shop/dispatch/managers and the order's people; written only through post_build/reverse_build.
create policy "see" on public.builds for select to authenticated
  using (exists (select 1 from public.jobs j where j.id = job_id and (select public.can_see_order(j.order_id))));

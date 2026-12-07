-- Complete systems: a named set of head/tank/finish/brine components plus extra stock items.
-- Picking a system on a treatment job copies its components and items onto the job (editable there).
create table public.systems (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique check (code = upper(code) and code ~ '^[A-Z0-9][A-Z0-9-]*$'),
  name        text not null,
  notes       text,
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

create table public.system_components (
  system_id     uuid not null references public.systems(id) on delete cascade,
  section       text not null check (section in ('finish','tank','head','brine')),
  component_id  uuid not null references public.components(id),
  primary key (system_id, section)
);
create index on public.system_components (component_id);

create table public.system_items (
  id         uuid primary key default gen_random_uuid(),
  system_id  uuid not null references public.systems(id) on delete cascade,
  item_id    uuid not null references public.items(id),
  qty        numeric not null default 1 check (qty > 0)
);
create index on public.system_items (system_id);
create index on public.system_items (item_id);

alter table public.jobs add column if not exists system_id uuid references public.systems(id);
create index if not exists jobs_system_id_idx on public.jobs (system_id);

alter table public.systems enable row level security;
alter table public.system_components enable row level security;
alter table public.system_items enable row level security;
create policy "read" on public.systems for select to authenticated using (true);
create policy "manage" on public.systems for all to authenticated using ((select public.is_manager())) with check ((select public.is_manager()));
create policy "read" on public.system_components for select to authenticated using (true);
create policy "manage" on public.system_components for all to authenticated using ((select public.is_manager())) with check ((select public.is_manager()));
create policy "read" on public.system_items for select to authenticated using (true);
create policy "manage" on public.system_items for all to authenticated using ((select public.is_manager())) with check ((select public.is_manager()));

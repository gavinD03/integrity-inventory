-- Forecast recommendations the warehouse manager approved or declined.
create table if not exists public.forecast_decisions (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.items(id) on delete cascade,
  decision text not null check (decision in ('approved', 'declined')),
  old_usage numeric,
  new_usage numeric not null,
  new_sd numeric,
  decided_by uuid references public.profiles(id),
  decided_at timestamptz not null default now()
);
create index if not exists forecast_decisions_item on public.forecast_decisions(item_id, decided_at desc);
alter table public.forecast_decisions enable row level security;
drop policy if exists "managers read" on public.forecast_decisions;
create policy "managers read" on public.forecast_decisions for select using ((select public.is_manager()));

-- Approve = write the forecast usage to the item (min/max follow); decline = just record it.
create or replace function public.decide_forecast(p_item uuid, p_decision text, p_usage numeric, p_sd numeric default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_old numeric;
begin
  if not public.is_manager() then raise exception 'Only the warehouse manager can approve forecasts'; end if;
  if p_decision not in ('approved', 'declined') then raise exception 'Approve or decline'; end if;
  if p_usage is null or p_usage < 0 then raise exception 'Usage must be zero or more'; end if;
  select monthly_usage into v_old from public.items where id = p_item;
  if not found then raise exception 'Item not found'; end if;
  insert into public.forecast_decisions (item_id, decision, old_usage, new_usage, new_sd, decided_by)
  values (p_item, p_decision, v_old, p_usage, p_sd, auth.uid());
  if p_decision = 'approved' then
    update public.items
       set monthly_usage = round(p_usage, 1),
           usage_sd = coalesce(round(p_sd, 1), usage_sd),
           usage_source = 'forecast (90 days)'
     where id = p_item;
  end if;
end $$;
revoke execute on function public.decide_forecast(uuid, text, numeric, numeric) from public, anon;
grant execute on function public.decide_forecast(uuid, text, numeric, numeric) to authenticated;

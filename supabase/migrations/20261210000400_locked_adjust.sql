-- PIN-locked direct inventory edits ("set the count to X") with an email to the owner for every edit.
create extension if not exists pgcrypto with schema extensions;
create extension if not exists pg_net with schema extensions;

alter table public.app_settings
  add column if not exists adjust_pin_hash text,
  add column if not exists adjust_notify_email text not null default 'dandywater@gmail.com';

-- Private log of every locked edit: what it was, who did it, and whether the email went out.
create table if not exists public.inventory_edits (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  created_by uuid not null references public.profiles(id) default auth.uid(),
  location_id uuid not null references public.locations(id),
  reason text not null,
  lines jsonb not null,          -- [{item_id, name, sku, before, after, delta, unit_cost}]
  ticket_ids uuid[] not null default '{}',
  value_change numeric not null default 0,
  emailed_at timestamptz,
  email_error text
);
alter table public.inventory_edits enable row level security;
create policy "inventory edits: managers read" on public.inventory_edits for select to authenticated using ((select public.is_manager()));

create table if not exists public.adjust_pin_failures (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  at timestamptz not null default now()
);
alter table public.adjust_pin_failures enable row level security;

create or replace function public.adjust_pin_status() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('set', adjust_pin_hash is not null, 'notify', adjust_notify_email) from public.app_settings where id = 1 and public.is_manager();
$$;

-- First time: p_old is ignored. After that the old PIN is required to change it.
create or replace function public.set_adjust_pin(p_old text, p_new text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare v_hash text;
begin
  if not public.is_manager() then raise exception 'Only the inventory manager can set the PIN'; end if;
  if p_new is null or p_new !~ '^[0-9]{4,8}$' then raise exception 'PIN must be 4 to 8 digits'; end if;
  select adjust_pin_hash into v_hash from public.app_settings where id = 1;
  if v_hash is not null and (p_old is null or crypt(p_old, v_hash) <> v_hash) then raise exception 'Current PIN is wrong'; end if;
  update public.app_settings set adjust_pin_hash = crypt(p_new, gen_salt('bf')) where id = 1;
end $$;

-- p_lines: [{item_id, count}] = the real count at p_location. Posts adjust tickets for the differences.
create or replace function public.locked_adjust(p_pin text, p_location uuid, p_lines jsonb, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  v_hash text; v_fails int; v_l jsonb; v_item public.items%rowtype; v_before numeric; v_after numeric; v_d numeric;
  v_in jsonb := '[]'; v_out jsonb := '[]'; v_log jsonb := '[]'; v_tickets uuid[] := '{}'; v_t jsonb; v_val numeric := 0; v_id uuid;
begin
  if not public.is_manager() then raise exception 'Only the inventory manager can edit inventory'; end if;
  select adjust_pin_hash into v_hash from public.app_settings where id = 1;
  if v_hash is null then return jsonb_build_object('error', 'Set an adjustment PIN first'); end if;
  select count(*) into v_fails from public.adjust_pin_failures where user_id = auth.uid() and at > now() - interval '15 minutes';
  if v_fails >= 5 then return jsonb_build_object('error', 'Too many wrong PINs. Locked for 15 minutes.'); end if;
  if p_pin is null or crypt(p_pin, v_hash) <> v_hash then
    insert into public.adjust_pin_failures (user_id) values (auth.uid());
    return jsonb_build_object('error', format('Wrong PIN (%s of 5 tries)', v_fails + 1));
  end if;
  if nullif(trim(p_reason), '') is null then raise exception 'Give a reason'; end if;
  if not exists (select 1 from public.locations where id = p_location and active) then raise exception 'Pick a location'; end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'Add at least one item'; end if;

  for v_l in select * from jsonb_array_elements(p_lines) loop
    v_after := (v_l->>'count')::numeric;
    if v_after is null or v_after < 0 then raise exception 'Counts must be 0 or more'; end if;
    select * into v_item from public.items where id = (v_l->>'item_id')::uuid;
    if not found then raise exception 'Unknown item'; end if;
    select coalesce(sum(s.qty), 0) into v_before from public.stock_by_location() s where s.item_id = v_item.id and s.location_id = p_location;
    v_d := v_after - v_before;
    if v_d = 0 then continue; end if;
    if v_d > 0 then v_in := v_in || jsonb_build_object('item_id', v_item.id, 'qty', v_d);
    else v_out := v_out || jsonb_build_object('item_id', v_item.id, 'qty', -v_d); end if;
    v_val := v_val + v_d * coalesce(nullif(v_item.unit_cost, 0), 0);
    v_log := v_log || jsonb_build_object('item_id', v_item.id, 'name', v_item.name, 'sku', v_item.sku, 'before', v_before, 'after', v_after, 'delta', v_d, 'unit_cost', v_item.unit_cost);
  end loop;
  if jsonb_array_length(v_log) = 0 then return jsonb_build_object('error', 'Nothing changed: every count already matches'); end if;

  if jsonb_array_length(v_in) > 0 then
    v_t := public.submit_ticket('adjust', null, p_location, v_in, null, 'Locked edit: ' || trim(p_reason));
    v_tickets := v_tickets || (v_t->>'id')::uuid;
  end if;
  if jsonb_array_length(v_out) > 0 then
    v_t := public.submit_ticket('adjust', p_location, null, v_out, null, 'Locked edit: ' || trim(p_reason));
    v_tickets := v_tickets || (v_t->>'id')::uuid;
  end if;
  insert into public.inventory_edits (location_id, reason, lines, ticket_ids, value_change)
  values (p_location, trim(p_reason), v_log, v_tickets, v_val) returning id into v_id;
  return jsonb_build_object('id', v_id, 'changed', jsonb_array_length(v_log), 'value_change', v_val);
end $$;

revoke all on function public.set_adjust_pin(text, text) from public, anon;
revoke all on function public.locked_adjust(text, uuid, jsonb, text) from public, anon;
revoke all on function public.adjust_pin_status() from public, anon;
grant execute on function public.set_adjust_pin(text, text) to authenticated;
grant execute on function public.locked_adjust(text, uuid, jsonb, text) to authenticated;
grant execute on function public.adjust_pin_status() to authenticated;

-- Every logged edit triggers the email from the database, so closing the page can't skip it.
create or replace function public.inventory_edit_notify() returns trigger
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform net.http_post(
    url := 'https://tcevsrqvdfakyofqebkn.supabase.co/functions/v1/notify-adjustment',
    body := jsonb_build_object('id', new.id),
    headers := '{"Content-Type":"application/json"}'::jsonb);
  return new;
end $$;
drop trigger if exists inventory_edits_notify on public.inventory_edits;
create trigger inventory_edits_notify after insert on public.inventory_edits for each row execute function public.inventory_edit_notify();
revoke all on function public.inventory_edit_notify() from public, anon, authenticated;

-- One person can hold several roles. `role` stays the primary role;
-- `extra_roles` adds tech / sales / dispatch / shop on top.
-- Warehouse manager and owner stay primary-only (they already see everything).

alter table public.profiles
  add column if not exists extra_roles public.user_role[] not null default '{}';

alter table public.profiles drop constraint if exists profiles_extra_roles_check;
alter table public.profiles add constraint profiles_extra_roles_check
  check (extra_roles <@ array['tech','sales','dispatch','shop']::public.user_role[]);

create or replace function public.has_role(variadic p_roles text[])
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((
    select active and (role::text = any(p_roles) or extra_roles && p_roles::public.user_role[])
      from public.profiles where id = auth.uid()), false)
$$;

drop function if exists public.people_directory();
create function public.people_directory()
returns table(id uuid, full_name text, role text, roles text[], truck_id uuid)
language sql stable security definer set search_path = public as $$
  select p.id, p.full_name, p.role::text,
         array(select distinct r from unnest(array[p.role::text] || p.extra_roles::text[]) r),
         p.truck_id
    from public.profiles p
   where p.active and public.has_role('sales','dispatch','shop','manager','owner')
   order by p.full_name
$$;
grant execute on function public.people_directory() to authenticated;

drop function if exists public.update_profile(uuid, public.user_role, uuid, text);
create function public.update_profile(p_user uuid, p_role public.user_role, p_truck uuid, p_name text,
                                      p_extra_roles public.user_role[] default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_me public.user_role; v_target public.user_role; v_extra public.user_role[];
begin
  select role into v_me from public.profiles where id = auth.uid();
  if v_me not in ('manager','owner') then raise exception 'Only the warehouse manager can edit users'; end if;
  select role into v_target from public.profiles where id = p_user;
  if v_target is null then raise exception 'User not found'; end if;
  if (p_role = 'owner' or v_target = 'owner') and v_me <> 'owner' then
    raise exception 'Only an owner can change owner accounts';
  end if;
  if v_target = 'owner' and p_role <> 'owner'
     and (select count(*) from public.profiles where role = 'owner') <= 1 then
    raise exception 'There must be at least one owner';
  end if;
  if p_truck is not null and not exists (select 1 from public.locations where id = p_truck and kind = 'truck') then
    raise exception 'Pick a truck';
  end if;
  if p_extra_roles is not null then
    if not p_extra_roles <@ array['tech','sales','dispatch','shop']::public.user_role[] then
      raise exception 'Extra roles can be tech, sales, dispatch or shop';
    end if;
    select coalesce(array_agg(distinct r), '{}') into v_extra from unnest(p_extra_roles) r where r <> p_role;
  end if;
  update public.profiles
     set role = p_role, truck_id = p_truck,
         full_name = coalesce(nullif(trim(p_name), ''), full_name),
         extra_roles = coalesce(v_extra, array(select r from unnest(extra_roles) r where r <> p_role))
   where id = p_user;
end $$;
grant execute on function public.update_profile(uuid, public.user_role, uuid, text, public.user_role[]) to authenticated;

-- submit_ticket: decide the ticket rules from all of a person's roles.
-- Manager/owner = full access; anyone holding tech (primary or extra) = tech rules;
-- everyone else (sales/dispatch/shop only) cannot submit stock tickets.
do $do$
declare v_def text;
begin
  v_def := pg_get_functiondef('public.submit_ticket'::regproc);
  v_def := replace(v_def,
    $o$  if v_role is null then raise exception 'Not signed in'; end if;$o$,
    $n$  if v_role is null then raise exception 'Not signed in'; end if;
  if public.is_manager() then v_role := 'manager';
  elsif public.has_role('tech') then v_role := 'tech';
  else raise exception 'Only techs and the warehouse manager can move stock';
  end if;$n$);
  if position('has_role(''tech'')' in v_def) = 0 then raise exception 'submit_ticket patch did not apply'; end if;
  execute v_def;
end $do$;

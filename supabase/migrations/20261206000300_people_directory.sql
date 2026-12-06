-- Names and roles only (no emails), for assigning techs to orders and showing who built what.
create or replace function public.people_directory()
returns table (id uuid, full_name text, role text, truck_id uuid)
language sql stable security definer set search_path = public as $$
  select p.id, p.full_name, p.role::text, p.truck_id
    from public.profiles p
   where p.active and public.has_role('sales','dispatch','shop','manager','owner')
   order by p.full_name
$$;
revoke execute on function public.people_directory() from public, anon;
grant execute on function public.people_directory() to authenticated;

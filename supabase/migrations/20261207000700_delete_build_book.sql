-- Delete a build-book page or system only when nothing uses it; otherwise archive it (active = false).
create or replace function public.delete_component(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_jobs int; v_sys text;
begin
  if not public.is_manager() then raise exception 'Only the warehouse manager can delete build-book pages'; end if;
  select count(distinct job_id) into v_jobs from public.job_components where component_id = p_id;
  if v_jobs > 0 then
    raise exception 'Used on % job(s), so it stays for their records. Archive it instead.', v_jobs;
  end if;
  select string_agg(distinct s.code, ', ') into v_sys
    from public.system_components sc join public.systems s on s.id = sc.system_id where sc.component_id = p_id;
  if v_sys is not null then
    raise exception 'Part of system(s) %. Take it out of those systems first, or archive it.', v_sys;
  end if;
  delete from public.components where id = p_id;
  if not found then raise exception 'Page not found'; end if;
end $$;

create or replace function public.delete_system(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_jobs int;
begin
  if not public.is_manager() then raise exception 'Only the warehouse manager can delete systems'; end if;
  select count(*) into v_jobs from public.jobs where system_id = p_id;
  if v_jobs > 0 then
    raise exception 'Used on % job(s), so it stays for their records. Archive it instead.', v_jobs;
  end if;
  delete from public.systems where id = p_id;
  if not found then raise exception 'System not found'; end if;
end $$;

revoke execute on function public.delete_component(uuid) from public, anon;
revoke execute on function public.delete_system(uuid) from public, anon;
grant execute on function public.delete_component(uuid) to authenticated;
grant execute on function public.delete_system(uuid) to authenticated;

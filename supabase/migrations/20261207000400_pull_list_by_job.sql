-- Pull list broken out per order and job (same rules as pull_list: unbuilt jobs on pending/ready/printed orders).
create or replace function public.pull_list_by_job(p_from date, p_to date)
returns table (order_id uuid, order_number bigint, customer_name text, address text, install_date date, tech_id uuid,
               job_id uuid, job_number bigint, seq int, job_type text, item_id uuid, qty_out numeric, qty_back numeric)
language sql stable security definer set search_path = public as $$
  select o.id, o.number, o.customer_name, o.address, o.requested_install_date, o.tech_id,
         j.id, j.number, j.seq, j.job_type, m.item_id, m.qty_out, m.qty_back
    from public.orders o
    join public.jobs j on j.order_id = o.id
    cross join lateral public.job_material(j.id) m
   where public.has_role('dispatch','shop','manager','owner')
     and o.status in ('pending','ready','printed')
     and o.requested_install_date between p_from and p_to
     and not exists (select 1 from public.builds b where b.job_id = j.id and b.reversed_at is null)
   order by o.requested_install_date, o.number, j.seq
$$;
revoke execute on function public.pull_list_by_job(date, date) from public, anon;
grant execute on function public.pull_list_by_job(date, date) to authenticated;

-- Build base: a head is built on a prebuilt unit (e.g. a complete WS1 valve). The base comes out of stock as one
-- item; its internal parts are never inventoried. Verify lines are a checklist only: they can't point at stock.
alter table public.components add column if not exists base_item_id uuid references public.items(id);
alter table public.components add column if not exists base_qty numeric not null default 1 check (base_qty > 0);
create index if not exists components_base_item_id_idx on public.components (base_item_id);

alter table public.component_parts add column if not exists label text;  -- what to check on a verify line
update public.component_parts set label = coalesce(label, spec), item_id = null, returns_item_id = null where action = 'verify';
alter table public.component_parts add constraint component_parts_verify_no_stock
  check (action <> 'verify' or (item_id is null and returns_item_id is null));

-- Base unit comes out with the add/swap lines; verify lines still never count.
create or replace function public.job_material(p_job uuid)
returns table (item_id uuid, qty_out numeric, qty_back numeric)
language sql stable set search_path = public as $$
  with lines as (
    select c.base_item_id as item_id, c.base_qty as q_out, 0::numeric as q_back
      from public.job_components jc join public.components c on c.id = jc.component_id
     where jc.job_id = p_job and c.base_item_id is not null
    union all
    select cp.item_id, cp.qty, 0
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

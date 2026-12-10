-- Close short: when a delivery comes in short (ordered 7, got 5), the missing pieces can be closed off
-- the order. Nothing moves in inventory; the shortfall is recorded on the line so it can be chased with the supplier.
alter table public.purchase_order_lines
  add column if not exists qty_short numeric not null default 0 check (qty_short >= 0),
  add column if not exists short_at timestamptz,
  add column if not exists short_by uuid references public.profiles(id);

-- A PO line is still expecting qty_ordered - qty_received - qty_short.
create or replace function public.po_finish_if_done(p_po uuid) returns void
language sql security definer set search_path = public as $$
  update public.purchase_orders o
     set status = case when exists (select 1 from public.purchase_order_lines l where l.po_id = o.id and l.qty_short > 0) then 'closed' else 'received' end,
         closed_at = now()
   where o.id = p_po and o.status = 'open'
     and not exists (select 1 from public.purchase_order_lines l where l.po_id = o.id and l.qty_received + l.qty_short < l.qty_ordered);
$$;

create or replace function public.close_line_short(p_line uuid, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_po uuid; v_left numeric;
begin
  if not public.is_manager() then raise exception 'Only the inventory manager can change orders'; end if;
  select l.po_id, l.qty_ordered - l.qty_received - l.qty_short into v_po, v_left
    from public.purchase_order_lines l join public.purchase_orders o on o.id = l.po_id
   where l.id = p_line and o.status = 'open' for update of l;
  if v_po is null then raise exception 'That line is not on an open order'; end if;
  if v_left <= 0 then raise exception 'Nothing left to close on that line'; end if;
  update public.purchase_order_lines set qty_short = qty_short + v_left, short_at = now(), short_by = auth.uid() where id = p_line;
  if nullif(trim(p_note), '') is not null then
    update public.purchase_orders set note = concat_ws(E'\n', note, trim(p_note)) where id = v_po;
  end if;
  perform public.po_finish_if_done(v_po);
  return jsonb_build_object('closed', v_left, 'po_id', v_po);
end $$;
revoke execute on function public.close_line_short(uuid, text) from public, anon;
grant execute on function public.close_line_short(uuid, text) to authenticated;
revoke execute on function public.po_finish_if_done(uuid) from public, anon, authenticated;

create or replace function public.receive_delivery(p_lines jsonb, p_po uuid default null, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_wh uuid; v_ticket jsonb; v_l jsonb; v_left numeric; v_take numeric; r record; v_extra int := 0;
begin
  if not public.is_manager() then raise exception 'Only the inventory manager can receive deliveries'; end if;
  select id into v_wh from public.locations where kind = 'warehouse' and active order by sort limit 1;
  if v_wh is null then raise exception 'No warehouse location'; end if;
  v_ticket := public.submit_ticket('receive', null, v_wh, p_lines, null,
    coalesce(nullif(trim(p_note), ''), case when p_po is not null then 'PO-' || lpad((select number from public.purchase_orders where id = p_po)::text, 4, '0') else 'Supplier delivery' end));

  for v_l in select * from jsonb_array_elements(p_lines) loop
    v_left := (v_l->>'qty')::numeric;
    for r in
      select l.id, l.qty_ordered - l.qty_received - l.qty_short as open_qty
      from public.purchase_order_lines l join public.purchase_orders o on o.id = l.po_id
      where l.item_id = (v_l->>'item_id')::uuid and o.status = 'open' and l.qty_received + l.qty_short < l.qty_ordered
      order by (o.id = p_po) desc nulls last, o.created_at
    loop
      exit when v_left <= 0;
      v_take := least(v_left, r.open_qty);
      update public.purchase_order_lines set qty_received = qty_received + v_take where id = r.id;
      v_left := v_left - v_take;
    end loop;
    if v_left > 0 then v_extra := v_extra + 1; end if;
  end loop;

  update public.purchase_orders o
     set status = case when exists (select 1 from public.purchase_order_lines l where l.po_id = o.id and l.qty_short > 0) then 'closed' else 'received' end,
         closed_at = now()
   where o.status = 'open' and not exists (
     select 1 from public.purchase_order_lines l where l.po_id = o.id and l.qty_received + l.qty_short < l.qty_ordered);

  return v_ticket || jsonb_build_object('not_on_order', v_extra);
end $$;

-- Closing a whole order now records what never came as short on each line.
create or replace function public.set_order_status(p_po uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_manager() then raise exception 'Only the inventory manager can change orders'; end if;
  if p_status not in ('closed','cancelled','open') then raise exception 'Invalid status'; end if;
  if p_status = 'cancelled' and exists (select 1 from public.purchase_order_lines where po_id = p_po and qty_received > 0) then
    raise exception 'Part of this order was received. Close it instead of cancelling.';
  end if;
  if p_status = 'closed' then
    update public.purchase_order_lines
       set qty_short = qty_ordered - qty_received, short_at = now(), short_by = auth.uid()
     where po_id = p_po and qty_received + qty_short < qty_ordered;
  end if;
  update public.purchase_orders set status = p_status, closed_at = case when p_status = 'open' then null else now() end where id = p_po;
end $$;

-- Delivery costing looks at lines still expecting stock.
create or replace function public.ticket_line_cost()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_type text; v_rev uuid; v_cost numeric;
begin
  if new.unit_cost is not null then return new; end if;
  select type::text, reverses_ticket_id into v_type, v_rev from public.tickets where id = new.ticket_id;
  if v_type = 'reverse' and v_rev is not null then
    -- A reversal undoes the original at the same cost.
    select unit_cost into v_cost from public.ticket_lines where ticket_id = v_rev and item_id = new.item_id and unit_cost is not null limit 1;
  elsif v_type = 'receive' then
    -- A delivery costs what the open purchase order says (same order receive_delivery fills), else today's price.
    select l.unit_cost into v_cost from public.purchase_order_lines l join public.purchase_orders o on o.id = l.po_id
     where l.item_id = new.item_id and o.status = 'open' and l.qty_received + l.qty_short < l.qty_ordered and l.unit_cost > 0
     order by o.created_at limit 1;
  else
    -- Anything moving out is valued at what the item was last bought for.
    select tl.unit_cost into v_cost from public.ticket_lines tl join public.tickets t on t.id = tl.ticket_id
     where tl.item_id = new.item_id and t.type = 'receive' and t.status = 'applied' and tl.unit_cost > 0
     order by t.created_at desc limit 1;
  end if;
  if v_cost is null or v_cost <= 0 then
    select nullif(unit_cost, 0) into v_cost from public.items where id = new.item_id;
  end if;
  new.unit_cost := v_cost;  -- stays null when the item has no price anywhere
  return new;
end $$;

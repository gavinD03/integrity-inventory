-- Record what each moved piece cost at the time it moved, so analytics can value
-- purchases at what was paid and outbound stock at its purchase price.
alter table public.ticket_lines add column if not exists unit_cost numeric;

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
     where l.item_id = new.item_id and o.status = 'open' and l.qty_received < l.qty_ordered and l.unit_cost > 0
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

drop trigger if exists ticket_lines_cost on public.ticket_lines;
create trigger ticket_lines_cost before insert on public.ticket_lines for each row execute function public.ticket_line_cost();

-- When an item first gets a price, lines that moved without one take it.
create or replace function public.items_fill_line_costs()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(new.unit_cost, 0) > 0 and coalesce(old.unit_cost, 0) = 0 then
    update public.ticket_lines set unit_cost = new.unit_cost where item_id = new.id and unit_cost is null;
  end if;
  return new;
end $$;
drop trigger if exists items_fill_line_costs on public.items;
create trigger items_fill_line_costs after update of unit_cost on public.items for each row execute function public.items_fill_line_costs();

-- Backfill: the best record we have for past moves is today's price.
update public.ticket_lines tl set unit_cost = nullif(i.unit_cost, 0) from public.items i where i.id = tl.item_id and tl.unit_cost is null;

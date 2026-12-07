-- Verify lines may point at a real item (part number/photo for the shop). They still never move stock:
-- job_material() only counts the base unit and add/swap/remove lines.
alter table public.component_parts drop constraint if exists component_parts_verify_no_stock;
alter table public.component_parts add constraint component_parts_verify_no_return
  check (action <> 'verify' or returns_item_id is null);

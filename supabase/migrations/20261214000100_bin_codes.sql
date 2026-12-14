-- Short numeric bin codes for labels whose SKU is too long for clean Code 128 bars on a 2" label.
-- 10 digits starting 77 (not an EAN-8/UPC/EAN-13 length), stored as a linked barcode so scans resolve to the item.
create sequence if not exists public.bin_code_seq start 1;
create or replace function public.bin_codes(p_items uuid[]) returns table(item_id uuid, code text)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare v_id uuid; v_code text;
begin
  if not public.has_role('shop','manager','owner') then raise exception 'Only the shop or the inventory manager can print labels'; end if;
  foreach v_id in array coalesce(p_items, '{}') loop
    v_code := null;
    select b.code into v_code from public.item_barcodes b where b.item_id = v_id and b.label = 'Bin label' order by b.linked_at limit 1;
    if v_code is null then
      loop
        v_code := '77' || lpad(nextval('public.bin_code_seq')::text, 8, '0');
        exit when not exists (select 1 from public.item_barcodes b2 where b2.code = v_code);
      end loop;
      insert into public.item_barcodes (item_id, code, pieces_per_scan, label) values (v_id, v_code, 1, 'Bin label');
    end if;
    bin_codes.item_id := v_id; bin_codes.code := v_code; return next;
  end loop;
end $$;
revoke all on function public.bin_codes(uuid[]) from public, anon;
grant execute on function public.bin_codes(uuid[]) to authenticated;

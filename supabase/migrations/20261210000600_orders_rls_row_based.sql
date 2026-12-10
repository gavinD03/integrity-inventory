-- A new order couldn't be read back by its own creator (sales): the policy looked the order up by id,
-- and the row being inserted isn't visible to that lookup yet. Check the row's own columns instead.
drop policy if exists "see" on public.orders;
create policy "see" on public.orders for select to authenticated using (
  (select public.has_role('dispatch','shop','manager','owner')) or created_by = (select auth.uid()) or tech_id = (select auth.uid()));
drop policy if exists "edit" on public.orders;
create policy "edit" on public.orders for update to authenticated
  using ((select public.can_edit_order(id)))
  with check ((select public.has_role('dispatch','shop','manager','owner')) or created_by = (select auth.uid()) or tech_id = (select auth.uid()));

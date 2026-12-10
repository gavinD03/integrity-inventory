-- Training catalogs: build guides (warehouse/shop) vs install guides (field/tech).
-- Managers and owners see everything; others see only published decks for their catalog.
alter table public.training_videos
  add column if not exists audience text not null default 'build' check (audience in ('build','install')),
  add column if not exists published boolean not null default false;

create or replace function public.can_see_training(p_audience text, p_published boolean)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((
    select p.role in ('manager','owner')
        or (p_published and p.active and (
              (p_audience = 'build'   and ('shop' = p.role or 'shop' = any(coalesce(p.extra_roles, '{}'))))
           or (p_audience = 'install' and ('tech' = p.role or 'tech' = any(coalesce(p.extra_roles, '{}'))))))
    from public.profiles p where p.id = auth.uid()), false)
$$;
revoke all on function public.can_see_training(text, boolean) from public, anon;
grant execute on function public.can_see_training(text, boolean) to authenticated;

drop policy if exists "training videos: managers read" on public.training_videos;
create policy "training: read own catalog" on public.training_videos
  for select to authenticated using (public.can_see_training(audience, published));

drop policy if exists "training videos: managers watch" on storage.objects;
create policy "training: view own catalog files" on storage.objects
  for select to authenticated using (
    bucket_id = 'training-videos' and exists (
      select 1 from public.training_videos v
      where (storage.objects.name = v.path or storage.objects.name like v.path || '/%')
        and public.can_see_training(v.audience, v.published)));

-- Field catalogs: install, service, back-to-basics (all for techs). Build stays warehouse-only.
alter table public.training_videos drop constraint if exists training_videos_audience_check;
alter table public.training_videos add constraint training_videos_audience_check check (audience in ('build','install','service','basics'));
create or replace function public.can_see_training(p_audience text, p_published boolean)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((
    select p.role in ('manager','owner')
        or (p_published and p.active and (
              (p_audience = 'build' and ('shop' = p.role or 'shop' = any(coalesce(p.extra_roles, '{}'))))
           or (p_audience in ('install','service','basics') and ('tech' = p.role or 'tech' = any(coalesce(p.extra_roles, '{}'))))))
    from public.profiles p where p.id = auth.uid()), false)
$$;

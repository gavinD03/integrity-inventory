-- Training videos: stored in a PRIVATE bucket (signed URLs only), listed in training_videos.
-- Managers/owners only for now (watch, add, rename, delete). To open it to the team later, loosen the two read policies.

create table if not exists public.training_videos (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(trim(title)) > 0),
  code text,                      -- optional head/tank/system code, e.g. H4
  notes text,
  path text not null unique,      -- object path in the training-videos bucket
  size_bytes bigint,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid() references auth.users(id) on delete set null
);
create index if not exists training_videos_code_idx on public.training_videos (code);

alter table public.training_videos enable row level security;

create policy "training videos: managers read" on public.training_videos
  for select to authenticated using ((select public.is_manager()));
create policy "training videos: managers add" on public.training_videos
  for insert to authenticated with check ((select public.is_manager()));
create policy "training videos: managers edit" on public.training_videos
  for update to authenticated using ((select public.is_manager())) with check ((select public.is_manager()));
create policy "training videos: managers delete" on public.training_videos
  for delete to authenticated using ((select public.is_manager()));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('training-videos', 'training-videos', false, 524288000, array['video/mp4','video/quicktime','video/webm'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create policy "training videos: managers watch" on storage.objects for select to authenticated
  using (bucket_id = 'training-videos' and (select public.is_manager()));
create policy "training videos: managers upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'training-videos' and (select public.is_manager()));
create policy "training videos: managers replace" on storage.objects for update to authenticated
  using (bucket_id = 'training-videos' and (select public.is_manager()));
create policy "training videos: managers remove" on storage.objects for delete to authenticated
  using (bucket_id = 'training-videos' and (select public.is_manager()));

-- Slide decks (Training/Build Data): path = folder in the bucket, slides = file names in order.
alter table public.training_videos add column if not exists kind text not null default 'video' check (kind in ('video','slides'));
alter table public.training_videos add column if not exists slides text[];
alter table public.training_videos add constraint training_slides_have_files check (kind <> 'slides' or coalesce(array_length(slides,1),0) > 0);
update storage.buckets set allowed_mime_types = array['video/mp4','video/quicktime','video/webm','image/jpeg','image/png','image/webp'] where id = 'training-videos';

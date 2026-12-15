-- Build mode posts builds with mode 'committed'; allow it alongside the existing modes.
alter table public.builds drop constraint if exists builds_mode_check;
alter table public.builds add constraint builds_mode_check check (mode in ('build_now', 'already_built', 'committed'));

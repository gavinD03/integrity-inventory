alter table public.app_settings add column if not exists accuracy_target numeric not null default 98 check (accuracy_target > 0 and accuracy_target <= 100);

alter table public.app_settings add column if not exists turnover_target numeric not null default 6 check (turnover_target > 0 and turnover_target <= 52);

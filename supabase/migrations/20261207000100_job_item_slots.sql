-- What each picked stock item is for on the job (water heater, pipe 1, pad, ...). Everything on a job is a real item.
alter table public.job_items add column if not exists slot text not null default 'other'
  check (slot in ('water_heater','expansion_tank','drain_pan','pump','bladder_tank','pipe1','pipe2','pad','other'));

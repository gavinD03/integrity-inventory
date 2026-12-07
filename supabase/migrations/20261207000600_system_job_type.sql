-- A system is built for one job type (same four as orders), and its stock items can fill a job slot.
alter table public.systems add column if not exists job_type text not null default 'treatment';
alter table public.systems drop constraint if exists systems_job_type_check;
alter table public.systems add constraint systems_job_type_check
  check (job_type = any (array['treatment','water_heater','well_pump','bladder_tank']));

alter table public.system_items add column if not exists slot text not null default 'other';
alter table public.system_items drop constraint if exists system_items_slot_check;
alter table public.system_items add constraint system_items_slot_check
  check (slot = any (array['water_heater','expansion_tank','drain_pan','pump','bladder_tank','pipe1','pipe2','pad','other']));

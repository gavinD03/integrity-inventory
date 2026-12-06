-- New roles for the build workflow, and a ticket type for builds. (Enum values must be committed before use.)
alter type public.user_role add value if not exists 'sales';
alter type public.user_role add value if not exists 'dispatch';
alter type public.user_role add value if not exists 'shop';
alter type public.ticket_type add value if not exists 'build';

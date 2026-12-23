-- Matches the applied production migration. No existing records are changed.
alter table public.lifecase_push_devices add column if not exists briefing_sent_on date;

-- Explicitly enabled timed reminders on already subscribed devices. No historical backfill.
alter table public.lifecase_push_devices add column timed_enabled_at timestamptz;
create index lifecase_explicit_timed_records on public.lifecase_records(user_id)
 where section='Kalender' and archived_at is null and fields->'timedReminderRequested'='true'::jsonb;
create table public.lifecase_timed_push_claims (
 device_id uuid not null references public.lifecase_push_devices(id) on delete cascade,
 record_id uuid not null references public.lifecase_records(id) on delete cascade,
 due_at timestamptz not null,
 revision integer not null,
 notification_id uuid not null default gen_random_uuid(),
 claim_token uuid not null unique default gen_random_uuid(),
 state text not null check(state in ('claimed','sending','retry','sent','failed')),
 attempts smallint not null check(attempts between 1 and 3),
 lease_until timestamptz not null,
 next_retry_at timestamptz not null,
 primary key(device_id,record_id,due_at)
);
alter table public.lifecase_timed_push_claims enable row level security;
revoke all on public.lifecase_timed_push_claims from public,anon,authenticated;
grant select,insert,update on public.lifecase_timed_push_claims to service_role;

create function lifecase_private.timed_due_at(p_fields jsonb) returns timestamptz language plpgsql stable security invoker set search_path='' as $$
declare
 day_text text:=p_fields->>'date';
 hour_text text:=p_fields->>'time';
 local_slot timestamp;
 utc_slot timestamptz;
begin
 if p_fields->'timedReminderRequested' is distinct from 'true'::jsonb or p_fields->>'kind' is distinct from 'Aufgabe' or
    p_fields->>'status' is distinct from 'Offen' or coalesce(day_text,'') !~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}$' or
    coalesce(hour_text,'') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then return null; end if;
 begin
   if (day_text::date)::text<>day_text then return null; end if;
   local_slot:=day_text::date+hour_text::time;
 exception when invalid_datetime_format or datetime_field_overflow then return null; end;
 utc_slot:=local_slot at time zone 'Europe/Zurich';
 -- No guessed hour at a DST gap or repeated local time.
 if (utc_slot at time zone 'Europe/Zurich')<>local_slot or
    ((utc_slot+interval '1 hour') at time zone 'Europe/Zurich')=local_slot or
    ((utc_slot-interval '1 hour') at time zone 'Europe/Zurich')=local_slot then return null; end if;
 return utc_slot;
end;
$$;
revoke all on function lifecase_private.timed_due_at(jsonb) from public,anon,authenticated;
grant execute on function lifecase_private.timed_due_at(jsonb) to service_role;

create function lifecase_private.timed_candidates(p_now timestamptz)
 returns table(device_id uuid,record_id uuid,due_at timestamptz,revision integer)
 language sql stable security invoker set search_path='' as $$
 select d.id,r.id,t.due_at,r.revision
 from public.lifecase_push_devices d
 join public.lifecase_records r on r.user_id=d.user_id and r.section='Kalender' and r.archived_at is null
   and r.fields->'timedReminderRequested'='true'::jsonb and r.created_at>=d.timed_enabled_at
 cross join lateral (select lifecase_private.timed_due_at(r.fields) as due_at) t
 left join public.lifecase_timed_push_claims c on c.device_id=d.id and c.record_id=r.id and c.due_at=t.due_at
 where d.timed_enabled_at is not null and t.due_at>=d.timed_enabled_at and t.due_at>=r.created_at and t.due_at <= p_now and t.due_at>=p_now-interval '20 minutes'
   and (c.device_id is null or (c.attempts<3 and ((c.state='claimed' and c.lease_until<=p_now) or (c.state='retry' and c.next_retry_at<=p_now))))
$$;
revoke all on function lifecase_private.timed_candidates(timestamptz) from public,anon,authenticated;
grant execute on function lifecase_private.timed_candidates(timestamptz) to service_role;

create function public.lifecase_claim_timed_push() returns table(claim_token uuid) language plpgsql security invoker set search_path='' as $$
declare current_time_utc timestamptz:=clock_timestamp();
begin
 return query
 with due as (
  select d.device_id,d.record_id,d.due_at,d.revision from lifecase_private.timed_candidates(current_time_utc) d order by d.due_at,d.device_id,d.record_id limit 40
 ), claimed as (
  insert into public.lifecase_timed_push_claims as c(device_id,record_id,due_at,revision,claim_token,state,attempts,lease_until,next_retry_at)
    select d.device_id,d.record_id,d.due_at,d.revision,gen_random_uuid(),'claimed',1,current_time_utc+interval '2 minutes',current_time_utc from due d
  on conflict on constraint lifecase_timed_push_claims_pkey do update set
    revision=excluded.revision,claim_token=excluded.claim_token,state='claimed',attempts=c.attempts+1,
    lease_until=excluded.lease_until,next_retry_at=excluded.next_retry_at
  where c.attempts<3 and ((c.state='claimed' and c.lease_until<=current_time_utc) or (c.state='retry' and c.next_retry_at<=current_time_utc))
  returning c.claim_token
 )
 select claimed.claim_token from claimed;
end;
$$;
revoke all on function public.lifecase_claim_timed_push() from public,anon,authenticated;
grant execute on function public.lifecase_claim_timed_push() to service_role;

create function public.lifecase_confirm_timed_push(p_token uuid) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
 current_time_utc timestamptz:=clock_timestamp();
 claim public.lifecase_timed_push_claims%rowtype;
 device record;
begin
 select * into claim from public.lifecase_timed_push_claims c where c.claim_token=p_token and c.state='claimed' and c.lease_until>current_time_utc for update;
 if not found then return null; end if;
 select d.endpoint,d.p256dh,d.auth into device from public.lifecase_push_devices d
   join public.lifecase_records r on r.user_id=d.user_id and r.id=claim.record_id
   where d.id=claim.device_id and d.timed_enabled_at is not null and d.timed_enabled_at<=r.created_at
   and r.section='Kalender' and r.archived_at is null and r.revision=claim.revision
   and claim.due_at>=d.timed_enabled_at and claim.due_at>=r.created_at and claim.due_at<=current_time_utc and claim.due_at>=current_time_utc-interval '20 minutes'
   and lifecase_private.timed_due_at(r.fields)=claim.due_at;
 if not found then
  -- A changed record or a revoked device must not use this claim; eligible new revision may retry.
  update public.lifecase_timed_push_claims set state='retry',next_retry_at=current_time_utc where claim_token=p_token and state='claimed';
  return null;
 end if;
 update public.lifecase_timed_push_claims set state='sending' where claim_token=p_token and state='claimed';
 if not found then return null; end if;
 return jsonb_build_object('endpoint',device.endpoint,'p256dh',device.p256dh,'auth',device.auth,'notificationId',claim.notification_id);
end;
$$;
revoke all on function public.lifecase_confirm_timed_push(uuid) from public,anon,authenticated;
grant execute on function public.lifecase_confirm_timed_push(uuid) to service_role;

create function public.lifecase_finish_timed_push(p_token uuid,p_outcome text) returns boolean language plpgsql security invoker set search_path='' as $$
declare current_time_utc timestamptz:=clock_timestamp();
begin
 if coalesce(p_outcome,'') not in ('sent','retry','failed') then raise exception 'Invalid timed push outcome'; end if;
 update public.lifecase_timed_push_claims c set state=case when p_outcome='retry' and (c.attempts>=3 or c.due_at<current_time_utc-interval '15 minutes') then 'failed' else p_outcome end,
   next_retry_at=current_time_utc+interval '5 minutes' where c.claim_token=p_token and c.state='sending';
 return found;
end;
$$;
revoke all on function public.lifecase_finish_timed_push(uuid,text) from public,anon,authenticated;
grant execute on function public.lifecase_finish_timed_push(uuid,text) to service_role;

-- Independent 5-minute schedule: no network invocation until an explicitly created
-- future reminder is due on an already subscribed, separately opted-in device.
create function lifecase_private.schedule_timed_push() returns void language plpgsql security definer set search_path='' as $$
declare job_headers jsonb;
begin
 if not exists(select 1 from lifecase_private.timed_candidates(clock_timestamp())) then return; end if;
 job_headers:=jsonb_build_object('Content-Type','application/json','X-LifeCase-Job',
    (select decrypted_secret from vault.decrypted_secrets where name='lifecase_mail_job_token'));
 if coalesce(job_headers->>'X-LifeCase-Job','') !~ '^[0-9a-f]{64}$' then return; end if;
 perform net.http_post(url:='https://gmulchykvjxkbpcfnspg.supabase.co/functions/v1/lifecase-connect/push-timed-reminders',
  headers:=job_headers,body:='{}'::jsonb,timeout_milliseconds:=65000);
end;
$$;
revoke all on function lifecase_private.schedule_timed_push() from public,anon,authenticated,service_role;
select cron.schedule('lifecase-timed-push-opt-in','*/5 * * * *','select lifecase_private.schedule_timed_push()');

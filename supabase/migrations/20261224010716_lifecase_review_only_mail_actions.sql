-- Review-only explicitly dated requests from newly scanned Outlook mail.
-- Existing mail opt-in, no history backfill, no automatic tasks or mail sends.
create table public.lifecase_mail_actions (
 id uuid primary key default gen_random_uuid(),
 user_id uuid not null references auth.users(id) on delete cascade,
 provider text not null check (provider='microsoft'),
 fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
 action_key text not null check (action_key ~ '^[0-9a-f]{64}$'),
 action_kind text not null check (action_kind in ('submit','reply')),
 action_label text not null check (length(action_label) between 1 and 80),
 sender_label text not null check (length(sender_label) between 1 and 180),
 subject text not null check (length(subject) between 1 and 220),
 evidence text not null check (length(evidence) between 1 and 480),
 received_at timestamptz not null,
 due_on date not null,
 status text not null default 'open' check (status in ('open','done','dismissed')),
 unique(user_id,provider,fingerprint,action_key)
);
create index lifecase_mail_actions_owner_due on public.lifecase_mail_actions(user_id,due_on) where status='open';
alter table public.lifecase_mail_actions enable row level security;
revoke all on public.lifecase_mail_actions from public,anon,authenticated;
grant select(id,provider,action_kind,action_label,sender_label,subject,evidence,received_at,due_on,status) on public.lifecase_mail_actions to authenticated;
grant update(status) on public.lifecase_mail_actions to authenticated;
grant select,insert on public.lifecase_mail_actions to service_role;
create policy lifecase_mail_actions_owner_read on public.lifecase_mail_actions for select to authenticated
 using ((select auth.uid())=user_id and (select auth.jwt()->>'aal')='aal2' and coalesce((select auth.jwt()->>'is_anonymous'),'false')='false');
create policy lifecase_mail_actions_owner_decide on public.lifecase_mail_actions for update to authenticated
 using ((select auth.uid())=user_id and (select auth.jwt()->>'aal')='aal2' and coalesce((select auth.jwt()->>'is_anonymous'),'false')='false' and status='open')
 with check ((select auth.uid())=user_id and (select auth.jwt()->>'aal')='aal2' and coalesce((select auth.jwt()->>'is_anonymous'),'false')='false' and status in ('done','dismissed'));

create function public.lifecase_store_mail_actions(p_owner uuid,p_provider text,p_fingerprint text,p_received_at timestamptz,p_sender text,p_subject text,p_actions jsonb)
 returns void language plpgsql security invoker set search_path='' as $$
declare
 item jsonb;
 due_day date;
 received_day date;
begin
 if p_owner is null or p_provider is distinct from 'microsoft' or coalesce(p_fingerprint,'') !~ '^[0-9a-f]{64}$' or p_received_at is null or
   coalesce(length(btrim(p_sender)),0) not between 1 and 180 or coalesce(length(btrim(p_subject)),0) not between 1 and 220 or
   jsonb_typeof(p_actions) is distinct from 'array' or jsonb_array_length(p_actions)>4 then raise exception 'Invalid mail action signal'; end if;
 -- This feature never backfills old messages, even if an already-enabled scan has a pending window.
 if p_received_at < timestamptz '2026-12-24 01:05:00+00' or p_received_at < now()-interval '7 days' or
   p_received_at>now()+interval '5 minutes' or not exists(
     select 1 from public.lifecase_mail_rules where user_id=p_owner and enabled and p_received_at>=enabled_at) then return; end if;
 received_day:=(p_received_at at time zone 'Europe/Zurich')::date;
 for item in select value from jsonb_array_elements(p_actions) loop
   if jsonb_typeof(item) is distinct from 'object' or coalesce(item->>'kind','') not in ('submit','reply') or
      coalesce(item->>'key','') !~ '^[0-9a-f]{64}$' or coalesce(length(btrim(item->>'label')),0) not between 1 and 80 or
      coalesce(length(btrim(item->>'evidence')),0) not between 1 and 480 or coalesce(item->>'due','') !~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}$' then continue; end if;
   begin due_day:=(item->>'due')::date; exception when invalid_datetime_format or datetime_field_overflow then continue; end;
   if due_day<received_day or due_day>received_day+180 then continue; end if;
   insert into public.lifecase_mail_actions(user_id,provider,fingerprint,action_key,action_kind,action_label,sender_label,subject,evidence,received_at,due_on)
     values(p_owner,p_provider,p_fingerprint,item->>'key',item->>'kind',item->>'label',p_sender,p_subject,item->>'evidence',p_received_at,due_day)
     on conflict(user_id,provider,fingerprint,action_key) do nothing;
 end loop;
end;
$$;
revoke all on function public.lifecase_store_mail_actions(uuid,text,text,timestamptz,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.lifecase_store_mail_actions(uuid,text,text,timestamptz,text,text,jsonb) to service_role;

create function public.lifecase_decide_mail_action(p_action_id uuid,p_decision text,p_fields jsonb default '{}'::jsonb)
 returns jsonb language plpgsql security invoker set search_path='' as $$
declare
 owner_id uuid:=auth.uid();
 source record;
 saved public.lifecase_records%rowtype;
 wanted_title text;
 wanted_date text;
 wanted_kind text;
 wanted_cases jsonb;
 case_value text;
 case_id uuid;
 case_seen uuid[]:=array[]::uuid[];
 source_key text;
 new_status text;
begin
 if owner_id is null or auth.jwt()->>'aal' is distinct from 'aal2' or coalesce(auth.jwt()->>'is_anonymous','false')<>'false' then
  raise exception using errcode='42501',message='Bitte erneut sicher anmelden.'; end if;
 if p_action_id is null or coalesce(p_decision,'') not in ('accept','complete','dismiss') or jsonb_typeof(p_fields) is distinct from 'object' or
  exists(select 1 from jsonb_object_keys(p_fields) k where k not in ('title','date','kind','caseIds')) then raise exception 'Ungültige Entscheidung.'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('lifecase-mail:'||owner_id::text,0));
 -- Column privileges are intentionally narrow. Row-level owner/AAL2 policy enforces access.
 select id,provider,action_kind,action_label,sender_label,subject,evidence,received_at,due_on,status into source
   from public.lifecase_mail_actions where id=p_action_id and status='open' for update;
 if not found then raise exception 'Dieser Hinweis wurde bereits bearbeitet. Bitte neu laden.'; end if;
 if p_decision='accept' then
  wanted_title:=btrim(coalesce(p_fields->>'title',source.action_label));
  wanted_date:=coalesce(p_fields->>'date',source.due_on::text);
  wanted_kind:=coalesce(p_fields->>'kind','Aufgabe');
  wanted_cases:=coalesce(p_fields->'caseIds','[]'::jsonb);
  if length(wanted_title) not between 1 and 250 or wanted_kind not in ('Aufgabe','Frist') or
   (wanted_date='' and wanted_kind='Frist') or (wanted_date<>'' and wanted_date !~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}$') or
   jsonb_typeof(wanted_cases) is distinct from 'array' or jsonb_array_length(wanted_cases)>20 then raise exception 'Bitte Titel, Datum und Dossiers prüfen.'; end if;
  if wanted_date<>'' then
   begin if (wanted_date::date)::text<>wanted_date then raise exception 'Ungültiges Datum.'; end if;
   exception when invalid_datetime_format or datetime_field_overflow then raise exception 'Ungültiges Datum.'; end;
  end if;
  for case_value in select jsonb_array_elements_text(wanted_cases) loop
    begin case_id:=case_value::uuid; exception when invalid_text_representation then raise exception 'Ungültiges Dossier.'; end;
    if case_id is null or case_id=any(case_seen) or not exists(select 1 from public.lifecase_records
       where id=case_id and user_id=owner_id and section='Fälle' and archived_at is null and coalesce(fields->>'status','')<>'Abgeschlossen') then raise exception 'Dossier nicht verfügbar.'; end if;
    case_seen:=array_append(case_seen,case_id);
  end loop;
  source_key:='mail-action:'||source.id::text;
  if exists(select 1 from public.lifecase_records r where r.user_id=owner_id and r.section='Kalender' and (
     r.fields->>'intakeKey'=source_key or
     (r.archived_at is null and coalesce(r.fields->>'kind','') in ('Aufgabe','Frist') and coalesce(r.fields->>'status','') in ('','Offen') and (
      (lower(btrim(r.fields->>'title'))=lower(wanted_title) and coalesce(r.fields->>'date','')=wanted_date) or
      (lower(btrim(r.fields->>'title'))=lower(source.action_label) and r.fields->>'date'=source.due_on::text)
     ))
  )) then raise exception 'Diese Aufgabe oder Frist ist bereits vorhanden. Bitte bestehenden Eintrag prüfen.'; end if;
  insert into public.lifecase_records(user_id,section,fields) values(owner_id,'Kalender',jsonb_build_object(
   'title',wanted_title,'kind',wanted_kind,'date',wanted_date,'status','Offen','time','','endTime','','endDate','','location','',
   'caseIds',wanted_cases,'intakeKey',source_key,'intakeSource','microsoft',
   'notes','Outlook-Mail: '||source.subject||E'\nAbsender: '||source.sender_label||E'\nEmpfangen: '||(source.received_at at time zone 'Europe/Zurich')::date::text||E'\nQuelle: '||source.evidence))
   returning * into saved;
 end if;
 new_status:=case when p_decision='dismiss' then 'dismissed' else 'done' end;
 update public.lifecase_mail_actions set status=new_status where id=p_action_id and status='open';
 if not found then raise exception 'Dieser Hinweis wurde bereits bearbeitet. Bitte neu laden.'; end if;
 return jsonb_build_object('status',new_status,'record',case when p_decision='accept' then to_jsonb(saved) else null end);
end;
$$;
revoke all on function public.lifecase_decide_mail_action(uuid,text,jsonb) from public,anon;
grant execute on function public.lifecase_decide_mail_action(uuid,text,jsonb) to authenticated;

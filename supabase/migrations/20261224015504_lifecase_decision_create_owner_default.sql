CREATE OR REPLACE FUNCTION public.lifecase_decide_appointment(p_suggestion uuid, p_decision text, p_target uuid DEFAULT NULL::uuid, p_revision integer DEFAULT NULL::integer, p_date text DEFAULT NULL::text, p_time text DEFAULT NULL::text, p_end_time text DEFAULT NULL::text, p_title text DEFAULT NULL::text, p_location text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  owner_id uuid := auth.uid();
  proposal public.lifecase_appointment_suggestions%rowtype;
  target public.lifecase_records%rowtype;
  result public.lifecase_records%rowtype;
  proposed_day date;
  wanted_time text := coalesce(p_time,'');
  wanted_end text := coalesce(p_end_time,'');
  wanted_title text := btrim(coalesce(p_title,''));
  wanted_location text := btrim(coalesce(p_location,''));
  old_notes text;
  evidence text;
  next_fields jsonb;
  source_keys jsonb;
  same_slot boolean;
begin
  if owner_id is null or auth.jwt()->>'aal' is distinct from 'aal2' or coalesce(auth.jwt()->>'is_anonymous','false')<>'false' then
    raise exception using errcode='42501', message='Bitte erneut sicher anmelden.';
  end if;
  if p_decision not in ('dismiss','create','update') or p_decision is null or p_suggestion is null then
    raise exception 'Ungültige Entscheidung.';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('lifecase-mail:' || owner_id::text,0));
  select * into proposal from public.lifecase_appointment_suggestions
    where id=p_suggestion and user_id=owner_id and status='pending' for update;
  if not found then raise exception 'Der Vorschlag wurde bereits bearbeitet. Bitte neu laden.'; end if;
  if p_decision='dismiss' then
    update public.lifecase_appointment_suggestions set status='dismissed'
      where id=proposal.id and user_id=owner_id and status='pending';
    return jsonb_build_object('status','dismissed','record',null);
  end if;
  if p_date is null or p_date !~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}$' or
      wanted_time !~ '^(|([01][0-9]|2[0-3]):[0-5][0-9])$' or
      wanted_end !~ '^(|([01][0-9]|2[0-3]):[0-5][0-9])$' or
      (wanted_end<>'' and (wanted_time='' or wanted_end<=wanted_time)) or length(wanted_location)>250 then
    raise exception 'Bitte Datum, Uhrzeit und Ort prüfen.';
  end if;
  proposed_day := p_date::date;
  if proposed_day::text <> p_date then raise exception 'Ungültiges Datum.'; end if;
  evidence := left(coalesce(proposal.details->>'evidence',''),400);
  if p_decision='update' then
    if p_target is null or p_revision is null or wanted_time='' then
      raise exception 'Bitte einen bestehenden Termin und seine Uhrzeit ausdrücklich wählen.';
    end if;
    select * into target from public.lifecase_records where user_id=owner_id and id=p_target
      and section='Kalender' and archived_at is null and revision=p_revision
      and coalesce(nullif(fields->>'kind',''),'Termin') in ('Termin','Gespräch','Arztbesuch')
      and coalesce(fields->>'status','') not in ('Erledigt','Abgesagt','Storniert','Archiviert') for update;
    if not found then raise exception 'Der Termin wurde verändert. Bitte Vorschlag neu öffnen.'; end if;
    wanted_title := btrim(coalesce(target.fields->>'title',''));
  else
    if p_target is not null or wanted_title='' or length(wanted_title)>250 then
      raise exception 'Bitte Titel und Auswahl prüfen.';
    end if;
  end if;
  -- Never create a duplicate source, nor move an existing event onto an identical event.
  -- Similar but non-identical appointments may be created only by the user's explicit decision.
  if exists (select 1 from public.lifecase_records r where r.user_id=owner_id and r.section='Kalender'
      and (p_target is null or r.id<>p_target) and (
        r.fields->>'intakeKey'=proposal.intake_key or coalesce(r.fields->'mailSuggestionKeys','[]'::jsonb) ? proposal.intake_key or
        (r.archived_at is null and coalesce(nullif(r.fields->>'kind',''),'Termin') in ('Termin','Gespräch','Arztbesuch')
        and coalesce(r.fields->>'status','') not in ('Erledigt','Abgesagt','Storniert','Archiviert')
        and r.fields->>'date'=p_date and coalesce(r.fields->>'time','')=wanted_time
        and lower(btrim(r.fields->>'title'))=lower(wanted_title)))) then
    raise exception 'Der Termin oder diese Mailquelle ist bereits vorhanden. Bitte bestehenden Eintrag prüfen.';
  end if;
  if p_decision='update' then
    same_slot := target.fields->>'date'=p_date and coalesce(target.fields->>'time','')=wanted_time;
    next_fields := target.fields || jsonb_build_object('date',p_date,'time',wanted_time,
      'endTime',case when wanted_end<>'' then wanted_end when same_slot then coalesce(target.fields->>'endTime','') else '' end,
      'endDate',case when same_slot and wanted_end='' then coalesce(target.fields->>'endDate','') else '' end);
    if wanted_location<>'' then next_fields:=next_fields||jsonb_build_object('location',wanted_location); end if;
    old_notes := coalesce(target.fields->>'notes','');
    if evidence<>'' and position(evidence in old_notes)=0 and length(old_notes)<23500 then
      next_fields:=next_fields||jsonb_build_object('notes',left(concat_ws(E'\n\n',nullif(old_notes,''),
        'Mailquelle (' || proposal.provider || '): ' || evidence),24000));
    end if;
    source_keys:=case when jsonb_typeof(target.fields->'mailSuggestionKeys')='array'
      then target.fields->'mailSuggestionKeys' else '[]'::jsonb end;
    if not source_keys ? proposal.intake_key then source_keys:=source_keys||jsonb_build_array(proposal.intake_key); end if;
    next_fields:=next_fields||jsonb_build_object('mailSuggestionKeys',source_keys);
    update public.lifecase_records set fields=next_fields
      where id=target.id and user_id=owner_id and revision=p_revision returning * into result;
    if not found then raise exception 'Der Termin wurde verändert. Bitte neu öffnen.'; end if;
  else
    insert into public.lifecase_records(section,fields) values('Kalender',
      jsonb_build_object('title',wanted_title,'date',p_date,'time',wanted_time,'endTime',wanted_end,
      'endDate','','location',wanted_location,'kind','Termin','status','Offen',
      'notes',evidence,'intakeKey',proposal.intake_key,'intakeSource',proposal.provider))
      returning * into result;
  end if;
  update public.lifecase_appointment_suggestions set status='accepted'
    where id=proposal.id and user_id=owner_id and status='pending';
  if not found then raise exception 'Der Vorschlag wurde bereits bearbeitet. Bitte neu laden.'; end if;
  return jsonb_build_object('status','accepted','record',to_jsonb(result));
end;
$function$;

CREATE OR REPLACE FUNCTION public.lifecase_decide_mail_action(p_action_id uuid, p_decision text, p_fields jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
  insert into public.lifecase_records(section,fields) values('Kalender',jsonb_build_object(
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
$function$;

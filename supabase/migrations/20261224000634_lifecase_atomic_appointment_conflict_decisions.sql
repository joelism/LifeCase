-- Conservative, read-only matching hints, not authority to modify a record.
create or replace function lifecase_private.mail_canonical_title(p_text text)
returns text language sql immutable security invoker set search_path = ''
as $function$
 select btrim(regexp_replace(regexp_replace(translate(lower(coalesce(p_text,'')),
    'äöüéèêàâçîïôùû','aoueeeaaciiouu'),
    '^((re|aw|wg|fw|fwd|terminvorschlag|terminbestatigung|terminbestätigung|einladung|verschiebung|absage|erinnerung)\s*[:–-]\s*)+','','i'),
    '[^[:alnum:]]+',' ','g'));
$function$;
revoke all on function lifecase_private.mail_canonical_title(text) from public, anon, authenticated;
grant execute on function lifecase_private.mail_canonical_title(text) to service_role;

create or replace function lifecase_private.mail_conflict_reason(p_item jsonb,p_record jsonb)
returns text language plpgsql immutable security invoker set search_path = ''
as $function$
declare
  a_day text := p_item->>'date';
  b_day text := p_record->>'date';
  a_time text := coalesce(p_item->>'time','');
  b_time text := coalesce(p_record->>'time','');
  a_end text := coalesce(p_item->>'endTime','');
  b_end text := coalesce(p_record->>'endTime','');
  b_end_day text := coalesce(nullif(p_record->>'endDate',''),b_day);
  a_title text := lifecase_private.mail_canonical_title(p_item->>'title');
  b_title text := lifecase_private.mail_canonical_title(p_record->>'title');
  b_kind text := coalesce(nullif(p_record->>'kind',''),'Termin');
  shifted boolean := coalesce(p_item->>'reviewReason','') ~* '(verschieb|änderung|reschedul)';
  medical boolean := (p_item->>'title' || ' ' || coalesce(p_item->>'evidence','')) ~* '(arzt|sprechstunde|kontrolltermin|zahnarzt|klinik|praxis|consultation)'
    and (coalesce(p_record->>'title','') || ' ' || b_kind) ~* '(arzt|sprechstunde|kontrolltermin|zahnarzt|klinik|praxis|consultation)';
  a_from text;
  b_from text;
  a_through text;
  b_through text;
begin
  if coalesce(p_record->>'status','') in ('Erledigt','Abgesagt','Storniert','Archiviert') or b_kind not in ('Termin','Gespräch','Arztbesuch','Schicht','Pause') or
     a_day is null or b_day is null then return ''; end if;
  if b_kind in ('Termin','Gespräch','Arztbesuch') and (a_day = b_day or shifted) and
      ((a_title <> '' and a_title = b_title) or medical or
       (a_title <> '' and b_title <> '' and least(length(a_title),length(b_title)) >= 6 and
        ((position(' ' || a_title || ' ' in ' ' || b_title || ' ') > 0) or (position(' ' || b_title || ' ' in ' ' || a_title || ' ') > 0)))) then
    return 'Mögliche Terminänderung';
  end if;
  if a_time !~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$' or b_time !~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$' then return ''; end if;
  a_from := a_day || 'T' || a_time;
  b_from := b_day || 'T' || b_time;
  a_through := case when a_end ~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$' then a_day || 'T' || a_end else '' end;
  b_through := case when b_end ~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$' then b_end_day || 'T' || b_end else '' end;
  if a_from = b_from or (a_from < b_from and a_through > b_from) or (b_from < a_from and b_through > a_from) then
    return 'Mögliche Überschneidung';
  end if;
  return '';
end;
$function$;
revoke all on function lifecase_private.mail_conflict_reason(jsonb,jsonb) from public, anon, authenticated;
grant execute on function lifecase_private.mail_conflict_reason(jsonb,jsonb) to service_role;

CREATE OR REPLACE FUNCTION lifecase_private.store_mail_intake(p_owner uuid, p_provider text, p_fingerprint text, p_candidates jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  selected_rule public.lifecase_mail_rules%rowtype;
  item jsonb;
  item_day date;
  item_start text;
  item_end text;
  item_title text;
  item_location text;
  item_key text;
  item_note text;
  initial_sub text;
  affected int;
  saved int := 0;
  suggested int := 0;
  conflict_rows jsonb;
  review_reason text;
  clean_candidate jsonb;
begin
  if p_owner is null or p_provider not in ('google','microsoft') or p_fingerprint is null or p_fingerprint !~ '^[0-9a-f]{64}$'
       or jsonb_typeof(p_candidates) is distinct from 'array' or jsonb_array_length(p_candidates) > 20 then
    raise exception 'Invalid LifeCase mail intake';
  end if;
  select * into selected_rule from public.lifecase_mail_rules where user_id = p_owner and enabled;
  if not found then return jsonb_build_object('saved', 0, 'suggested', 0); end if;
  -- Serialize intake and explicit decisions for this owner, including concurrent providers.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('lifecase-mail:' || p_owner::text,0));
  insert into public.lifecase_mail_seen(user_id,provider,fingerprint) values (p_owner,p_provider,p_fingerprint) on conflict do nothing;
  if not found then return jsonb_build_object('saved', 0, 'suggested', 0); end if;
  for item in select value from jsonb_array_elements(p_candidates) loop
    begin
      item_day := (item->>'date')::date;
    exception when invalid_datetime_format or datetime_field_overflow then continue;
    end;
    item_start := coalesce(item->>'time', '');
    item_end := coalesce(item->>'endTime', '');
    if item_day is null or item_day not between (clock_timestamp() at time zone 'Europe/Zurich')::date and
        (clock_timestamp() at time zone 'Europe/Zurich')::date + 370
        or item_start !~ '^(|([01][0-9]|2[0-3]):[0-5][0-9])$'
        or item_end !~ '^(|([01][0-9]|2[0-3]):[0-5][0-9])$' or (item_end <> '' and item_end <= item_start) then
      continue;
    end if;
    item_title := left(coalesce(nullif(btrim(item->>'title'), ''), 'Termin aus E-Mail'), 250);
    item_location := left(coalesce(item->>'location',''), 250);
    item_note := left(coalesce(item->>'evidence',''), 400);
    item_key := 'mail:' || p_provider || ':' || p_fingerprint || ':' || item_day::text || ':' || item_start;
    -- The immutable source ID remains the strongest duplicate marker. Equal titles alone may refer to different people.
    if exists (select 1 from public.lifecase_records where user_id=p_owner and section='Kalender'
      and (fields->>'intakeKey'=item_key or coalesce(fields->'mailSuggestionKeys','[]'::jsonb) ? item_key)) then continue; end if;
    clean_candidate := item || jsonb_build_object('title',item_title,'date',item_day,'time',item_start,'endTime',item_end,'evidence',item_note);
    select coalesce(jsonb_agg(jsonb_build_object('id',match.id,'title',match.fields->>'title',
      'date',match.fields->>'date','time',match.fields->>'time','endTime',match.fields->>'endTime',
      'kind',match.fields->>'kind','revision',match.revision,'reason',match.conflict_reason)
      order by (match.fields->>'date'=item_day::text) desc, (match.conflict_reason='Mögliche Terminänderung') desc,match.fields->>'date',match.fields->>'time',match.id),'[]'::jsonb)
      into conflict_rows
      from (select rec.id,rec.fields,rec.revision,
        lifecase_private.mail_conflict_reason(clean_candidate,rec.fields) as conflict_reason
        from public.lifecase_records rec where rec.user_id=p_owner and rec.section='Kalender' and rec.archived_at is null
          and (rec.fields->>'date') between (item_day-31)::text and (item_day+31)::text
        order by (rec.fields->>'date' = item_day::text) desc, rec.fields->>'date',rec.id) match
      where match.conflict_reason<>'';
    -- Bound hints without losing the fact that at least one potential conflict was detected.
    select coalesce(jsonb_agg(hit),'[]'::jsonb) into conflict_rows from
      (select value as hit from jsonb_array_elements(conflict_rows) limit 8) bounded;
    review_reason := left(coalesce(item->>'reviewReason',''),150);
    if jsonb_array_length(conflict_rows)>0 then
      review_reason := left(concat_ws(' · ',nullif(review_reason,''),conflict_rows->0->>'reason'),150);
    end if;
    if selected_rule.automatic and item->>'automatic' = 'true' and item_start <> '' and jsonb_array_length(p_candidates) = 1
       and jsonb_array_length(conflict_rows)=0 then
      -- Keep the existing record audit trigger active for the explicitly enrolled owner.
      initial_sub := current_setting('request.jwt.claim.sub', true);
      perform set_config('request.jwt.claim.sub', p_owner::text, true);
      insert into public.lifecase_records(user_id,section,fields)
        values (p_owner,'Kalender',jsonb_build_object('title',item_title,'date',item_day,'time',item_start,'endTime',item_end,'kind','Termin',
          'status','Offen','location',item_location,'notes',item_note,'intakeKey',item_key,'intakeSource',p_provider))
        on conflict do nothing;
      get diagnostics affected = row_count;
      perform set_config('request.jwt.claim.sub', coalesce(initial_sub,''), true);
      saved := saved + affected;
    else
      insert into public.lifecase_appointment_suggestions(user_id,provider,intake_key,details)
        values (p_owner,p_provider,item_key,jsonb_build_object('title',item_title,'date',item_day,'time',item_start,'endTime',item_end,
          'location',item_location,'evidence',item_note,'reason',review_reason,'conflicts',conflict_rows))
        on conflict do nothing;
      get diagnostics affected = row_count;
      suggested := suggested + affected;
    end if;
  end loop;
  return jsonb_build_object('saved',saved,'suggested',suggested);
end;
$function$
;

-- Explicit, atomic decision. SECURITY INVOKER preserves existing RLS, and no check
-- uses potentially user-editable metadata. Lock the still-pending owner proposal
-- before touching the one explicitly reviewed calendar record.
create or replace function public.lifecase_decide_appointment(
 p_suggestion uuid,p_decision text,p_target uuid default null,p_revision integer default null,
 p_date text default null,p_time text default null,p_end_time text default null,
 p_title text default null,p_location text default null)
returns jsonb language plpgsql security invoker set search_path = ''
as $function$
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
    insert into public.lifecase_records(user_id,section,fields) values(owner_id,'Kalender',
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
revoke all on function public.lifecase_decide_appointment(uuid,text,uuid,integer,text,text,text,text,text) from public, anon, authenticated;
grant execute on function public.lifecase_decide_appointment(uuid,text,uuid,integer,text,text,text,text,text) to authenticated;


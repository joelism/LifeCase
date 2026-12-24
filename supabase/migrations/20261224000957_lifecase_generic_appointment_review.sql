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
       (a_day=b_day and (a_title in ('termin','terminbestatigung','terminvorschlag','termineinladung','terminerinnerung','einladung','erinnerung','gesprach','besprechung','meeting','appointment','appointment confirmation') or b_title in ('termin','terminbestatigung','gesprach','besprechung','meeting','appointment'))) or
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


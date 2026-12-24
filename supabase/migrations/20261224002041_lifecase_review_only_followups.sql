-- Only explicitly promised dated documents and exact delivery evidence are kept.
-- No message body, attachment bytes, or OAuth changes are required.
create table public.lifecase_followups (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null check (provider in ('google','microsoft')),
  fingerprint text not null check (length(fingerprint) = 64),
  match_key text not null check (length(match_key) = 64),
  document_key text not null check (document_key in ('dokument','unterlag','bericht','protokoll','bescheinigung','zeugnis','bestätigung','vertr','rechnung','formular','nachweis','beleg','pdf','kopie')),
  document_label text not null check (length(document_label) between 1 and 40),
  sender_label text not null check (length(sender_label) between 1 and 180),
  subject text not null check (length(subject) between 1 and 220),
  evidence text not null check (length(evidence) between 1 and 480),
  received_at timestamptz not null,
  due_on date not null,
  status text not null default 'open' check (status in ('open','done','dismissed')),
  match_received_at timestamptz,
  match_evidence text check (length(match_evidence) <= 480),
  unique (user_id,provider,fingerprint,document_key)
);
create index lifecase_followups_owner_due on public.lifecase_followups(user_id,due_on) where status='open';
create index lifecase_followups_match on public.lifecase_followups(user_id,provider,match_key,document_key,received_at);

alter table public.lifecase_followups enable row level security;
revoke all on public.lifecase_followups from public, anon, authenticated;
grant select (id,provider,document_label,sender_label,subject,evidence,received_at,due_on,status,match_received_at,match_evidence)
  on public.lifecase_followups to authenticated;
grant update (status) on public.lifecase_followups to authenticated;
grant select, insert, update on public.lifecase_followups to service_role;
create policy lifecase_followups_owner_read on public.lifecase_followups for select to authenticated
using ((select auth.uid())=user_id and (select auth.jwt()->>'aal')='aal2' and coalesce((select auth.jwt()->>'is_anonymous'),'false')='false');
create policy lifecase_followups_owner_decide on public.lifecase_followups for update to authenticated
using ((select auth.uid())=user_id and (select auth.jwt()->>'aal')='aal2' and coalesce((select auth.jwt()->>'is_anonymous'),'false')='false' and status='open')
with check ((select auth.uid())=user_id and (select auth.jwt()->>'aal')='aal2' and coalesce((select auth.jwt()->>'is_anonymous'),'false')='false' and status in ('done','dismissed'));


create function public.lifecase_store_followup_signal(
  p_owner uuid, p_provider text, p_fingerprint text, p_match_key text, p_received_at timestamptz,
  p_sender text, p_subject text, p_promises jsonb, p_delivered jsonb
) returns void language plpgsql security invoker set search_path = '' as $$
declare
  item jsonb;
  due_day date;
  received_day date;
  categories constant text[] := array['dokument','unterlag','bericht','protokoll','bescheinigung','zeugnis','bestätigung','vertr','rechnung','formular','nachweis','beleg','pdf','kopie'];
begin
  if p_owner is null or p_provider is null or p_provider not in ('google','microsoft') or
    p_fingerprint is null or p_fingerprint !~ '^[0-9a-f]{64}$' or p_match_key is null or p_match_key !~ '^[0-9a-f]{64}$' or
    p_received_at is null or p_sender is null or length(btrim(p_sender)) not between 1 and 180 or
    p_subject is null or length(btrim(p_subject)) not between 1 and 220 or
    jsonb_typeof(p_promises) is distinct from 'array' or jsonb_typeof(p_delivered) is distinct from 'array' or
    jsonb_array_length(p_promises)>4 or jsonb_array_length(p_delivered)>4 then
    raise exception 'Invalid follow-up signal';
  end if;
  -- The app already scans the opted-in inbox in a bounded window. Do not backfill mail from before opt-in
  -- or accidentally create durable suggestions after the owner disables the rule.
  if p_received_at < now()-interval '45 days' or p_received_at>now()+interval '5 minutes' or not exists (
    select 1 from public.lifecase_mail_rules where user_id=p_owner and enabled and p_received_at>=enabled_at) then
    return;
  end if;
  received_day := (p_received_at at time zone 'Europe/Zurich')::date;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('lifecase-followup:' || p_owner::text || ':' || p_match_key, 0));
  for item in select value from jsonb_array_elements(p_promises) loop
    if jsonb_typeof(item) is distinct from 'object' or (item->>'docKey') is null or not ((item->>'docKey')=any(categories)) or
      coalesce(length(btrim(item->>'document')),0) not between 1 and 40 or coalesce(length(btrim(item->>'evidence')),0) not between 1 and 480 or
      coalesce(item->>'due','') !~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}$' then continue; end if;
    begin due_day := (item->>'due')::date;
    exception when invalid_datetime_format or datetime_field_overflow then continue;
    end;
    if due_day<received_day or due_day>received_day+180 then continue; end if;
    insert into public.lifecase_followups(user_id,provider,fingerprint,match_key,document_key,document_label,sender_label,subject,evidence,received_at,due_on)
      values(p_owner,p_provider,p_fingerprint,p_match_key,item->>'docKey',item->>'document',p_sender,p_subject,item->>'evidence',p_received_at,due_day)
      on conflict(user_id,provider,fingerprint,document_key) do nothing;
  end loop;

  -- Only retain arrival evidence on an existing unique promise. An unmatched mail never
  -- creates a durable receipt row, so no extra mail storage or cleanup is required.
  -- If a newly arrived promise makes an earlier arrival hint ambiguous, remove that hint,
  -- not its source evidence or the promise itself.
  update public.lifecase_followups f set match_received_at=null,match_evidence=null
    where f.user_id=p_owner and f.provider=p_provider and f.match_key=p_match_key and f.status='open'
      and f.match_received_at is not null and exists (
        select 1 from public.lifecase_followups q where q.user_id=f.user_id and q.provider=f.provider
          and q.match_key=f.match_key and q.document_key=f.document_key and q.id<>f.id
          and q.received_at<f.match_received_at and (f.match_received_at at time zone 'Europe/Zurich')::date<=q.due_on+60
      );
  for item in select value from jsonb_array_elements(p_delivered) loop
    if jsonb_typeof(item) is distinct from 'object' or (item->>'docKey') is null or not ((item->>'docKey')=any(categories)) or
      coalesce(length(btrim(item->>'evidence')),0) not between 1 and 480 then continue; end if;
    with candidates as (
      select q.id,count(*) over() as n from public.lifecase_followups q
        where q.user_id=p_owner and q.provider=p_provider and q.match_key=p_match_key and q.document_key=item->>'docKey'
          and q.received_at<p_received_at and received_day<=q.due_on+60
    )
    update public.lifecase_followups f set match_received_at=p_received_at,match_evidence=item->>'evidence'
      from candidates c where c.n=1 and f.id=c.id and f.status='open'
        and (f.match_received_at is null or p_received_at < f.match_received_at);
  end loop;
  -- Status remains open until the user explicitly chooses done or dismissed.
end;
$$;
revoke all on function public.lifecase_store_followup_signal(uuid,text,text,text,timestamptz,text,text,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.lifecase_store_followup_signal(uuid,text,text,text,timestamptz,text,text,jsonb,jsonb) to service_role;


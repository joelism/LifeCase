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
using ((select auth.uid())=user_id and (select auth.jwt()->>'aal')='aal2');
create policy lifecase_followups_owner_decide on public.lifecase_followups for update to authenticated
using ((select auth.uid())=user_id and (select auth.jwt()->>'aal')='aal2' and status='open')
with check ((select auth.uid())=user_id and (select auth.jwt()->>'aal')='aal2' and status in ('done','dismissed'));

-- A short-lived, service-only hashed index allows out-of-order arrival without keeping unrelated mail.
create table public.lifecase_followup_receipts (
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null check (provider in ('google','microsoft')),
  fingerprint text not null check (length(fingerprint)=64),
  match_key text not null check (length(match_key)=64),
  document_key text not null check (document_key in ('dokument','unterlag','bericht','protokoll','bescheinigung','zeugnis','bestätigung','vertr','rechnung','formular','nachweis','beleg','pdf','kopie')),
  received_at timestamptz not null,
  evidence text not null check (length(evidence) between 1 and 480),
  primary key (user_id,provider,fingerprint,document_key)
);
create index lifecase_followup_receipts_match on public.lifecase_followup_receipts(user_id,provider,match_key,document_key,received_at);
create index lifecase_followup_receipts_expiry on public.lifecase_followup_receipts(user_id,provider,received_at);
alter table public.lifecase_followup_receipts enable row level security;
revoke all on public.lifecase_followup_receipts from public, anon, authenticated;
grant select, insert, delete on public.lifecase_followup_receipts to service_role;

create function public.lifecase_store_followup_signal(
  p_owner uuid, p_provider text, p_fingerprint text, p_match_key text, p_received_at timestamptz,
  p_sender text, p_subject text, p_promises jsonb, p_delivered jsonb
) returns void language plpgsql security invoker set search_path = '' as $$
begin
  if p_provider not in ('google','microsoft') or length(p_fingerprint) <> 64 or length(p_match_key) <> 64
    or jsonb_typeof(p_promises) <> 'array' or jsonb_typeof(p_delivered) <> 'array'
    or jsonb_array_length(p_promises) > 4 or jsonb_array_length(p_delivered) > 4 then
    raise exception 'Invalid follow-up signal';
  end if;
  -- Serialise by mailbox conversation key: the poll reads independent messages concurrently.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_owner::text || ':' || p_match_key, 0));
  delete from public.lifecase_followup_receipts
    where user_id=p_owner and provider=p_provider and received_at < now()-interval '45 days';

  insert into public.lifecase_followups(user_id,provider,fingerprint,match_key,document_key,document_label,sender_label,subject,evidence,received_at,due_on)
    select p_owner,p_provider,p_fingerprint,p_match_key,item->>'docKey',item->>'document',p_sender,p_subject,item->>'evidence',p_received_at,(item->>'due')::date
    from jsonb_array_elements(p_promises) item
    on conflict(user_id,provider,fingerprint,document_key) do nothing;

  insert into public.lifecase_followup_receipts(user_id,provider,fingerprint,match_key,document_key,received_at,evidence)
    select p_owner,p_provider,p_fingerprint,p_match_key,item->>'docKey',p_received_at,item->>'evidence'
    from jsonb_array_elements(p_delivered) item
    on conflict(user_id,provider,fingerprint,document_key) do nothing;

  with available as (
    select q.id, r.received_at, r.evidence, count(*) over (partition by r.fingerprint,r.document_key) as candidates
    from public.lifecase_followup_receipts r
    join public.lifecase_followups q on
      q.user_id=r.user_id and q.provider=r.provider and q.match_key=r.match_key and q.document_key=r.document_key
      and r.received_at>q.received_at and r.received_at::date<=q.due_on+60
    where r.user_id=p_owner and r.provider=p_provider and r.match_key=p_match_key
  ), chosen as (
    select distinct on (id) id,received_at,evidence from available where candidates=1 order by id,received_at
  ), desired as (
    select f.id,c.received_at,c.evidence from public.lifecase_followups f
    left join chosen c on c.id=f.id
    where f.user_id=p_owner and f.provider=p_provider and f.match_key=p_match_key and f.status='open'
  )
  update public.lifecase_followups as f
    set match_received_at=d.received_at, match_evidence=d.evidence
    from desired d where f.id=d.id and f.status='open'
      and (f.match_received_at,f.match_evidence) is distinct from (d.received_at,d.evidence);
end;
$$;
revoke all on function public.lifecase_store_followup_signal(uuid,text,text,text,timestamptz,text,text,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.lifecase_store_followup_signal(uuid,text,text,text,timestamptz,text,text,jsonb,jsonb) to service_role;

-- Backend calendar guard only projects a few JSON keys for the authenticated rule owner.
grant select (fields, user_id, section, archived_at) on public.lifecase_records to service_role;

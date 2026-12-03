// Optional isolated PostgreSQL integration: install @electric-sql/pglite@0.3.14
// in a separate tooling directory and set LIFECASE_PGLITE_ENTRY to its absolute dist/index.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {inspectFollowup} from '../supabase/functions/lifecase-connect/followup-intake.js';

const modulePath=process.env.LIFECASE_PGLITE_ENTRY;
const owner='10000000-0000-4000-8000-000000000001', other='10000000-0000-4000-8000-000000000002';
const base=Date.now();
const day=offset=>new Date(base+offset*86400000).toISOString().slice(0,10);
const swiss=offset=>day(offset).split('-').reverse().join('.');
const source=(text,offset,extra={})=>inspectFollowup({sender:'Test · reply@example.invalid',
  subject:'AW: Unterlagen',conversationKey:'fixture-thread',date:day(offset)+'T12:00:00Z',text,...extra});
const original=source('Ich sende das Formular bis '+swiss(7)+'.',0);
const revised=source('Korrektur: Ich sende dasselbe Formular neu bis '+swiss(12)+'.',4);
const delivery=source('Im Anhang ist das Formular.',11,{hasAttachments:true});
const independent=source('Ich sende Ihnen ein weiteres Formular bis '+swiss(13)+'.',1);

test('isolated PostgreSQL: new dates remain reviewable, receipts match uniquely, and retries cannot change a review',
  {skip:!modulePath},async t=>{
  const {PGlite}=await import(modulePath);
  const pg=new PGlite();
  t.after(()=>pg.close());
  await pg.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key);
    insert into auth.users values ('${owner}'),('${other}');
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as
      $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
    grant usage on schema auth to authenticated;
    create table public.lifecase_records (fields jsonb,user_id uuid,section text,archived_at timestamptz);
  `);
  await pg.exec(await readFile(new URL('../supabase/migrations/20261202190000_lifecase_followups.sql',import.meta.url),'utf8'));
  const put=(signal,n,key,user=owner)=>pg.query(
    'select public.lifecase_store_followup_signal($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [user,'microsoft',n.repeat(64),key.repeat(64),signal.receivedAt,signal.sender,signal.subject,
      JSON.stringify(signal.promises),JSON.stringify(signal.delivered)]);
  const records=async (key,user=owner)=>(await pg.query(
    `select id, due_on::text, original_due_on::text, revision_due_on::text, revision_id,
      revision_evidence, evidence, applied_revision_evidence, match_evidence, status
      from public.lifecase_followups where match_key=$1 and user_id=$2 and not revision_candidate order by received_at`,
    [key.repeat(64),user])).rows;
  const decide=async (user,row,accept)=>(await pg.query(
    'select public.lifecase_decide_followup_revision($1,$2,$3,$4) as saved',
    [user,row.id,row.revision_id,accept])).rows[0].saved;
  await pg.exec('set role service_role');
  for(const [key,order] of [['a',[[original,'1'],[revised,'2'],[delivery,'3']]],['b',[[delivery,'4'],[revised,'5'],[original,'6']]]]) {
    for(const [signal,n] of order) await put(signal,n,key);
    for(const [signal,n] of order) await put(signal,n,key);
    const pending=await records(key);
    assert.equal(pending.length,1);
    const [row]=pending;
    assert.equal(row.due_on,day(7));
    assert.equal(row.revision_due_on,day(12));
    assert.match(row.revision_evidence,/Korrektur/);
    assert.equal(row.match_evidence,null);
    assert.equal(await decide(other,row,true),false);
    assert.equal(await decide(owner,row,true),true);
    assert.equal(await decide(owner,row,true),false);
    for(const [signal,n] of order) await put(signal,n,key);
    const [after]=await records(key);
    assert.equal(after.id,row.id);
    assert.equal(after.status,'open');
    assert.equal(after.due_on,day(12));
    assert.equal(after.original_due_on,day(7));
    assert.equal(after.revision_id,null);
    assert.ok(after.evidence.includes(swiss(7)));
    assert.ok(after.applied_revision_evidence.includes(swiss(12)));
    assert.match(after.match_evidence,/Im Anhang/);
  }
  await put(revised,'7','c');
  await put(original,'8','c');
  assert.equal((await records('c'))[0].revision_due_on,day(12));
  await put(independent,'9','c');
  await put(delivery,'a','c');
  const ambiguous=await records('c');
  assert.deepEqual(ambiguous.map(r=>r.due_on),[day(7),day(13)]);
  assert.ok(ambiguous.every(r=>!r.revision_id&&!r.match_evidence));
  await put(original,'b','d');
  await put(revised,'c','d');
  assert.equal(await decide(owner,(await records('d'))[0],false),true);
  await put(revised,'c','d');
  assert.equal((await records('d'))[0].revision_id,null);
  assert.equal((await records('d'))[0].due_on,day(7));
  await put(original,'d','e',other);
  await pg.exec(`reset role; set role authenticated;
    set request.jwt.claim.sub = '${owner}'; set request.jwt.claims = '{"aal":"aal2"}';`);
  assert.equal((await pg.query('select id from public.lifecase_followups where not revision_candidate')).rows.length,5);
  await assert.rejects(pg.query('select match_key from public.lifecase_followups'),/permission denied/);
  await assert.rejects(pg.query('select public.lifecase_decide_followup_revision(null,null,null,true)'),/permission denied/);
  await pg.exec(`set request.jwt.claims = '{"aal":"aal1"}'`);
  assert.equal((await pg.query('select id from public.lifecase_followups')).rows.length,0);
});

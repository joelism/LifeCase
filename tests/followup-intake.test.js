import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectFollowup, recordFollowupSignals } from '../supabase/functions/lifecase-connect/followup-intake.js';
import { messageDetail } from '../supabase/functions/lifecase-connect/providers.js';
import { followupDraft, followupTiming } from '../src/followup-model.js';

const mail = (text, more = {}) => ({ date:'2026-12-02T22:05:00.000Z', sender:'Testperson · kontakt@example.invalid',
  subject:'Besprechung 123', text, hasAttachments:false, conversationKey:'thread-A', ...more });

test('explicit promise takes only one due date and exact source sentence', () => {
  const p=inspectFollowup(mail('Hallo zusammen. Ich schicke dir das Dokument bis Freitag.'));
  assert.deepEqual(p.promises,[{docKey:'dokument',document:'Dokument',due:'2026-12-04',evidence:'Ich schicke dir das Dokument bis Freitag.'}]);
  const explicit=inspectFollowup(mail('Wir werden Ihnen den Vertrag bis zum 11.12.2026 zusenden.'));
  assert.equal(explicit?.promises[0]?.due,'2026-12-11');
  const nearMidnight=inspectFollowup(mail('Ich sende dir den Bericht bis morgen.',{date:'2026-12-02T23:30:00Z'}));
  assert.equal(nearMidnight.promises[0].due,'2026-12-04');
});

test('ignores tentative, dated historical, quoted and non-self commitments', () => {
  for(const statement of ['Ich schicke dir das Dokument vielleicht bis Freitag.','Falls es klappt, schicke ich dir das Dokument bis Freitag.',
    'Ich habe dir das Dokument bis Freitag geschickt.','Maria schickt dir das Dokument bis Freitag.',
    'Danke.\n> Ich schicke dir das Dokument bis Freitag.','Ich schicke dir das Dokument bis Freitag oder Montag.',
    'Ich meine, Thomas schickt dir das Dokument bis Freitag.','Schickst du das Dokument bis Freitag?','Ich werde dich informieren, wer das Dokument bis Freitag zusenden kann.']) {
    assert.equal(inspectFollowup(mail(statement)),null,statement);
  }
});

test('delivery needs an actual attachment, reply, document category and literal new statement', () => {
  const reply = {subject:'AW: Besprechung 123',hasAttachments:true};
  const got = inspectFollowup(mail('Im Anhang findest du das Dokument.',reply));
  assert.deepEqual(got.delivered,[{docKey:'dokument',evidence:'Im Anhang findest du das Dokument.'}]);
  assert.equal(got.matchInput,inspectFollowup(mail('Ich sende dir das Dokument bis Freitag.')).matchInput);
  for (const m of [mail('Im Anhang findest du das Dokument.',{...reply,hasAttachments:false}),mail('Im Anhang findest du das Dokument.',{hasAttachments:true}),
    mail('Danke.\n> Im Anhang findest du das Dokument.',reply),mail('Kein Dokument im Anhang.',reply)]) assert.equal(inspectFollowup(m),null);
});

test('RPC keeps only bounded signals and maps a missing migration conservatively', async () => {
  let payload;
  const service={rpc:async (name,params)=>{ assert.equal(name,'lifecase_store_followup_signal');payload=params;return {error:{code:'PGRST202'}}; }};
  const unknown='Weitere private Angaben, die nicht aufbewahrt werden sollen.';
  await recordFollowupSignals(service,{owner:'fixture',provider:'microsoft',account:'fixture-acct',fingerprint:'x'.repeat(64),
    mail:mail('Ich sende dir das Dokument bis Freitag. '+unknown)});
  assert.equal(payload.p_match_key.length,64);
  assert.ok(!JSON.stringify(payload).includes(unknown));
  assert.deepEqual(payload.p_delivered,[]);
});

test('timing labels and unsent drafts are local and do not mutate promises', () => {
  const record={due_on:'2026-12-04',subject:'Re: Besprechung 123',document_label:'Dokument',status:'open'};
  assert.deepEqual(['03','04','05'].map(day=>followupTiming(record,'2026-12-'+day)),['Offen','Heute fällig','Überfällig']);
  const draft=followupDraft(record,'4. Dezember');
  assert.equal(draft.subject,'AW: Besprechung 123');
  assert.match(draft.body,/4\. Dezember/);
  assert.equal(record.status,'open');
});

test('automatic calendar import yields to a possible same appointment or schedule conflict', async () => {
  const { appointmentReviewReason } = await import('../supabase/functions/lifecase-connect/mail-poll.js');
  const proposal={date:'2026-12-04',time:'14:30',title:'AW: Einladung: Standortgespräch'};
  assert.match(appointmentReviewReason(proposal,[{day:'2026-12-04',start:'15:00',title:'Standortgespräch',kind:'Gespräch',state:'Offen'}]),/Änderung/);
  assert.match(appointmentReviewReason(proposal,[{day:'2026-12-04',start:'13:00',end:'17:00',title:'Spätschicht',kind:'Schicht',state:'Offen'}]),/Überschneidung/);
  assert.equal(appointmentReviewReason(proposal,[{day:'2026-12-04',start:'13:00',end:'17:00',title:'Spätschicht',kind:'Schicht',state:'Abgesagt'}]),'');
  assert.match(appointmentReviewReason({...proposal,time:'01:30'},[{day:'2026-12-03',start:'22:00',end:'02:00',endDay:'2026-12-04',kind:'Schicht',state:'Offen'}]),/Überschneidung/);
});

test('same sender and subject in different provider threads never yield the same match key', async () => {
  const requests=[];
  const service={rpc:async (_,row)=>{ requests.push(row);return {}; }};
  const send=async (fingerprint,m)=>recordFollowupSignals(service,{owner:'fixture',provider:'microsoft',account:'fixture-acct',fingerprint:fingerprint.repeat(64),mail:m});
  await send('a',mail('Ich sende dir den Bericht bis Freitag.'));
  await send('b',mail('Im Anhang findest du den Bericht.',{subject:'AW: Besprechung 123',hasAttachments:true,conversationKey:'thread-B'}));
  await send('c',mail('Im Anhang findest du den Bericht.',{subject:'AW: Unterlagen',hasAttachments:true}));
  await send('d',mail('Im Anhang findest du den Bericht.',{subject:'AW: Besprechung 123',hasAttachments:true,conversationKey:''}));
  await send('e',mail('Ich sende dir den Bericht bis Freitag.',{conversationKey:''}));
  await send('f',mail('Ich sende dir den Bericht bis Freitag.',{conversationKey:''}));
  assert.equal(requests.length,5);
  assert.notEqual(requests[0].p_match_key,requests[1].p_match_key);
  assert.equal(requests[0].p_match_key,requests[2].p_match_key);
  assert.notEqual(requests[3].p_match_key,requests[4].p_match_key);
  assert.notEqual(requests[3].p_match_key,requests[0].p_match_key);
});
test('Gmail sees a nested non-inline file, ignores a named inline signature and exposes only the internal thread key', async t => {
  const signature={filename:'logo.png',mimeType:'image/png',body:{attachmentId:'signature'},headers:[{name:'Content-ID',value:'<logo>'},{name:'Content-Disposition',value:'inline; filename=logo.png'}]};
  const pdf={filename:'Bericht.pdf',mimeType:'application/pdf',body:{attachmentId:'report'},headers:[{name:'Content-Disposition',value:'attachment; filename=Bericht.pdf'}]};
  const calls=t.mock.method(global,'fetch',async input=>{
    const u=new URL(input);
    const real=u.pathname.endsWith('/with-report');
    const onlyInline=u.pathname.endsWith('/inline-only');
    assert.ok(real||onlyInline,'provider only reads message metadata/body, not attachment bytes');
    return Response.json({id:'fixture',threadId:'gmail-thread-A',internalDate:'1796220300000',payload:{mimeType:'multipart/related',parts:[{parts:real?[signature,pdf]:[signature]}]}});
  });
  const real=await messageDetail('google','fixture','with-report',false);
  const inline=await messageDetail('google','fixture','inline-only',false);
  const ui=await messageDetail('google','fixture','with-report');
  assert.deepEqual([real.hasAttachments,real.conversationKey,inline.hasAttachments,ui.conversationKey],[true,'gmail-thread-A',false,undefined]);
  assert.equal(calls.mock.callCount(),3);
});
test('Outlook follow-up metadata uses Graph conversationId and excludes the key from the UI response', async t => {
  const calls=t.mock.method(global,'fetch',async input=>{
    const u=new URL(input);
    assert.ok(!u.pathname.endsWith('/attachments'),'Outlook hasAttachments already excludes inline-only MIME parts');
    const fields=u.searchParams.get('$select');
    return Response.json({id:'fixture',receivedDateTime:'2026-12-02T22:05:00Z',hasAttachments:false,...(fields.includes('conversationId')?{conversationId:'AAQkA/1+='}:{})});
  });
  const detail=await messageDetail('microsoft','fixture','example',false);
  const ui=await messageDetail('microsoft','fixture','example');
  assert.equal(detail.conversationKey,'AAQkA/1+=');
  assert.equal(ui.conversationKey,undefined);
  assert.equal(calls.mock.callCount(),2);
});

test('a same-thread correction carries both original wording and an explicit revision signal',()=>{
  const reply={subject:'AW: Besprechung 123',conversationKey:'thread-123'};
  for(const text of ['Korrektur: Ich sende Ihnen dasselbe Formular neu bis 15.12.2026.',
                     'Ich sende Ihnen das Formular neu bis 15.12.2026.']) {
    const proposal=inspectFollowup(mail(text,reply)).promises[0];
    assert.deepEqual(proposal,{docKey:'formular',document:'Formular',due:'2026-12-15',evidence:text,revision:true});
    assert.equal(inspectFollowup(mail(text,{...reply,conversationKey:undefined})),null);
  }
  const distinct=inspectFollowup(mail('Ich schicke Ihnen ein weiteres Formular bis 17.12.2026.',reply));
  assert.equal(distinct.promises[0].revision,undefined);
});

test('a presentation is not a delivery promise, but an explicit send is',()=>{
  assert.equal(inspectFollowup(mail('Ich stelle Ihnen das Formular am 15.12.2026 vor.')),null);
  assert.equal(inspectFollowup(mail('Ich stelle Ihnen das Formular bis 15.12.2026 zu.')).promises[0].due,'2026-12-15');
});

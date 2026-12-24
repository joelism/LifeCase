import test from 'node:test';
import assert from 'node:assert/strict';
import { detectAppointments } from '../supabase/functions/lifecase-connect/appointment-intake.js';

const reference = new Date('2026-11-27T18:00:00Z');

test('clear rescheduling points to only the stated replacement date and time, always for review', () => {
  const [entry,...extra]=detectAppointments({subject:'Terminverschiebung',body:'Ihr Arzttermin am 03.12.2026 um 16 Uhr wird auf 04.12.2026 um 17 Uhr verschoben.',reference});
  assert.equal(extra.length,0);
  assert.equal(entry.date,'2026-12-04'); assert.equal(entry.time,'17:00');
  assert.equal(entry.automatic,false); assert.match(entry.reviewReason,/Terminverschiebung/);
});
test('clear same-day move uses the newly specified time rather than obsolete one',()=>{
  const entries=detectAppointments({subject:'Terminverschiebung',body:'Ihr Arzttermin am 03.12.2026 um 16 Uhr wurde verschoben. Neu um 17 Uhr.',reference});
  assert.deepEqual(entries.map(x=>[x.date,x.time,x.automatic]),[['2026-12-03','17:00',false]]);
});
test('explicit timezone requires user review; German verb ist is not a timezone',()=>{
  const proposed=(body)=>detectAppointments({subject:'Terminbestätigung',body,reference})[0];
  assert.equal(proposed('Ihr Termin am 03.12.2026 ist um 15:30 Uhr.').automatic,true);
  const zone=proposed('Ihr Termin am 03.12.2026 ist um 15:30 UTC.');
  assert.equal(zone.automatic,false); assert.match(zone.reviewReason,/Zeitzone/);
});
test('cancellation not treated as clear date change; mixed cancellation remains ambiguous',()=>{
  const a=detectAppointments({subject:'Terminabsage',body:'Ihr Termin am 03.12.2026 um 16 Uhr wurde abgesagt.',reference});
  assert.match(a[0].reviewReason,/^Absage/); assert.equal(a[0].automatic,false);
  const mixed=detectAppointments({subject:'Terminverschiebung',body:'Ihr Termin am 03.12.2026 um 16 Uhr wurde abgesagt und auf 04.12.2026 um 17 Uhr verschoben.',reference});
  assert.equal(mixed.length,2); assert.ok(mixed.every(x=>!x.automatic && /Absage oder Verschiebung/.test(x.reviewReason)));
});

test('a misleading invitation subject never turns an uncertain or informational body into a confirmed appointment',async()=>{
  const reference=new Date('2026-12-24T19:43:00Z');
  const {guardAutomaticMail}=await import('../supabase/functions/lifecase-connect/mail-poll.js');
  for(const [subject,body] of [
    ['Einladung zum Gespräch','Passt Ihnen der 18. Januar 2027 um 15:00 Uhr?'],
    ['Einladung zum Gespräch','Als provisorischen Termin habe ich den 18. Januar 2027 um 15:00 Uhr reserviert.'],
    ['Bestätigung Gespräch','Der Termin am 18. Januar 2027 um 15:00 Uhr ist nicht bestätigt.'],
    ['WG: Einladung zum Gespräch','Nur zur Kenntnis: Das ist der Termin meiner Kollegin am 18. Januar 2027 um 15:00 Uhr.'],
    ['Einladung zum Gespräch','Ich kann am 18. Januar 2027 um 15:00 Uhr nicht teilnehmen.'],
    ['Invitation: meeting','Does 18 January 2027 at 15:00 work for you?'],
    ['Terminbestätigung','Ihr Termin am 18. Januar 2027 um 15:00 Uhr ist vorläufig.'],
    ['Terminbestätigung','Unser Gespräch am 18. Januar 2027 um 15:00 Uhr ist noch nicht definitiv bestätigt.'],
    ['Einladung zum Gespräch','Wäre der 18. Januar 2027 um 15:00 Uhr in Ordnung?\n> Wir bestätigen Ihren Termin.'],
    ['WG: Einladung zum Gespräch','Ihr Termin findet am 18. Januar 2027 um 15:00 Uhr statt.'],
    ['Terminbestätigung','Am 18. Januar 2027 um 15:00 Uhr.'],
    ['Terminbestätigung','Ihr Termin ist am 18. Januar 2027 um 15:00 Uhr möglich.'],
    ['Terminbestätigung','Wir haben am 18. Januar 2027 um 15:00 Uhr noch keinen Termin vereinbart.'],
  ]){
    const [row]=detectAppointments({subject,body,reference});
    assert.ok(row,body);assert.equal(row.automatic,false,body);
    let called=0;
    const guarded=await guardAutomaticMail(row,async()=>{called++;return []},reference);
    assert.equal(guarded.automatic,false,body);assert.equal(called,0);
  }
});
test('affirmative current-message invitations and confirmations stay automatic after a successful calendar check',async()=>{
  const reference=new Date('2026-12-24T19:43:00Z');
  const {guardAutomaticMail}=await import('../supabase/functions/lifecase-connect/mail-poll.js');
  for(const [subject,body] of [
    ['Einladung zum Gespräch','Wir laden Sie am 18. Januar 2027 um 15:00 Uhr zum Gespräch ein.'],
    ['Bestätigung Gespräch','Hiermit bestätigen wir Ihren Termin am 18. Januar 2027 um 15:00 Uhr.'],
    ['Terminbestätigung','Ihr Termin findet am 18. Januar 2027 um 15:00 Uhr statt.'],
    ['Terminbestätigung','Ihr Termin ist am 18. Januar 2027 um 15:00 Uhr.'],
    ['Meeting confirmation','Your appointment is confirmed for 18 January 2027 at 15:00'],
  ]){
    const [row]=detectAppointments({subject,body,reference});
    assert.ok(row,body); assert.equal(row.automatic,true,body);
    assert.equal((await guardAutomaticMail(row,async()=>[],reference)).automatic,true,body);
  }
});

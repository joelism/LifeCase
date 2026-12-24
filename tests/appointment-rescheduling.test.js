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

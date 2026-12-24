import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectFollowup } from '../supabase/functions/lifecase-connect/followup-intake.js';
const mail=(text,more={})=>({date:'2026-12-02T22:05:00.000Z',sender:'Testperson · kontakt@example.invalid',subject:'Besprechung 123',text,hasAttachments:false,...more});
test('only direct explicit promised delivery dates are considered',()=>{
  assert.equal(inspectFollowup(mail('Ich sende dir den Bericht bis Freitag.')).promises[0].due,'2026-12-04');
  assert.equal(inspectFollowup(mail('Wir werden Ihnen den Vertrag bis zum 11.12.2026 zusenden.')).promises[0].due,'2026-12-11');
  for(const m of [
    mail('Ich schicke dem Arzt das Dokument bis Freitag.'),
    mail('Ich sende dir das Dokument, das am Freitag erstellt wurde.'),
    mail('Ich sende dir das Dokument bis Mittwoch.'),
    mail('Ich sende dir das Dokument bis Freitag.',{subject:'WG: Besprechung 123'}),
    mail('Ich stelle Ihnen eine Frage zum Dokument bis Freitag.'),
    mail('Ich sende dir das Dokument bis Freitag oder Montag.'),
    mail('Ich sende dir das Dokument wahrscheinlich bis Freitag.'),
    mail('Ich sende dir das Dokument bis Freitag. Falls es klappt.'),
    mail('Ich sende dir das Dokument vermutlich bis Freitag.'),
    mail('Ich sende dir das Dokument bis Freitag, sofern es klappt.'),
  ]) assert.equal(inspectFollowup(m),null,m.text);
  assert.equal(inspectFollowup(mail('Ich sende dir das Dokument bis Freitag. Falls Sie Fragen haben, melden Sie sich.')).promises[0].due,'2026-12-04');
});
test('long or quoted clauses cannot supply misleading truncated promises',()=>{
  assert.equal(inspectFollowup(mail('Ich sende dir das Dokument bis Freitag '+('lang '.repeat(110))+' falls es klappt.')),null);
  const p=inspectFollowup(mail('Ich sende dir den Bericht bis morgen.',{date:'2026-12-02T23:30:00Z'}));
  assert.equal(p.promises[0].due,'2026-12-04');
  assert.equal(inspectFollowup(mail('Danke.\n> Ich sende dir den Bericht bis Freitag.')),null);
});

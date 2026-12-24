import test from 'node:test';
import assert from 'node:assert/strict';
import { appointmentSuggestionLocation, isAdministrativeMailDate, detectAppointments, detectShifts, readDates } from '../supabase/functions/lifecase-connect/appointment-intake.js';
import { incomingMailPage } from '../supabase/functions/lifecase-connect/providers.js';
import { planCandidates } from '../src/scan-layout.js';
import { calendarFile } from '../src/calendar-file.js';
import { shoppingPage } from '../src/daily-views.js';

const reference = new Date('2026-11-27T18:00:00Z');

test('a confirmed Swiss appointment has one explicit time and source evidence', () => {
  const [match] = detectAppointments({ subject: 'Terminbestätigung Sprechstunde',
    body: 'Ihr Termin ist am 30. November 2026 um 08.10 Uhr.\nOrt: Praxis Aarau\n> Am 3.12.2026 um 09:00',
    reference });
  assert.equal(match.date, '2026-11-30');
  assert.equal(match.time, '08:10');
  assert.equal(match.location, 'Praxis Aarau');
  assert.match(match.evidence, /8\.10 Uhr/);
  assert.equal(match.automatic, true);
  assert.equal(readDates('31.11.2026', reference).length, 0);
});

test('cancellations, ambiguous proposals, receipts and signatures are handled conservatively', () => {
  const [canceled] = detectAppointments({ subject: 'Termin abgesagt',
    body: 'Das Gespräch am 30.11.2026 um 14:30 Uhr findet nicht statt.', reference });
  assert.equal(canceled.automatic, false);
  assert.match(canceled.reviewReason, /Absage/);
  const alternatives = detectAppointments({ subject: 'Terminbestätigung',
    body: 'Voraussichtlich am 30.11.2026 um 15 Uhr.\nAlternativ 1.12.2026 um 09 Uhr.', reference });
  assert.equal(alternatives.length, 2);
  assert.ok(alternatives.every(item => !item.automatic));
  assert.deepEqual(detectAppointments({ subject: 'Ihre Onlinebestellung', body: 'Zustellung 30.11.2026 um 15 Uhr.', reference }), []);
});

test('scanning recognises separate date and time lines and overnight shifts', () => {
  const [scan] = detectAppointments({ mode: 'scan', body: 'Nächster Besuch\nDatum: 30.11.26\nUhrzeit: 14:30', reference });
  assert.equal(scan.date, '2026-11-30');
  assert.equal(scan.time, '14:30');
  const shifts = detectShifts('Mo 30.11.2026\n08.10–17.00\nDi 1.12.2026 18:00–02:00', reference);
  assert.deepEqual(shifts.map(row => [row.date, row.time, row.endTime]), [
    ['2026-11-30', '08:10', '17:00'], ['2026-12-01', '18:00', '02:00'],
  ]);
  const exported = calendarFile([{ row: { id: 'shift' }, date: '2026-12-01', endDate: '2026-12-02', time: '18:00', endTime: '02:00', kind: 'Schicht' }]);
  assert.match(exported, /DTEND;TZID=Europe\/Zurich:20261202T020000/);
});

test('team plan assigns only the named row to columns and leaves a free day empty', () => {
  const line = (text, spaced) => ({ text, offsets: spaced.map(([word, x]) => ({ index: text.indexOf(word), x })) });
  const result = { text: '', lines: [
    line('30.11.2026 01.12.2026 02.12.2026', [['30.11', 190], ['01.12', 350], ['02.12', 510]]),
    line('Testperson 07:00-12:00 12:00-17:00', [['Testperson', 10], ['07:00', 192], ['12:00-17', 512]]),
    line('Andere 10:00-19:00', [['Andere', 10], ['10:00', 350]]),
  ] };
  const matches = planCandidates(result, reference, { team: true, employee: 'Testperson' });
  assert.deepEqual(matches.map(row => [row.date, row.time]), [['2026-11-30','07:00'], ['2026-12-02','12:00']]);
  assert.deepEqual(planCandidates(result, reference, { team: true, employee: 'Fehlt' }), []);
});

test('mail polling restricts both providers to inbox and a received time', async t => {
  const fake = t.mock.method(global, 'fetch', async input => {
    const url = new URL(input);
    if (url.hostname.includes('googleapis')) return Response.json({ messages: [{ id: 'mail1' }] });
    return Response.json({ value: [{ id: 'mail2', receivedDateTime: '2026-11-27T10:15:00Z' }] });
  });
  assert.deepEqual((await incomingMailPage('google', 'qa', reference, null, 60)).rows, [{ id: 'mail1' }]);
  assert.equal((await incomingMailPage('microsoft', 'qa', reference, null, 60)).rows[0].id, 'mail2');
  const urls = fake.mock.calls.map(call => new URL(call.arguments[0]));
  assert.equal(urls[0].searchParams.get('labelIds'), 'INBOX');
  assert.match(urls[0].searchParams.get('q'), /^after:\d{10}$/);
  assert.match(urls[1].pathname, /mailFolders\/inbox/);
  assert.match(urls[1].searchParams.get('$filter'), /receivedDateTime ge /);
});

test('shopping list exposes quantities, escaped labels, and the open count', () => {
  const html = shoppingPage([{ id: 'a', section: 'Einkaufen', fields: { title: 'Test', items: [
    { id: '1', name: 'Milch', quantity: '2 l', done: false }, { id: '2', name: 'Tomaten < 1 kg', quantity: '', done: true },
  ] } }], { listId: 'a' });
  assert.match(html, /1 offen/);
  assert.match(html, /2 l/);
  assert.match(html, /Tomaten &lt; 1 kg/);
  assert.match(html, /Abgehakt · 1/);
});

test('mail distinguishes explicit appointment time from opening hours and requires review when no time is clear', () => {
  const subject = 'Terminbestätigung';
  const lookup = body => detectAppointments({ subject, body, reference })[0];
  const confirmed = lookup('Ihr Termin am 03.12.2026 ist um 15:30 Uhr. Unsere Öffnungszeiten sind 08:00–12:00 Uhr.');
  assert.equal(confirmed.time, '15:30');
  assert.equal(confirmed.automatic, true);
  const sameClause = lookup('Ihr Termin am 03.12.2026 ist um 15:30 Uhr, unsere Öffnungszeiten sind 08:00–12:00 Uhr.');
  assert.equal(sameClause.automatic, false);
  const noTime = lookup('Ihr Termin ist am 03.12.2026.\nÖffnungszeiten 08:00–12:00 Uhr.');
  assert.equal(noTime.time, '');
  assert.equal(noTime.automatic, false);
  const conflicting = lookup('Start: 09:00 Uhr\nIhr Termin am 03.12.2026\nBeginn: 11:00 Uhr');
  assert.equal(conflicting.time, '');
  assert.equal(conflicting.automatic, false);
  const timeRange = lookup('Ihr Termin am 03.12.2026 ist von 14:00 bis 15:00 Uhr.');
  assert.deepEqual([timeRange.time, timeRange.endTime, timeRange.automatic], ['14:00','15:00',true]);
});

test('availability ends and quoted dates are never automatically recorded as appointment starts', () => {
  const subject = 'Terminanfrage gemeinsames Gespräch';
  const availability = 'Wir sind am Donnerstag, 3. Dezember, zwischen 14 und 18 Uhr verfügbar. Welche Uhrzeit passt?';
  const lookup = body => detectAppointments({subject, body, reference});
  const [proposal] = lookup(availability);
  assert.equal(proposal.date, '2026-12-03');
  assert.equal(proposal.time, '');
  assert.equal(proposal.automatic, false);
  assert.deepEqual(lookup('Um 15.00 Uhr würde passen. Ich schicke eine Einladung. \\-----Ursprüngliche Nachricht----- ' + availability), []);
  const [confirmed] = lookup('Der Termin ist am 03.12.2026 um 15 Uhr bestätigt. -----Ursprüngliche Nachricht----- ' + availability);
  assert.equal(confirmed.time, '15:00');
  assert.equal(confirmed.automatic, true);
});

test('invitation prose fills the complete Swiss address and saves entrance directions as source evidence', () => {
  const body='Ich lade Sie für das Gespräch, am 25.02.2027, um 14:00 Uhr, an die Beispielstrasse 1, in 5000 Aarau ein. Neu sind wir im gleichen Haus. Um in unser Büro, im 5.Stock zu gelangen, bitte ich Sie den hinteren Eingang zu benutzen.';
  const [candidate]=detectAppointments({subject:'Termin Standortgespräch',body,reference:new Date('2026-12-24')});
  assert.equal(candidate.location,'Beispielstrasse 1, 5000 Aarau');
  assert.equal(candidate.date,'2027-02-25');
  assert.equal(candidate.time,'14:00');
  assert.match(candidate.evidence,/5\.Stock.*hinteren Eingang/);
  assert.equal(appointmentSuggestionLocation({location:'',evidence:candidate.evidence}),candidate.location);
  assert.equal(appointmentSuggestionLocation({location:'Bereits korrigiert',evidence:candidate.evidence}),'Bereits korrigiert');
});

test('location recognition rejects signatures and ambiguous options; separate explicit location is retained', () => {
  const lookup=body=>detectAppointments({subject:'Terminbestätigung',body,reference:new Date('2026-12-24')});
  assert.equal(lookup('Ihr Termin findet am 25.02.2027 um 14:00 Uhr statt.\nFreundliche Grüsse\nBüro\nBeispielstrasse 1, 5000 Aarau')[0].location,'');
  assert.equal(lookup('Ihr Termin findet am 25.02.2027 um 14:00 Uhr statt.\nBüro\nBeispielstrasse 1, 5000 Aarau')[0].location,'');
  assert.equal(lookup('Ihr Termin findet am 25.02.2027 um 14:00 Uhr an der Beispielstrasse 1, 5000 Aarau oder an der Musterstrasse 2, 5001 Aarau statt.')[0].location,'');
  const [item]=lookup('Ihr Termin findet am 25.02.2027 um 14:00 Uhr statt.\nOrt: Musterstrasse 2, 5001 Aarau\nBitte beim Empfang melden.');
  assert.equal(item.location,'Musterstrasse 2, 5001 Aarau');
  assert.match(item.evidence,/Empfang/);
  const two=lookup('Am 25.02.2027 um 14:00 Uhr Termin an der Musterstrasse 2, 5001 Aarau.\nAm 26.02.2027 um 15:00 Uhr Gespräch an der Beispielstrasse 1, 5000 Aarau.');
  assert.deepEqual(two.map(x=>x.location),['Musterstrasse 2, 5001 Aarau','Beispielstrasse 1, 5000 Aarau']);
});

test('mail venue context excludes billing and correspondence, accepts arrival choices and stacked address labels',()=>{
  const lookup=body=>detectAppointments({subject:'Terminbestätigung',body,reference:new Date('2026-12-24')})[0];
  const when='Unser Gespräch findet am 18. Januar 2027 um 15:00 Uhr';
  for(const body of [
    when+' online statt.\nBitte senden Sie Ihre Rechnung an die Musterstrasse 8, 5000 Aarau.',
    when+' statt.\nBitte senden Sie Ihre Unterlagen an die Musterstrasse 8, 5000 Aarau.',
    when+' statt.\nRechnungsadresse: Musterstrasse 8, 5000 Aarau',
    when+' online statt.\nAdresse: Musterstrasse 8, 5000 Aarau',
    when+' statt.\nBitte senden Sie Ihre Rechnung postalisch.\nAdresse: Musterstrasse 8, 5000 Aarau',
  ]) assert.equal(lookup(body).location,'',body);
  assert.equal(lookup(when+' an der Beispielstrasse 1, 5000 Aarau statt. Bitte klingeln oder am Empfang melden.').location,'Beispielstrasse 1, 5000 Aarau');
  assert.equal(lookup(when+' an der Beispielstrasse 1, 5000 Aarau oder online statt.').location,'');
  assert.equal(lookup(when+' statt.\nOrt: Praxis Nord\nBitte senden Sie Ihre Rechnung an die Musterstrasse 8, 5000 Aarau.').location,'Praxis Nord');
  assert.equal(lookup(when+' an der Beispielstrasse 1, 5000 Aarau statt.\nBitte senden Sie Ihre Rechnung an die Musterstrasse 8, 5000 Aarau.').location,'Beispielstrasse 1, 5000 Aarau');
  for(const label of ['Treffpunkt:','Wir treffen uns an der']){
    const body=when+' statt.\n'+label+'\nMusterstrasse 8\n5000 Aarau\nBitte den Seiteneingang benutzen.';
    const proposal=lookup(body);
    assert.equal(proposal.location,'Musterstrasse 8, 5000 Aarau',label);
    assert.match(proposal.evidence,/Seiteneingang/);
    assert.equal(appointmentSuggestionLocation({location:'',evidence:proposal.evidence}),proposal.location);
  }
});

test('only a definite appointment is automatically eligible, even with a misleading confirmation subject',()=>{
  const reference=new Date('2026-12-24');
  const definite=detectAppointments({subject:'Standortgespräch',body:'Ich lade Sie für das Gespräch am 25.02.2027 um 14:00 Uhr an die Beispielstrasse 1, in 5000 Aarau ein.',reference})[0];
  assert.equal(definite.automatic,true);
  assert.equal(detectAppointments({subject:'Terminbestätigung',body:'Ihr Termin findet am 25.02.2027 um 14:00 Uhr statt. Parken ist möglich.',reference})[0].automatic,true);
  for(const prose of [
    'Ich schlage den Termin am 25.02.2027 um 14:00 Uhr vor.',
    'Der Termin am 25.02.2027 um 14:00 Uhr wäre möglich.',
    'Hätten Sie am 25.02.2027 um 14:00 Uhr Zeit für das Gespräch?',
    'Termin am 25.02.2027 um 14:00 Uhr, noch nicht bestätigt.',
    'Ich würde den Termin am 25.02.2027 um 14:00 Uhr vorschlagen.',
  ]){
    const [item]=detectAppointments({subject:'Terminbestätigung',body:prose,reference});
    assert.ok(item,prose);assert.equal(item.automatic,false,prose);
  }
});
test('automatic mail appointment checks connected calendars only for an otherwise confirmed candidate, fails closed on unavailable sources',async()=>{
  const {guardAutomaticMail}=await import('../supabase/functions/lifecase-connect/mail-poll.js');
  const candidate={title:'Standortgespräch',date:'2027-02-25',time:'14:00',automatic:true};
  assert.equal((await guardAutomaticMail(candidate,async()=>[])).automatic,true);
  const same={title:'Standortgespräch',date:candidate.date,time:'15:00',endTime:'15:30',busy:true};
  const overlap={title:'Arbeit',date:candidate.date,time:'13:00',endTime:'15:00',busy:true};
  for(const event of [same,overlap])assert.equal((await guardAutomaticMail(candidate,async()=>[event])).automatic,false);
  assert.equal((await guardAutomaticMail(candidate,async()=>[{...overlap,busy:false}])).automatic,true);
  assert.equal((await guardAutomaticMail(candidate,async()=>[{...overlap,allDay:true}])).automatic,true);
  assert.equal((await guardAutomaticMail(candidate,async()=>{throw Error('provider down')})).automatic,false);
  let calls=0;const tentative={...candidate,automatic:false};
  assert.equal(await guardAutomaticMail(tentative,async()=>{calls++;return []}),tentative);
  assert.equal(calls,0);
});

test('a change of contact person or reply deadline in an invitation is not a second appointment',()=>{
  const reference=new Date('2026-12-24');
  const note='Ab Januar betreut eine andere Bezugsperson den Fall. Gerne dürfen Sie Fragen und Anliegen bis zum 10.01.2027 an mich richten.';
  const body='Ich lade Sie zum Gespräch am 25.02.2027 um 14:00 Uhr an die Beispielstrasse 1, in 5000 Aarau ein.\n'+note;
  const rows=detectAppointments({subject:'Termin Standortgespräch',body,reference});
  assert.equal(rows.length,1);
  assert.equal(rows[0].date,'2027-02-25');
  assert.equal(rows[0].time,'14:00');
  assert.equal(rows[0].automatic,true);
  assert.equal(isAdministrativeMailDate(note,'2027-01-10',reference),true);
  assert.equal(isAdministrativeMailDate('Ihr Termin ist am 10.01.2027.', '2027-01-10',reference),false);
  assert.equal(isAdministrativeMailDate(note,'2027-02-25',reference),false);
});

test('timed contact and RSVP cutoff dates are not appointments; confirmed appointment alongside them stays automatic',()=>{
  const reference=new Date('2026-12-24T11:39:04Z');
  const contact='Für Fragen steht Ihnen das Sekretariat bis zum 10. Januar 2027 um 17:00 Uhr zur Verfügung.';
  const rsvp='Bitte bestätigen Sie Ihre Teilnahme bis zum 10. Januar 2027 um 17:00 Uhr.';
  const lookup=body=>detectAppointments({subject:'Einladung zum Gespräch',body,reference});
  assert.deepEqual(lookup(contact),[]);
  for(const cutoff of [contact,rsvp]){
    for(const separator of ['\n',' ']){
      const rows=lookup('Unser Gespräch findet am 18. Januar 2027 um 15:00 Uhr statt.'+separator+cutoff);
      assert.deepEqual(rows.map(x=>[x.date,x.time,x.automatic]),[['2027-01-18','15:00',true]]);
    }
  }
});
test('negated meetings and elapsed starts never auto-create a positive appointment',async()=>{
  const reference=new Date('2026-12-24T11:39:04Z');
  const lookup=body=>detectAppointments({subject:'Termin',body,reference});
  for(const text of ['Am 18. Januar 2027 um 15:00 Uhr findet kein Gespräch statt.','Unser Gespräch findet nicht am 18. Januar 2027 um 15:00 Uhr statt.']){
    const [row]=lookup(text);assert.equal(row.automatic,false);assert.match(row.reviewReason,/Absage/);
  }
  const {guardAutomaticMail}=await import('../supabase/functions/lifecase-connect/mail-poll.js');
  let calls=0;
  const candidate={title:'Termin',date:'2026-12-24',time:'10:00',automatic:true};
  const late=await guardAutomaticMail(candidate,async()=>{calls++;return []},reference);
  assert.equal(late.automatic,false);assert.equal(calls,0);
  assert.equal((await guardAutomaticMail({...candidate,endTime:'13:00'},async()=>[],reference)).automatic,true);
});

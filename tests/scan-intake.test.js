import test from 'node:test';
import assert from 'node:assert/strict';
import { documentDeadlines, scanPlanMode, scanShifts, scanDossiers, scanDocumentDates } from '../src/scan-intake.js';
const anchor = new Date('2026-12-02T12:00:00Z');
const today = '2026-12-02';

test('a date explicitly tied to the deadline is distinguished from the letter date', () => {
  const list = documentDeadlines('Brief vom 02.12.2026\nBitte reichen Sie die Unterlagen spätestens am 15.12.2026 ein.\nSenden Sie eine Kopie innert 10 Tagen ab Erhalt.',anchor);
  assert.deepEqual(list.map(x=>[x.kind,x.date]),[['Frist','2026-12-15'],['Frist','']]);
  assert.match(list[0].evidence,/Unterlagen/);
  assert.equal(documentDeadlines('Einsendeschluss: 10.12.2026 oder 11.12.2026',anchor)[0].date,'');
});
test('the scan prefers only a uniquely evidenced, active dossier', () => {
  const row = (id,title,archived_at=null) => ({id,section:'Fälle',fields:{title},archived_at});
  const entries = [row('iv','IV'),row('wohnen','Wohnen'),row('old','Altes Dossier','2026-11-01')];
  assert.equal(scanDossiers(entries,'Schreiben der IV zur Eingliederung').suggested,'iv');
  assert.equal(scanDossiers(entries,'Kontakt bei Wohnen und IV').suggested,'');
  assert.deepEqual(scanDossiers(entries,'Kontakt bei Wohnen und IV').matches.map(x=>x.id),['iv','wohnen']);
  assert.equal(scanDossiers(entries,'Altes Dossier').suggested,'');
});
test('plain and named shift plans never route through a dossier; only obvious schedules are automatic', () => {
  const personal = {text:'Mein Arbeitsplan\n03.12.2026 10:30–18:00\n04.12.2026 11:00–17:00'};
  assert.equal(scanPlanMode(personal),true);
  assert.deepEqual(scanShifts(personal,anchor,{today}).candidates.map(x=>x.time),['10:30','11:00']);
  assert.equal(scanShifts(personal,anchor,{today}).automatic,true);
  assert.equal(scanShifts({text:'Arbeitsplan\n03.12.2026 10:30–18:00'},anchor,{today}).needsIdentity,true);
  assert.equal(scanShifts({text:'Mein Arbeitsplan\n03.12.2026\n10:30–18:00'},anchor,{today}).automatic,false);
  assert.equal(scanShifts({text:'Mein Arbeitsplan\n03.12.2026 10:30–18:00\n03.12.2026 11:00–17:00'},anchor,{today}).automatic,false);
});

test('a mixed scan keeps the appointment and deadline, both with their original PDF line and page', () => {
  const line = 'Gültig bis 31.01.2027; Kontrolltermin am 15.01.2027 um 15:00 Uhr; Bericht bitte bis 20.01.2027 einreichen';
  const result=scanDocumentDates([{page:2,text:'Arztzeugnis\n'+line}],anchor);
  assert.deepEqual(result.candidates.map(x=>[x.kind || 'Termin',x.date,x.time]),[['Frist','2027-01-20',''],['Termin','2027-01-15','15:00']]);
  assert.ok(result.candidates.every(x=>x.evidence==='Seite 2: '+line));
  assert.deepEqual(result.unresolved,[]);
});

test('expiry scans do not guess the purpose of dates smushed together without a separator', () => {
  const line='Gültig bis 31.01.2027 Kontrolltermin am 15.01.2027 um 15:00 Uhr';
  assert.deepEqual(scanDocumentDates([{text:line}],anchor),{candidates:[],unresolved:[line]});
  assert.deepEqual(scanDocumentDates([{text:'Nur gültig bis 31.01.2027'}],anchor),{candidates:[],unresolved:[]});
  const [ordinary]=scanDocumentDates([{text:'Kontrolltermin am 15.01.2027 um 15:00 Uhr'}],anchor).candidates;
  assert.equal(ordinary.date,'2027-01-15');
  assert.equal(ordinary.time,'15:00');
});

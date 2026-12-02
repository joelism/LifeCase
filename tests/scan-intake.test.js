import test from 'node:test';
import assert from 'node:assert/strict';
import { documentDeadlines, scanPlanMode, scanShifts, scanDossiers } from '../src/scan-intake.js';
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

import test from 'node:test';
import assert from 'node:assert/strict';
import { documentDeadlines, scanPlanMode, scanShifts, scanDossiers, planSlotKey, planMatches, planDuration } from '../src/scan-intake.js';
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

const planAnchor=new Date('2027-01-02T08:00:00Z');
const parseWork=text=>scanShifts({text:'Mein Arbeitsplan\n'+text},planAnchor,{explicit:true,today:'2027-01-02'});
test('split work intervals and explicit pauses or meetings are reviewable as distinct typed entries',()=>{
  const split=parseWork('04.01.2027 10:30–12:00 / 13:00–18:00');
  assert.equal(split.automatic,false);
  assert.deepEqual(split.candidates.map(x=>[x.kind,x.date,x.time,x.endTime,x.title]),[
    ['Schicht','2027-01-04','10:30','12:00','Schicht'],['Schicht','2027-01-04','13:00','18:00','Schicht']]);
  const mixed=parseWork('04.01.2027 10:30–18:00 Pause 12:00–13:00\n05.01.2027 Gespräch 15:00–16:00');
  assert.equal(mixed.automatic,false);
  assert.deepEqual(mixed.candidates.map(x=>[x.kind,x.date,x.time]),[['Schicht','2027-01-04','10:30'],['Pause','2027-01-04','12:00'],['Termin','2027-01-05','15:00']]);
  const overnight=parseWork('04.01.2027 22:00–06:00');
  assert.equal(overnight.automatic,true);assert.equal(overnight.candidates[0].endDate,'2027-01-05');
});
test('free/cancelled, incomplete, alternatives and unreadable dated lines cannot silently write shifts',()=>{
  const mixed=parseWork('04.01.2027 10:00–18:00\n05.01.2027 frei (09:00–17:00)\n06.01.2027 08:00–17:00 abgesagt\n07.01.2027 11:30–?\n08.01.2027 11:30\n09.01.2027 10:00–18:00 oder 11:00–19:00');
  assert.equal(mixed.automatic,false);
  assert.deepEqual(mixed.candidates.map(x=>x.date),['2027-01-04']);
  assert.ok(mixed.issues.length>=5);
  assert.equal(parseWork('04.01.2027 10:00–18:00\n05.01.2027').automatic,false);
  assert.equal(parseWork('04.01.2027 10:00–18:00\n05.01.2027 frei').automatic,true);
});
test('team OCR refuses midpoint cells and obvious multi-person heading',()=>{
  const header={text:'Name 04.01.2027 05.01.2027',offsets:[{index:0,x:0},{index:5,x:100},{index:16,x:200}]};
  const row={text:'Testperson 10:00–18:00',offsets:[{index:0,x:0},{index:11,x:150}]};
  const result=scanShifts({text:'Teamplan\n'+header.text+'\n'+row.text,lines:[header,row]},planAnchor,{employee:'Testperson',team:true,today:'2027-01-02'});
  assert.equal(result.automatic,false);assert.equal(result.candidates.length,0);assert.match(result.issues[0].reason,/zwischen/);
  const own=parseWork('Name: Testperson\n04.01.2027 10:00–18:00\nName: Anderperson\n05.01.2027 10:30–18:30');
  assert.equal(own.automatic,false);assert.equal(own.needsIdentity,true);
});
test('plan slot key normalizes equivalent overnight slots and ignores differing scan provenance, with explicit replacement alternatives',()=>{
  const fields={kind:'Schicht',date:'2027-01-04',time:'22:00',endTime:'06:00',title:'Schicht'};
  const old={id:'old',section:'Kalender',fields:{...fields,title:'Filiale',endDate:'2027-01-05',intakeKey:'old-file'}};
  const changed={id:'different',section:'Kalender',fields:{...fields,time:'21:00',endDate:'2027-01-05'}};
  const archived={...old,id:'archive',archived_at:'2027-01-02T10:00Z'};
  const canceled={...old,id:'cancelled',fields:{...old.fields,status:'Abgesagt'}};
  assert.equal(planSlotKey(fields),planSlotKey(old.fields));
  const matches=planMatches([old,changed,archived,canceled],fields);
  assert.deepEqual(matches.same.map(x=>x.id),['old']);
  assert.deepEqual(matches.alternatives.map(x=>x.id),['different']);
  assert.deepEqual(matches.inactiveSame.map(x=>x.id),['archive','cancelled']);
  assert.equal(planSlotKey({...fields,time:'9:00',endTime:'16:00'}),planSlotKey({...fields,time:'09.00',endTime:'16:00'}));
  assert.notEqual(planSlotKey(fields),planSlotKey({...fields,kind:'Pause'}));
});

test('Swiss overnight shift duration accounts for DST, and ambiguous/gap endpoints never auto-save',()=>{
  assert.equal(planDuration({date:'2027-03-27',time:'22:00',endTime:'06:00'}),7*60);
  assert.equal(planDuration({date:'2027-10-30',time:'22:00',endTime:'06:00'}),9*60);
  assert.equal(planDuration({date:'2027-03-28',time:'02:30',endTime:'06:00'}),null);
  assert.equal(planDuration({date:'2027-10-31',time:'02:30',endTime:'06:00'}),null);
  const result=parseWork('28.03.2027 02:30–06:00');
  assert.equal(result.automatic,false);assert.match(result.issues[0].reason,/Zeitumstellung/);
});
test('a free team cell does not discard another clear shift; typed/cancelled cells and broken times remain reviewable',()=>{
  const line=(text,positions)=>({text,offsets:positions.map(([word,x])=>({index:text.indexOf(word),x}))});
  const header=line('Name 04.01.2027 05.01.2027 06.01.2027',[['Name',0],['04.01',100],['05.01',220],['06.01',340]]);
  const row=line('Testperson 10:00–18:00 Frei 09:00–17:00 abgesagt',[['Testperson',0],['10:00',102],['Frei',220],['09:00',342],['abgesagt',366]]);
  const result=scanShifts({text:'Teamplan\n'+header.text+'\n'+row.text,lines:[header,row]},planAnchor,{employee:'Testperson',team:true,today:'2027-01-02'});
  assert.equal(result.automatic,false);assert.deepEqual(result.candidates.map(c=>c.date),['2027-01-04']);
  assert.ok(result.issues.some(issue=>/nicht übernommen/i.test(issue.reason)));
});

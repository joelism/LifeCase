import test from 'node:test';
import assert from 'node:assert/strict';
import { mailActionDate,mailActionTiming,mailActionSeed,mailActionFields,matchingOpenTasks } from '../src/mail-action-model.js';

const caseRow=(id,title,status='Offen',archived_at=null)=>({id,section:'Fälle',fields:{title,status},archived_at});
const rows=[caseRow('good','Lehrvertrag Verlängerung'),caseRow('closed','Anderes Dossier','Abgeschlossen'),
  caseRow('old','Archiviertes Dossier','Offen','2026-10-10')];
const source={id:'action',action_label:'Formular einreichen',due_on:'2027-01-10',subject:'Lehrvertrag Verlängerung – Rückfrage',sender_label:'Empfang'};
test('incoming action with evidence supplies exact date/title and only a grounded draft Dossier',()=>{
  const seed=mailActionSeed(source,rows);
  assert.equal(seed.title,'Formular einreichen');
  assert.equal(seed.date,'2027-01-10');
  assert.equal(seed.caseId,'good');
  assert.deepEqual(seed.cases.map(row=>row.id),['good']);
  assert.equal(mailActionTiming(source,'2027-01-11'),'Überfällig');
  assert.equal(mailActionTiming(source,'2027-01-10'),'Heute fällig');
});
test('unknown, invalid and ambiguous dates remain optional for a task and never become a deadline',()=>{
  assert.equal(mailActionSeed({...source,due_on:null},rows).date,'');
  assert.equal(mailActionSeed({...source,due_on:'2027-02-30'},rows).date,'');
  assert.equal(mailActionTiming({due_on:null},'2027-01-10'),'Ohne Datum');
  assert.equal(mailActionDate('2027-01-10'),true);
  assert.deepEqual(mailActionFields({title:'  Antwort senden ',date:'',kind:'Aufgabe',caseId:''},rows),
    {title:'Antwort senden',date:'',kind:'Aufgabe',caseIds:[]});
  assert.throws(()=>mailActionFields({title:'Antwort senden',date:'',kind:'Frist'},rows),/gültiges Datum/);
});
test('review only allows edited title, date, kind and active case; source evidence stays server-owned',()=>{
  assert.deepEqual(mailActionFields({title:'Korrigiert',date:'2027-01-12',kind:'Frist',caseId:'good',notes:'injected',intakeKey:'other'},rows),
    {title:'Korrigiert',date:'2027-01-12',kind:'Frist',caseIds:['good']});
  for(const caseId of ['old','closed','other']) assert.throws(()=>mailActionFields({title:'A',date:'',kind:'Aufgabe',caseId},rows),/nicht mehr aktiv/);
  assert.throws(()=>mailActionFields({title:'',date:'',kind:'Aufgabe'},rows),/Titel/);
  assert.throws(()=>mailActionFields({title:'A',date:'2027-02-30',kind:'Aufgabe'},rows),/Datum/);
});
test('exact title/date duplicate hint only uses open local tasks and deadlines',()=>{
  const task=(id,fields,archived_at=null)=>({id,section:'Kalender',fields,archived_at});
  const kind={title:'Formular einreichen',kind:'Aufgabe',status:'Offen',date:source.due_on};
  const found=matchingOpenTasks(source,[
    task('same',{...kind}),task('article',{...kind,title:'Das Formular einreichen'}),task('finished',{...kind,status:'Erledigt'}),
    task('no-date',{...kind,date:''}),task('archived',{...kind},'2026-10-10'),task('appointment',{...kind,kind:'Termin'}),
  ]);
  assert.deepEqual(found.map(row=>row.id),['same','article']);
});

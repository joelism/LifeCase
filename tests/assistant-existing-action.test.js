import test from 'node:test';
import assert from 'node:assert/strict';
import {localExistingActionRequest,existingActionCandidates,existingActionPatch,existingActionLabel} from '../src/assistant-existing-action.js';
import {guardAssistantResult} from '../src/assistant-context.js';
const now=new Date('2026-12-24T08:00:00Z'), day='2026-12-24';
const row=(id,fields,section='Kalender')=>({id,section,revision:1,fields:{status:'Offen',...fields}});
const a=row('a',{title:'Arzttermin',kind:'Termin',date:day,time:'16:00',endTime:'16:45',location:'Praxis'});
const b=row('b',{title:'Arzttermin',kind:'Termin',date:day,time:'18:00',endTime:'18:45'});
const tasks=[row('invoice',{title:'Rechnung bezahlen',kind:'Aufgabe'}),row('review',{title:'Rechnung prüfen',kind:'Aufgabe'}),row('done',{title:'Rechnung bezahlen',kind:'Aufgabe',status:'Erledigt'})];
const request=input=>localExistingActionRequest(input,now);
const guard=(r,input,extra={})=>guardAssistantResult(r,{input,now,...extra}).result;
const workspace=(operation,pairs=[],extra={})=>({action:'workspace',operation,pairs,...extra});
test('explicit old/new time is grounded in a unique active existing appointment and preserves duration',()=>{
  const r=request('Verschiebe meinen Arzttermin am Donnerstag von 16 auf 17');
  assert.equal(r.oldTime,'16:00');assert.equal(r.newTime,'17:00');assert.equal(r.oldDate,day);
  assert.deepEqual(existingActionCandidates([a,b],r).map(x=>x.id),['a']);
  assert.deepEqual(existingActionPatch(a,r,[a,b],now),{time:'17:00',endTime:'17:45',endDate:''});
  assert.match(existingActionLabel(a,r,existingActionPatch(a,r,[a,b],now)),/16:00 → .*17:00/);
  assert.throws(()=>existingActionPatch(b,r,[a,b],now));
  const ambiguous=request('Kannst du meinen Arzttermin am Donnerstag auf 17 Uhr verschieben?');
  assert.deepEqual(existingActionCandidates([a,b],ambiguous).map(x=>x.id),['a','b']);
  const missing=request('Verschiebe meinen Arzttermin am Donnerstag von 15 auf 17');
  assert.deepEqual(existingActionCandidates([a,b],missing),[]);
});
test('completion only matches active relevant task and note append is literal and retains old content',()=>{
  const done=request('Die Rechnung habe ich bezahlt');
  assert.deepEqual(existingActionCandidates(tasks,done).map(x=>x.id),['invoice']);
  assert.deepEqual(existingActionPatch(tasks[0],done,tasks,now),{status:'Erledigt'});
  assert.equal(request('Habe ich die Rechnung bezahlt?'),null);
  assert.equal(request('Ich habe die Rechnung vielleicht bezahlt'),null);
  const dossier=row('case',{title:'Ausbildung',notes:'Bisherige Notiz'},'Fälle');
  const note=request('Schreib beim Fall Ausbildung dazu, dass ich Unterlagen morgen sende');
  const patch=existingActionPatch(dossier,note,[dossier],now);
  assert.equal(patch.notes,'Bisherige Notiz\n\ndass ich Unterlagen morgen sende');
  assert.deepEqual(existingActionPatch({...dossier,fields:{...dossier.fields,...patch}},note,[dossier],now),{});
});
test('reminder correction targets actual reminder only, without creating or granting notification permission',()=>{
  const r=request('Verschiebe meine Erinnerung am Donnerstag um 16 Uhr auf 17 Uhr');
  assert.equal(r.recordKind,'reminder');
  const reminder=row('rem',{title:'Tablette',kind:'Aufgabe',date:day,time:'16:00',timedReminderRequested:true});
  const misc=row('misc',{title:'Aufgabe',kind:'Aufgabe',date:day,time:'16:00',reminderDays:'0'});
  assert.deepEqual(existingActionCandidates([a,reminder,misc],r).map(x=>x.id),['rem']);
  assert.deepEqual(existingActionPatch(reminder,r,[reminder],now),{time:'17:00'});
  const past=request('Verschiebe meinen Arzttermin am Donnerstag von 16 auf 7');
  assert.throws(()=>existingActionPatch(a,past,[a],now));
});
test('model creation for move, completion and append cannot duplicate existing source',()=>{
  for(const input of ['Kannst du meinen Termin am Donnerstag auf 17 Uhr verschieben?','Die Rechnung habe ich bezahlt','Schreib beim Fall Ausbildung dazu, dass ich Unterlagen morgen sende']){
    assert.equal(guard(workspace('record_create'),input).action,'clarify',input);
    assert.equal(guard({action:'task',fields:{title:'Rechnung bezahlen',kind:'Aufgabe'}},input).action,'clarify',input);
  }
  assert.equal(guard(workspace('record_create',[{key:'title',value:'Ferien'}]),'Erstelle einen neuen Fall Ferien').action,'workspace');
  assert.equal(guard(workspace('record_create',[{key:'title',value:'Termin verschieben'}]),'Erstelle eine neue Aufgabe: Termin verschieben').action,'workspace');
  assert.equal(guard({action:'task',fields:{title:'Termin verschieben',kind:'Aufgabe'}},'Aufgabe: Termin verschieben').action,'task');
  assert.equal(guard(workspace('record_create',[{key:'title',value:'Termin verschieben'}]),'Notiere die Aufgabe Termin verschieben').action,'workspace');
});
test('unrelated shopping mutation and unsupported item or quantity cannot pass model guard',()=>{
  const milk=workspace('shopping_check',[{key:'Milch',value:''}]);
  assert.equal(guard(milk,'Die Rechnung habe ich bezahlt').action,'clarify');
  assert.equal(guard(milk,'Milch nicht gekauft').action,'clarify');
  assert.equal(guard(milk,'Brot gekauft').action,'clarify');
  assert.equal(guard(workspace('shopping_check',[{key:'Rechnung',value:''}]),'Rechnung habe ich abgehakt').action,'clarify');
  const clarified=guard(workspace('shopping_add',[{key:'Brot',value:''}]),'Brot',{priorUser:'Füge Artikel zur Einkaufsliste hinzu',priorAssistant:'Welche Artikel kommen auf die Einkaufsliste?'});
  assert.equal(clarified.operation,'shopping_add');
  assert.equal(guard(milk,'Milch gekauft').operation,'shopping_check');
  const add=workspace('shopping_add',[{key:'Milch',value:'2 Liter'},{key:'Brot',value:''}]);
  assert.equal(guard(add,'Setze Milch und Brot auf meine Einkaufsliste').pairs[0].value,'');
  assert.equal(guard(add,'Setze 2 Liter Milch und Brot auf meine Einkaufsliste').pairs[0].value,'2 Liter');
});
test('model ordinal never silently selects a target, field values match latest request only',()=>{
  const edit=(value,extra={})=>workspace('record_edit',[{key:'time',value}],{query:'Arzttermin',position:2,...extra});
  const input='Verschiebe meinen Arzttermin von 16 Uhr auf 17 Uhr';
  assert.equal(guard(edit('19:00'),input).action,'clarify');
  assert.equal(guard(edit('16:00'),input).action,'clarify');
  assert.equal(guard(edit('17:00'),input).position,0);
  assert.equal(guard(edit('17:00',{query:'Zahnarzt'}),input).action,'clarify');
  const wrongNote=workspace('record_edit',[{key:'notes',value:'Unterlagen gesendet.'}],{query:'Ausbildung'});
  assert.equal(guard(wrongNote,'Schreib beim Fall Ausbildung dazu, dass ich Unterlagen morgen sende').action,'clarify');
  assert.equal(guard(workspace('record_edit',[{key:'location',value:'Praxis Ost'}],{query:'Arzttermin'}),'Korrigiere meinen Arzttermin auf Praxis Nord').action,'clarify');
  const choice='Nr. 2 auf 17 Uhr ändern';
  const priorAssistant='1. Arzttermin\n2. Arzttermin';
  assert.equal(guard(edit('17:00'),choice,{priorAssistant}).position,2);
  assert.equal(guard(edit('17:00',{position:1}),choice,{priorAssistant}).action,'clarify');
  assert.equal(guard(edit('17:00'),'Nein, um 17 Uhr',{priorUser:'Morgen Arzttermin um 16 Uhr',priorAssistant:'Welcher Zeitpunkt ist richtig?'}).operation,'record_edit');
});

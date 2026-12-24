import test from 'node:test';
import assert from 'node:assert/strict';
import { guardAssistantResult, isReadOnlyQuestion, localContextRequest, localTaskOverview, localCaseOverview, needsAccountFacts } from '../src/assistant-context.js';
const now=new Date('2026-12-24T00:20:00Z'), day='2026-12-25';
const appointment=(fields={})=>({action:'appointment',fields:{title:'Besprechung',date:day,time:'16:00',endTime:'',location:'',...fields}});
const task=(fields={})=>({action:'task',fields:{title:'Rechnung bezahlen',date:day,time:'',kind:'Aufgabe',...fields}});
const check=(result,input,extra={})=>guardAssistantResult(result,{input,now,...extra});
const row=(id,fields,section='Kalender')=>({id,section,fields:{status:'Offen',...fields}});
test('questions cannot become writes, while explicit question-form requests and bare clear statements remain usable',()=>{
  assert.equal(isReadOnlyQuestion('Habe ich morgen um 16 Uhr eine Besprechung?'),true);
  assert.equal(check(appointment(),'Habe ich morgen um 16 Uhr eine Besprechung?').result.action,'clarify');
  assert.equal(check(task(),'Muss ich morgen noch die Rechnung bezahlen?').result.action,'clarify');
  assert.equal(check({action:'workspace',operation:'shopping_remove'},'Habe ich Milch schon gekauft?').result.action,'clarify');
  assert.equal(isReadOnlyQuestion('Kannst du mir morgen um 16 Uhr eine Besprechung eintragen?'),false);
  assert.equal(check(appointment(),'Kannst du mir morgen um 16 Uhr eine Besprechung eintragen?').result.action,'appointment');
  assert.equal(check(appointment(),'Morgen um 16 Uhr Besprechung').review,false);
  assert.equal(check(task(),'Aufgabe: Morgen Rechnung bezahlen').review,false);
  assert.equal(check(task(),'Bis Freitag Rechnung bezahlen').result.action,'task');
  assert.equal(isReadOnlyQuestion('Wiedervorlage: Morgen Rechnung prüfen'),false);
  assert.equal(isReadOnlyQuestion('Kannst du mir sagen, ob ich morgen einen Termin eintragen muss?'),true);
});
test('a contradicted model date and invented place become a corrected unsaved review, never a blind write',()=>{
  const result=check(appointment({date:'2027-01-13',location:'Erfundener Ort'}),'Trage die Besprechung am 12.01.2027 um 16 Uhr ein');
  assert.equal(result.result.fields.date,'2027-01-12');
  assert.equal(result.result.fields.location,'');
  assert.equal(result.review,true);
});
test('latest correction wins for an actual pending or genuine clarified draft; after a saved item no duplicate is created',()=>{
  const previous={title:'Besprechung',date:day,time:'16:00',location:'Testbüro'};
  const result=check(appointment(),'Nein, um 17 Uhr',{pendingDraft:previous,priorUser:'Morgen habe ich um 16 Uhr eine Besprechung im Testbüro'});
  assert.equal(result.result.fields.time,'17:00');assert.equal(result.result.fields.date,day);
  assert.equal(result.result.fields.location,'Testbüro');assert.equal(result.review,true);
  assert.equal(check(appointment(),'Nein, um 17 Uhr',{priorUser:'Morgen habe ich um 16 Uhr eine Besprechung',priorAssistant:'Gespeichert.'}).result.action,'clarify');
  const follow=check(appointment(),'Um 16 Uhr',{priorUser:'Morgen Besprechung',priorAssistant:'Wann beginnt der Termin?'});
  assert.equal(follow.result.fields.time,'16:00');assert.equal(follow.result.fields.date,day);
});
test('unsupported medical results, titles and case links do not enter a saved draft',()=>{
  const result=check(appointment({title:'Arzttermin',appointmentType:'medical',appointmentExpected:'Erfundener Laborbericht'}),'Morgen um 16 Uhr Arzttermin');
  assert.equal(result.result.fields.appointmentExpected,'');assert.equal(result.review,true);
  const bad=check({...appointment({title:'Erfundener Zahnarzt'}),caseQuery:'Fremdes Dossier'},'Morgen um 16 Uhr Besprechung');
  assert.equal(bad.review,true);assert.equal(bad.result.caseQuery,'');
});
test('ungrounded day and clock require information / preview; no invented date when user gave only time',()=>{
  assert.equal(check(appointment(),'Besprechung um 16 Uhr').result.action,'clarify');
  assert.equal(check(appointment(),'Morgen Besprechung').result.action,'clarify');
  assert.equal(check(appointment(),'Morgen um halb neun Besprechung').review,true);
  assert.equal(check(appointment(),'Verschiebe die Besprechung morgen auf 17 Uhr').result.action,'clarify');
});
test('common local agenda, task and decision queries resolve Swiss dates without model calls',()=>{
  assert.deepEqual(localContextRequest('Was steht morgen an?',now),{kind:'agenda',day});
  assert.deepEqual(localContextRequest('Wann arbeite ich morgen?',now),{kind:'agenda',day});
  assert.deepEqual(localContextRequest('Habe ich morgen einen Arzttermin?',now),{kind:'agenda',day});
  assert.deepEqual(localContextRequest('Was muss ich morgen erledigen?',now),{kind:'tasks',day,explicitDate:true});
  assert.deepEqual(localContextRequest('Welche Entscheidungen sind offen?',now),{kind:'decisions'});
  assert.deepEqual(localContextRequest('Wie steht es um Dossier Ausbildung?',now),{kind:'case',query:'Ausbildung'});
  assert.deepEqual(localContextRequest('Zeig mir den Tag noch einmal.',now,day),{kind:'agenda',day});
  assert.equal(localContextRequest('Kannst du morgen um 16 Uhr einen Termin eintragen?',now),null);
  assert.equal(localContextRequest('Wie kann ich einen Termin eintragen?',now),null);
  assert.equal(localContextRequest('Was musste ich bei meinem letzten Arzttermin mitbringen?',now),null);
  assert.equal(needsAccountFacts('Was musste ich bei meinem letzten Arzttermin mitbringen?'),true);
});
test('task and dossier context show only actual local active linked data, separating dated and undated responsibilities',()=>{
  const dossier=row('c',{title:'Ausbildung'},'Fälle');
  const rows=[dossier,row('a',{title:'Verpasste Frist',kind:'Frist',date:'2026-12-23',caseIds:['c']}),
    row('b',{title:'Heute klären',kind:'Aufgabe',date:day,caseIds:['c']}),
    row('u',{title:'Ohne Datum',kind:'Aufgabe',date:'',caseIds:['c']}),
    row('done',{title:'Erledigt',kind:'Aufgabe',date:day,status:'Erledigt',caseIds:['c']}),
    row('next',{title:'Standortgespräch',kind:'Termin',date:'2026-12-28',time:'13:00',caseIds:['c']}),
    row('doc',{title:'Unterlage',caseIds:['c']},'Beweismittel'),
    row('other',{title:'Anderer Fall',kind:'Aufgabe',date:day,caseIds:['else']})];
  const tasks=localTaskOverview(rows,day,true);
  assert.equal(tasks.overdue.length,1);assert.equal(tasks.due.length,2);assert.equal(tasks.withoutDate.length,1);
  assert.match(tasks.text,/Verpasste Frist/);assert.doesNotMatch(tasks.text,/Erledigt/);
  const context=localCaseOverview(rows,dossier,day);
  assert.match(context,/Verpasste Frist/);assert.match(context,/Standortgespräch/);assert.match(context,/Verknüpfte Dokumente: 1/);
  assert.doesNotMatch(context,/Anderer Fall/);
});


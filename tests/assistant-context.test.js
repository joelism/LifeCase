import test from 'node:test';
import assert from 'node:assert/strict';
import { calendarEntries as calendarEntriesForSynthetic } from '../src/model.js';
import { guardAssistantResult, isReadOnlyQuestion, localContextRequest, localTaskOverview, localCaseOverview, localAgendaSelection, localPreparationCandidates, needsAccountFacts } from '../src/assistant-context.js';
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
  assert.deepEqual(localContextRequest('Wann arbeite ich morgen?',now),{kind:'agenda',day,mode:'work'});
  assert.deepEqual(localContextRequest('Habe ich morgen einen Arzttermin?',now),{kind:'agenda',day,care:'medical'});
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



test('indirect and dictated information requests, uncertainties and model misclassification never save',()=>{
  const generic=appointment();
  const inputs=[
    'Kannst du bitte kontrollieren, ob ich morgen um 16 Uhr eine Besprechung eintragen muss?',
    'Kannst du sehen, ob ich morgen um 16 Uhr eine Besprechung eintragen muss?',
    'Kannst du mir helfen herauszufinden, ob ich morgen um 16 Uhr eine Besprechung eintragen muss?',
    'Ich möchte wissen, ob ich morgen um 16 Uhr eine Besprechung eintragen muss.',
    'Sag mir, ob ich morgen um 16 Uhr eine Besprechung eintragen muss',
    'Schreib mir, ob ich morgen um 16 Uhr eine Besprechung habe',
    'Ich habe vielleicht morgen um 16 Uhr eine Besprechung',
    'Ich bin nicht sicher, ob morgen um 16 Uhr Besprechung ist'
  ];
  for(const input of inputs){
    assert.equal(isReadOnlyQuestion(input),true,input);
    assert.equal(check(generic,input).result.action,'clarify',input);
    assert.equal(check({action:'workspace',operation:'shopping_check'},input).result.action,'clarify',input);
  }
  assert.equal(check(generic,'Trage vielleicht morgen um 16 Uhr eine Besprechung ein').result.action,'clarify');
  assert.equal(check(generic,'Kannst du morgen um 16 Uhr eine Besprechung eintragen?').result.action,'appointment');
  assert.equal(check(generic,'Morgen um 16 Uhr Besprechung').review,false);
});

test('common read-only preparation, decision, dossier and exact time questions have local scope',()=>{
  assert.deepEqual(localContextRequest('Gibt es etwas, das ich noch entscheiden muss?',now),{kind:'decisions'});
  assert.deepEqual(localContextRequest('Gibt es offene Aufgaben für Dossier Ausbildung?',now),{kind:'case',query:'Ausbildung'});
  const prepare=localContextRequest('Was muss ich für das Gespräch vorbereiten?',now);
  assert.equal(prepare.kind,'prepare');
  assert.equal(localContextRequest('Was muss ich für Dossier Ausbildung vorbereiten?',now).caseQuery,'Ausbildung');
  assert.deepEqual(localContextRequest('Was steht heute noch an?',now),{kind:'agenda',day:'2026-12-24',mode:'remaining'});
  assert.deepEqual(localContextRequest('Wann ist mein nächster Termin?',now),{kind:'agenda',day:'2026-12-24',mode:'next'});
  assert.deepEqual(localContextRequest('Habe ich am Donnerstag um 16 Uhr einen Arzttermin?',new Date('2026-12-24T17:00Z')),
    {kind:'agenda',day:'2026-12-24',mode:'at',time:'16:00',medical:true});
  assert.deepEqual(localContextRequest('Und am Freitag?',now,day),{kind:'agenda',day});
  assert.deepEqual(localContextRequest('Wie sieht mein Tag morgen aus?',now),{kind:'agenda',day});
});

test('remaining today, work and exact-time/next checks use recorded times, not imagined durations',()=>{
  const date='2026-12-24', ref=new Date('2026-12-24T11:30:00Z'); // 12:30 Zurich
  const agenda=calendarEntriesForSynthetic([
    row('past',{title:'Vorbei',kind:'Termin',date,time:'08:00',endTime:'09:00'}),
    row('point',{title:'Ohne Endzeit vorbei',kind:'Termin',date,time:'09:30'}),
    row('active',{title:'Noch laufend',kind:'Termin',date,time:'12:00',endTime:'12:45'}),
    row('untimed',{title:'Uhrzeit offen',kind:'Termin',date}),
    row('work',{title:'Schicht',kind:'Schicht',date,time:'13:00',endTime:'17:00'}),
    row('doctor',{title:'Arzttermin',kind:'Termin',date,time:'16:00',endTime:'16:30'}),
    row('task',{title:'Noch offen',kind:'Aufgabe',date,time:'08:00'}),
    row('cancelled',{title:'Abgesagt',kind:'Termin',date,time:'15:00',status:'Abgesagt'}),
    row('next-day',{title:'Später',kind:'Termin',date:day,time:'15:00'})
  ]);
  const selection=mode=>localAgendaSelection(agenda,{day:date,mode,time:'16:00',medical:true},ref);
  assert.deepEqual(selection('work').entries.map(x=>x.row.id),['work']);
  const remaining=selection('remaining').entries.map(x=>x.row.id);
  assert.ok(['active','untimed','doctor','task','work'].every(id=>remaining.includes(id)));
  assert.ok(['past','point','cancelled'].every(id=>!remaining.includes(id)));
  assert.deepEqual(selection('at').entries.map(x=>x.row.id),['doctor']);
  assert.deepEqual(selection('next').entries.map(x=>x.row.id),['doctor']);
  assert.equal(selection('next').untimed,1);
  const later=localAgendaSelection(agenda,{day:date,mode:'next'},new Date('2026-12-24T18:00Z'));
  assert.deepEqual(later.entries.map(x=>x.row.id),['next-day']);
  assert.equal(later.through,'2027-01-23');
});

test('preparation candidates stay in the selected dossier, never save and distinguish linked from unrelated documents',()=>{
  const ref=new Date('2026-12-24T11:30Z');
  const dossier=row('case',{title:'Ausbildung'},'Fälle');
  const other=row('other',{title:'Gesundheit'},'Fälle');
  const source=row('s',{title:'Standortgespräch',kind:'Termin',date:day,time:'16:00',caseIds:['case']});
  const another=row('a',{title:'Arztbesuch',kind:'Termin',date:day,time:'17:00',caseIds:['other']});
  const doc=row('d',{title:'Unterlagen',caseIds:['case']},'Beweismittel');
  const unrelated=row('x',{title:'Fremde Unterlage',caseIds:['other']},'Beweismittel');
  const undated={...row('u',{title:'Offene Aufgabe',kind:'Aufgabe',date:'',caseIds:['case']}),created_at:'2026-12-21T12:00Z'};
  const rows=[dossier,other,source,another,doc,unrelated,undated];
  const request=localContextRequest('Was muss ich für Dossier Ausbildung vorbereiten?',ref);
  const candidates=localPreparationCandidates(rows,request,ref,dossier);
  assert.deepEqual(candidates.map(item=>item.row.id),['s']);
  assert.deepEqual(candidates[0].documents.map(item=>item.id),['d']);
  assert.match(localCaseOverview(rows,dossier,day),/Offene Aufgabe · Ohne Datum/);
  assert.doesNotMatch(localCaseOverview(rows,dossier,day),/21.12.2026/);
  const named=localPreparationCandidates(rows,localContextRequest('Was muss ich für das Standortgespräch vorbereiten?',ref),ref);
  assert.deepEqual(named.map(item=>item.row.id),['s']);
});

test('factual dossier document questions use evidence instead of a generic overview or malformed case title',()=>{
  for(const q of ['Was muss ich im Dossier Ausbildung einreichen?','Welche Unterlagen fehlen mir noch im Dossier Ausbildung?','Was steht im Dossier Ausbildung in der Vereinbarung?','Was wurde im Dossier Ausbildung besprochen?']){
    assert.deepEqual(localContextRequest(q,now),{kind:'case_document',query:'Ausbildung',question:q});
  }
  assert.equal(localContextRequest('Welche Aufgaben sind im Dossier Ausbildung noch offen?',now).kind,'case');
});

test('external preparation offers current source occurrence only; never guesses a case by event title',()=>{
  const dossier=row('case',{title:'Ausbildung'},'Fälle');
  const linked=row('prep',{title:'Vorbereitung',caseIds:['case'],subjectKey:'external|microsoft|external-linked|2026-12-25'},'Vorbereitung');
  const doc=row('doc',{title:'Dokument',caseIds:['case']},'Beweismittel');
  const event={provider:'microsoft',id:'external',title:'Outlook Gespräch',date:day,originalDate:day,time:'16:00',originalTime:'16:00',endTime:'16:30',endDate:day,busy:true};
  const same={...event,id:'external-linked',title:'Dossier Ausbildung Gespräch'};
  const entries=[event,same,{...same,date:'2026-12-26',time:''},{...event,id:'free',busy:false},{...event,id:'pause',lifeCasePause:true}];
  const all=localPreparationCandidates([dossier,linked,doc],{text:'Vorbereiten'},now,null,entries);
  assert.deepEqual(all.map(x=>x.external.id),['external','external-linked']);
  assert.deepEqual(all[0].documents,[]);
  const scoped=localPreparationCandidates([dossier,linked,doc],{text:'Vorbereiten'},now,dossier,entries);
  assert.deepEqual(scoped.map(x=>x.external.id),['external-linked']);
  assert.deepEqual(scoped[0].documents,[doc]);
});

test('decision inbox questions use the visible pending suggestions, including a typo and follow-up count, not today or model intent',()=>{
  const ctx={view:'Entscheidungen'};
  for(const q of ['welche termine hast du orfen?', 'Welche Termine sind noch offen?', 'Welche Termine?', 'Wie viele Terminvorschläge habe ich?', 'Zeig mir die offenen Termine']) {
    assert.deepEqual(localContextRequest(q,now,'',ctx),{kind:'decision_appointments'},q);
  }
  assert.deepEqual(localContextRequest('es steht 6',now,'',ctx),{kind:'decision_appointments',reportedCount:6});
  assert.deepEqual(localContextRequest('da stehen sechs',now,'',{view:'Übersicht',previous:'decision_appointments'}),{kind:'decision_appointments',reportedCount:6});
  assert.deepEqual(localContextRequest('es steht 0',now,'',ctx),{kind:'decision_appointments',reportedCount:0});
  assert.equal(localContextRequest('es steht 6 Uhr',now,'',ctx),null);
  assert.equal(localContextRequest('es steht 6',now,'',{view:'Übersicht'}),null);
  assert.deepEqual(localContextRequest('Welche Termine habe ich morgen?',now,'',ctx),{kind:'agenda',day});
  assert.deepEqual(localContextRequest('Wann ist mein nächster Termin?',now,'',ctx),{kind:'agenda',day:'2026-12-24',mode:'next'});
  assert.equal(localContextRequest('Verschiebe meinen Termin auf 6 Uhr',now,'',ctx),null);
  assert.equal(localContextRequest('Welche Entscheidungen sind offen?',now,'',ctx).kind,'decisions');
});

test('real calendar questions for Swiss weeks, care specialties and overlaps stay scoped and read-only',()=>{
  const ref=new Date('2026-12-31T23:30Z'); // Friday Jan 1 in Zurich
  const next={day:'2027-01-04',through:'2027-01-10'};
  assert.deepEqual(localContextRequest('Welche Termine habe ich nächste Woche?',ref),{kind:'agenda',...next});
  assert.deepEqual(localContextRequest('Wann arbeite ich nächste Woche?',ref),{kind:'agenda',...next,mode:'work'});
  assert.deepEqual(localContextRequest('Welche Aufgaben habe ich diese Woche?',ref),{kind:'tasks',day:'2026-12-28',through:'2027-01-03',explicitDate:true});
  assert.deepEqual(localContextRequest('Welche Termine überschneiden sich nächste Woche?',ref),{kind:'decisions',...next});
  assert.deepEqual(localContextRequest('Welche Termine überschneiden sich morgen?',ref),{kind:'decisions',day:'2027-01-02',through:'2027-01-02'});
  assert.equal(localContextRequest('Welche Termine habe ich diese oder nächste Woche?',ref)?.kind,'clarify');
  assert.equal(localContextRequest('Welche Termine habe ich diese Woche oder nächste Woche?',ref)?.kind,'clarify');
  assert.equal(localContextRequest('Trage für nächste Woche einen Arzttermin ein',ref),null);
  assert.deepEqual(localContextRequest('Wann ist mein nächster Arzttermin?',ref),{kind:'agenda',day:'2027-01-01',mode:'next',care:'medical'});
  assert.deepEqual(localContextRequest('Wann ist mein nächster Zahnarzttermin?',ref),{kind:'agenda',day:'2027-01-01',mode:'next',care:'dental'});
});
test('next care appointment returns only matching care and week range excludes dates outside it',()=>{
  const ref=new Date('2026-12-31T23:30Z'), from='2027-01-04',through='2027-01-10';
  const rows=[
    row('before',{title:'Projekttermin',kind:'Termin',date:'2027-01-02',time:'09:00'}),
    row('general',{title:'Standortgespräch',kind:'Termin',date:from,time:'08:00'}),
    row('doctor',{title:'Arzttermin',kind:'Termin',date:from,time:'10:00'}),
    row('shift',{title:'Filiale',kind:'Schicht',date:'2027-01-05',time:'08:00',endTime:'17:00'}),
    row('dentist',{title:'Zahnarzttermin',kind:'Termin',date:'2027-01-06',time:'10:00'}),
    row('due',{title:'Abgabe',kind:'Frist',date:through}),
    row('after',{title:'Später',kind:'Termin',date:'2027-01-11',time:'10:00'}),
    row('cancel',{title:'Arzttermin abgesagt',kind:'Termin',date:'2027-01-02',time:'11:00',status:'Abgesagt'})
  ];
  const agenda=calendarEntriesForSynthetic(rows);
  const ask=q=>localAgendaSelection(agenda,localContextRequest(q,ref),ref).entries.map(item=>item.row.id);
  assert.deepEqual(ask('Wann ist mein nächster Arzttermin?'),['doctor']);
  assert.deepEqual(ask('Wann ist mein nächster Zahnarzttermin?'),['dentist']);
  assert.deepEqual(ask('Welche Arzttermine habe ich nächste Woche?'),['doctor','dentist']);
  assert.deepEqual(ask('Wann arbeite ich nächste Woche?'),['shift']);
  assert.deepEqual(ask('Was steht nächste Woche an?'),['general','doctor','shift','dentist','due']);
  assert.deepEqual(localTaskOverview(rows,from,true,through).due.map(item=>item.row.id),['due']);
});

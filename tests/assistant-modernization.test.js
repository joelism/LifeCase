import {test} from 'node:test';
import assert from 'node:assert/strict';
import {askAssistant, AssistantFailure} from '../supabase/functions/lifecase-connect/assistant.js';
const now=new Date('2026-12-23T23:15:00Z');
const completed=payload=>Response.json({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:JSON.stringify(payload)}]}]});
const command=(operation,fields={})=>({operation,section:'',query:'',position:0,provider:'',pairs:[],from:'',through:'',...fields});
const intent=(action,fields={})=>({action,reply:'',title:'',date:'',time:'',endTime:'',endDate:'',location:'',caseQuery:'',sourceQuote:'',appointmentType:'',appointmentProvider:'',appointmentGoal:'',appointmentExpected:'',knowledge:'',taskKind:'',duration:0,...fields});
const item=(key,value='')=>({key,value});
const user=content=>({role:'user',content});
const app=async(messages,payload,assertBody=()=>{})=>askAssistant({apiKey:'synthetic-key',values:{intentVersion:3,messages},now,transport:async(url,options)=>{
 const body=JSON.parse(options.body);assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(body.model,'gpt-6.1-terra');assert.equal(body.reasoning.effort,'low');assert.equal(body.store,false);assert.equal(body.max_output_tokens,2200);assert.equal(body.text.format.strict,true);assert.equal(options.redirect,'manual');assert.ok(options.signal);assert.match(body.instructions,/2026-12-24/);assertBody(body);return completed({command:payload});
}});
test('Swiss midnight and free wake time; bad relative dates cannot become persisted plans',async()=>{
 const text='Hab morgen frei, kann ausschlafen';
 const proposal=intent('sleep',{date:'2026-12-25',sourceQuote:text});
 assert.deepEqual(await app([user(text)],proposal),{action:'sleep',date:'2026-12-25',time:''});
 assert.equal((await app([user(text)],{...proposal,date:'2026-12-24'})).action,'clarify');
 assert.equal((await app([user(text)],{...proposal,time:'07:00'})).action,'clarify');
});
test('plain work shift remains a separate reviewed calendar record, not a meeting',async()=>{
 const request='Morgen arbeite ich von 10:30 bis 17:00';
 const shift=command('record_create',{section:'Kalender',pairs:[item('kind','Schicht'),item('title','Arbeit'),item('date','2026-12-25'),item('time','10:30'),item('endTime','17:00')]});
 assert.equal((await app([user(request)],shift,b=>assert.match(b.instructions,/kind=Schicht/))).action,'workspace');
 assert.equal((await app([user(request)],{...shift,pairs:shift.pairs.filter(p=>p.key!=='endTime')})).action,'clarify');
 assert.equal((await app([user(request)],{...shift,pairs:shift.pairs.map(p=>p.key==='time'?item('time','18:00'):p)})).action,'clarify');
 assert.equal((await app([user(request)],intent('appointment',{date:'2026-12-25',time:'10:30',title:'Arbeit'}))).action,'clarify');
});
test('meeting time correction remains grounded; a new appointment cannot invent a time',async()=>{
 const request='Morgen Termin beim Zahnarzt um 15:15 Uhr';
 const p=intent('appointment',{title:'Zahnarzt',date:'2026-12-25',time:'15:15',appointmentType:'medical'});
 assert.equal((await app([user(request)],p)).fields.time,'15:15');
 assert.equal((await app([user(request)],{...p,time:'18:00'})).action,'clarify');
 const change=command('record_edit',{section:'Kalender',query:'Zahnarzt',pairs:[item('time','14:30')]});
 assert.equal((await app([user(request),{role:'assistant',content:'Welcher Zeitpunkt?'},user('Nein, um 14:30')],change)).operation,'record_edit');
});
test('shopping follow-up cannot mark extra articles bought',async()=>{
 const history=[user('Wir brauchen Milch und Brot'),{role:'assistant',content:'Auf deiner Liste.'},user('Das Brot habe ich gekauft')];
 const p=command('shopping_check',{pairs:[item('Brot')]});
 assert.deepEqual((await app(history,p)).pairs,[item('Brot')]);
 assert.equal((await app(history,{...p,pairs:[item('Brot'),item('Milch')]})).action,'clarify');
});
test('email planning preserves selected source and validates explicit correction, clears invented times',async()=>{
 const base={title:'Besprechung',kind:'Termin',date:'2026-12-28',time:'13:00',endDate:'',endTime:'15:00',location:'Aarau',notes:''};
 const reading=async(request,source,payload)=>askAssistant({apiKey:'synthetic-key',values:{reading:{mode:'plan',request,source}},now,
  transport:async(_url,opts)=>{const b=JSON.parse(opts.body);assert.equal(b.model,'gpt-6.1-terra');assert.equal(b.reasoning.effort,'low');assert.equal(b.max_output_tokens,1000);assert.match(b.instructions,/Empfangszeit/);return completed(payload)}});
 const source='Einladung: Besprechung am 28.12.2026 um 13:00 Uhr in Aarau.';
 const edited=await reading('Nein, um 14:30',source,base);
 assert.equal(edited.fields.time,'14:30');assert.equal(edited.fields.date,'2026-12-28');assert.equal(edited.fields.endTime,'');
 const unknown=await reading('Termin übernehmen','Empfangen am (kein Termindatum): 28. Dezember 2026\nEinladung ohne Uhrzeit oder konkrete Angaben',base);assert.equal(unknown.fields.time,'');assert.equal(unknown.fields.date,'');
 const selected=command('mail_plan',{query:'',position:0});
 assert.equal((await app([user('Übernimm die E-Mail in meinen Kalender'),{role:'assistant',content:'Mail ausgewählt'},user('Nein, um 14:30')],selected,b=>assert.match(b.instructions,/dieselbe Ausgangsmail/))).operation,'mail_plan');
});
test('response truncation, throttling and malformed output fail closed; one call only',async()=>{
 for(const response of [Response.json({status:'incomplete',output:[]}),Response.json({status:'completed',output:[]}),Response.json({error:{message:'limit'}},{status:429})]){
  let calls=0;await assert.rejects(askAssistant({apiKey:'fake',values:{messages:[user('Test')]},now,transport:async()=>{calls++;return response}}),AssistantFailure);assert.equal(calls,1);
 }
});

test('read-only personal questions cannot turn into calendar, task or external draft proposals',async()=>{
 const event=intent('appointment',{title:'Besprechung',date:'2026-12-25',time:'16:00'});
 const task=intent('task',{title:'Rechnung bezahlen',date:'2026-12-25',taskKind:'Aufgabe'});
 for(const [question,payload] of [
   ['Habe ich morgen um 16 Uhr eine Besprechung?',event],
   ['Muss ich morgen noch die Rechnung bezahlen?',task],
   ['Habe ich morgen um 16 Uhr eine Besprechung',command('record_create',{section:'Kalender',pairs:[item('date','2026-12-25'),item('time','16:00'),item('title','Besprechung')]})],
   ['Ist der Termin noch eingetragen?',command('record_archive',{section:'Kalender',query:'Besprechung'})],
   ['Kannst du mir sagen, ob ich die Mail beantworten muss?',command('mail_draft',{pairs:[item('body','Nicht angefordert')]})],
 ]) assert.equal((await app([user(question)],payload)).action,'clarify',question);
 const valid=await app([user('Habe ich morgen um 16 Uhr eine Besprechung?')],intent('agenda',{date:'2026-12-25'}));
 assert.equal(valid.action,'agenda');
});
test('explicit date mismatch rejects, valid explicit question-command and declarative appointment work',async()=>{
 const p=intent('appointment',{title:'Besprechung',date:'2027-01-12',time:'16:00',location:'Erfundener Ort'});
 const request='Trage die Besprechung am 12.01.2027 um 16 Uhr ein';
 assert.equal((await app([user(request)],{...p,date:'2027-01-13'})).action,'clarify');
 const valid=await app([user(request)],p);assert.equal(valid.action,'appointment');assert.equal(valid.fields.date,'2027-01-12');assert.equal(valid.fields.location,'');
 const questionCommand=await app([user('Kannst du die Besprechung am 12.01.2027 um 16 Uhr in Aarau eintragen?')],{...p,location:'Aarau'});
 assert.equal(questionCommand.action,'appointment');assert.equal(questionCommand.fields.location,'Aarau');
 const plain=await app([user('Morgen 16 Uhr Arzttermin')],intent('appointment',{title:'Arzttermin',date:'2026-12-25',time:'16:00',appointmentType:'medical'}));assert.equal(plain.action,'appointment');assert.equal(plain.fields.appointmentType,'medical');
 const undated=await app([user('Notiere die Aufgabe Rechnung bezahlen')],intent('task',{title:'Rechnung bezahlen',taskKind:'Aufgabe'}));assert.equal(undated.action,'task');assert.equal(undated.fields.date,'');
 assert.equal((await app([user('Notiere die Aufgabe Rechnung bezahlen')],intent('task',{title:'Rechnung bezahlen',taskKind:'Aufgabe',date:'2026-12-29'}))).action,'clarify');
});
test('latest correction overrides stale model date/time only in genuine clarification context',async()=>{
 const p=intent('appointment',{title:'Besprechung',date:'2026-12-25',time:'16:00',endTime:'16:30'});
 const previous=user('Morgen habe ich um 16 Uhr eine Besprechung');const reply={role:'assistant',content:'Welcher Zeitpunkt ist richtig?'};
 const changed=await app([previous,reply,user('Nein, um 17 Uhr')],p);assert.equal(changed.action,'appointment');assert.equal(changed.fields.time,'17:00');assert.equal(changed.fields.endTime,'');
 const changedDate=await app([previous,{role:'assistant',content:'Welches Datum ist richtig?'},user('Nein, am 12.01.2027')],{...p,endTime:''});
 assert.equal(changedDate.action,'appointment');assert.equal(changedDate.fields.date,'2027-01-12');assert.equal(changedDate.fields.time,'16:00');
 assert.equal((await app([user('Nein, um 17 Uhr')],p)).action,'clarify');
 assert.equal((await app([user('Habe ich morgen um 16 Uhr einen Termin?'),reply,user('Nein, um 17 Uhr')],p)).action,'clarify');
 assert.equal((await app([previous,reply,user('Nein, morgen oder übermorgen')],p)).action,'clarify');
 const update=command('record_edit',{section:'Kalender',query:'Besprechung',pairs:[item('time','16:00'),item('endTime','16:30'),item('location','Erfundener Ort')]});
 const next=await app([previous,reply,user('Nein, um 17 Uhr')],update);assert.equal(next.operation,'record_edit');assert.deepEqual(next.pairs,[item('time','17:00')]);
});
test('medical details and dossier links cannot come from unsupported model fields',async()=>{
 const p=intent('appointment',{title:'Arzttermin',date:'2026-12-25',time:'16:00',appointmentType:'medical',appointmentProvider:'Erfundene Praxis',appointmentGoal:'Erfundene Diagnose',appointmentExpected:'Erfundener Laborbericht',location:'Erfundener Ort',caseQuery:'Erfundenes Dossier'});
 const result=await app([user('Morgen Arzttermin um 16 Uhr')],p);assert.equal(result.action,'appointment');assert.equal(result.fields.appointmentProvider,'');assert.equal(result.fields.appointmentGoal,'');assert.equal(result.fields.appointmentExpected,'');assert.equal(result.fields.location,'');assert.equal(result.caseQuery,undefined);
 const grounded=await app([user('Morgen Arzttermin um 16 Uhr in Aarau. Ich brauche ein Arztzeugnis.')],{...p,location:'Aarau',appointmentExpected:'Arztzeugnis'});
 assert.equal(grounded.fields.location,'Aarau');assert.equal(grounded.fields.appointmentExpected,'Arztzeugnis');
});
test('indirect information requests or uncertainty never become reviewed mutations',async()=>{
 const e=intent('appointment',{title:'Besprechung',date:'2026-12-25',time:'16:00'});
 const c=command('record_create',{section:'Kalender',pairs:[item('date','2026-12-25'),item('time','16:00'),item('title','Besprechung')]});
 const questions=[
  'Kannst du bitte kontrollieren, ob ich morgen um 16 Uhr eine Besprechung eintragen muss?',
  'Kannst du sehen, ob ich morgen um 16 Uhr eine Besprechung eintragen muss?',
  'Kannst du mir helfen herauszufinden, ob ich morgen um 16 Uhr eine Besprechung eintragen muss?',
  'Ich möchte wissen, ob ich morgen um 16 Uhr eine Besprechung eintragen muss.',
  'Sag mir, ob ich morgen um 16 Uhr eine Besprechung eintragen muss.',
  'Schreib mir, ob ich morgen um 16 Uhr eine Besprechung habe.',
  'Ich habe vielleicht morgen um 16 Uhr eine Besprechung',
  'Ich bin nicht sicher, ob morgen um 16 Uhr eine Besprechung ist',
 ];
 for(const q of questions) for(const result of [e,c]) assert.equal((await app([user(q)],result)).action,'clarify',q);
 for(const q of ['Kannst du morgen um 16 Uhr eine Besprechung eintragen?','Morgen 16 Uhr Besprechung','Ich habe morgen um 16 Uhr eine Besprechung']) assert.equal((await app([user(q)],e)).action,'appointment',q);
 const answer=await app([user(questions[0])],intent('answer',{reply:'Bitte prüfe deinen Kalender.'}));assert.equal(answer.action,'answer');
});

test('polite edits, completion and append requests cannot create a new record or overwrite case notes',async()=>{
 const create=command('record_create',{section:'Kalender',pairs:[item('title','Termin'),item('date','2026-12-24'),item('time','17:00')]});
 const request='Kannst du meinen Termin am Donnerstag auf 17 Uhr verschieben?';
 assert.equal((await app([user(request)],create)).action,'clarify');
 assert.equal((await app([user(request)],intent('appointment',{title:'Termin',date:'2026-12-24',time:'17:00'}))).action,'clarify');
 assert.equal((await app([user('Rechnung habe ich bezahlt')],command('record_create',{section:'Kalender',pairs:[item('title','Rechnung'),item('kind','Aufgabe')]}))).action,'clarify');
 const append='Ergänze im Dossier Arbeit die Notiz: Rückmeldung erhalten.';
 assert.equal((await app([user(append)],command('record_edit',{section:'Fälle',query:'Arbeit',pairs:[item('notes','Rückmeldung erhalten.')]}))).action,'clarify');
 assert.equal((await app([user(append)],command('record_create',{section:'Fälle',pairs:[item('title','Arbeit'),item('notes','Rückmeldung erhalten.')]}))).action,'clarify');
 const fresh=command('record_create',{section:'Kalender',pairs:[item('title','Besprechung'),item('date','2026-12-25'),item('time','16:00')]});
 assert.equal((await app([user('Kannst du morgen um 16 Uhr eine Besprechung eintragen?')],fresh)).operation,'record_create');
 const plannedTask=command('record_create',{section:'Kalender',pairs:[item('title','Zahnarzttermin verschieben'),item('kind','Aufgabe')]});
 assert.equal((await app([user('Notiere die Aufgabe Zahnarzttermin verschieben')],plannedTask)).operation,'record_create');
 assert.equal((await app([user('Notiere die Aufgabe Zahnarzttermin verschieben')],intent('task',{title:'Zahnarzttermin verschieben',taskKind:'Aufgabe'}))).action,'task');
 const complete=command('record_edit',{section:'Kalender',query:'Rechnung',pairs:[item('status','Erledigt')]});
 assert.equal((await app([user('Rechnung habe ich bezahlt')],complete)).operation,'record_edit');
 assert.equal((await app([user('Rechnung habe ich bezahlt')],command('record_archive',{section:'Kalender',query:'Rechnung'}))).action,'clarify');
 assert.equal((await app([user('Archiviere den erledigten Eintrag Rechnung')],command('record_archive',{section:'Kalender',query:'Rechnung'}))).operation,'record_archive');
});
test('time edit chooses explicit target, not old time; arbitrary model ordinal is rejected',async()=>{
 const move='Kannst du meinen Termin von 16 Uhr auf 17 Uhr verschieben?';
 const wrong=command('record_edit',{section:'Kalender',query:'Termin',pairs:[item('time','16:00'),item('endTime','17:00')]});
 assert.equal((await app([user(move)],{...wrong,position:2})).action,'clarify');
 const edit=await app([user(move)],wrong);assert.equal(edit.operation,'record_edit');assert.deepEqual(edit.pairs,[item('time','17:00')]);
 const repeated=await app([user(move)],{...wrong,pairs:[item('time','16:00'),item('time','17:00')]});assert.deepEqual(repeated.pairs,[item('time','17:00')]);
 const chosen=await app([user('Verschiebe den zweiten Termin von 16 Uhr auf 17 Uhr')],{...wrong,position:2});assert.equal(chosen.operation,'record_edit');assert.equal(chosen.position,2);assert.deepEqual(chosen.pairs,[item('time','17:00')]);
 assert.equal((await app([user('Verschiebe Termin Nummer 3 von 16 Uhr auf 17 Uhr')],{...wrong,position:2})).action,'clarify');
 assert.equal((await app([user('Verschiebe den Termin auf 16 Uhr oder auf 17 Uhr')],wrong)).action,'clarify');
 const dateOnly=await app([user('Verschiebe den Termin auf 10.01.2027')],command('record_edit',{section:'Kalender',query:'Termin',pairs:[item('date','2027-01-10')]}));assert.deepEqual(dateOnly.pairs,[item('date','2027-01-10')]);
 const direct=command('record_edit',{section:'Kalender',query:'Zahnarzt',pairs:[item('time','17:30')]});
 assert.equal((await app([user('Verschiebe meinen Zahnarzttermin auf 17:30 Uhr')],direct)).pairs[0].value,'17:30');
});
test('shopping action and named items must be grounded, no invented quantities or unrelated completion',async()=>{
 const bought=command('shopping_check',{pairs:[item('Rechnung')]});
 assert.equal((await app([user('Rechnung habe ich bezahlt')],bought)).action,'clarify');
 assert.equal((await app([user('Rechnung habe ich abgehakt')],bought)).action,'clarify');
 assert.equal((await app([user('Ich bin besorgt wegen Arzt')],command('shopping_check',{pairs:[item('Arzt')]}))).action,'clarify');
 assert.equal((await app([user('Milch habe ich nicht gekauft')],command('shopping_check',{pairs:[item('Milch')]}))).action,'clarify');
 assert.equal((await app([user('Milch habe ich nicht gekauft')],command('shopping_uncheck',{pairs:[item('Milch')]}))).operation,'shopping_uncheck');
 const items=command('shopping_add',{pairs:[item('Milch','2 Liter'),item('Brot')]});
 const added=await app([user('Setze 2 Liter Milch und Brot auf die Einkaufsliste')],items);assert.equal(added.operation,'shopping_add');assert.deepEqual(added.pairs,items.pairs);
 const stripped=await app([user('Setze Milch und Brot auf die Einkaufsliste')],items);assert.deepEqual(stripped.pairs,[item('Milch'),item('Brot')]);
 assert.equal((await app([user('Wir brauchen Milch')],items)).action,'clarify');
 assert.equal((await app([user('Ich brauche einen Arzt')],command('shopping_add',{pairs:[item('Arzt')]}))).action,'clarify');
 assert.equal((await app([user('Streiche Milch von der Einkaufsliste')],command('shopping_remove',{pairs:[item('Milch')]}))).operation,'shopping_remove');
 assert.equal((await app([user('Erstelle eine neue Einkaufsliste Wochenende')],command('shopping_create',{query:'Wochenende'}))).operation,'shopping_create');
 const clarification=[user('Füge Artikel zur Einkaufsliste hinzu'),{role:'assistant',content:'Welche Artikel kommen auf die Einkaufsliste?'},user('Brot')];
 assert.equal((await app(clarification,command('shopping_add',{pairs:[item('Brot')]}))).operation,'shopping_add');
 assert.equal((await app(clarification,command('shopping_add',{pairs:[item('Milch')]}))).action,'clarify');
});

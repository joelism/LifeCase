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

import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectMailActions,recordMailActions} from '../supabase/functions/lifecase-connect/mail-action-intake.js';

const mail={sender:'Büro <office@example.invalid>',subject:'Unterlagen',date:'2026-12-24T02:00:00Z'};
const cases=[
 ['Bitte reichen Sie das Formular spätestens am 10.01.2027 ein.',true],
 ['Bitte antworten Sie bis 12.01.2027.',true],
 ['Bitte senden Sie die Unterlagen bis 15. Januar 2027.',true],
 ['Bitte antworte bis 2027-01-12.',true],
 ['Bitte reiche das Dokument bis 12.01.2027 ein.',true],
 ['Bitte reichen Sie das Formular bis morgen ein.',false],
 ['Bitte reichen Sie das Formular bis 10.01. ein.',false],
 ['Bitte reichen Sie das Formular bis 10.01.27 ein.',false],
 ['Bitte reichen Sie das Formular bis 31.02.2027 ein.',false],
 ['Bitte reichen Sie das Formular nicht bis 10.01.2027 ein.',false],
 ['Bitte reichen Sie das Formular bis 10.01.2027 oder 12.01.2027 ein.',false],
 ['Bitte reichen Sie das Formular bis 10.01.2027 ein. Falls es möglich ist.',false],
 ['Ich werde Ihnen das Formular bis 10.01.2027 schicken.',false],
 ['Bitte prüfen Sie, ob Sie das Formular bis 10.01.2027 einreichen können.',false],
 ['Bitte reichen Sie das Formular am 10.01.2027 ein.',false],
 ['Bitte reichen Sie das Formular, das bis 10.01.2027 gültig ist, ein.',false],
 ['Danke.\nVon: jemand@example.invalid\nBitte antworten Sie bis 12.01.2027.',false],
 ['Danke.\n> Bitte antworten Sie bis 12.01.2027.',false],
 ['Bitte reichen Sie das Formular bis 10.01.2027 ein.\nBitte reichen Sie das Formular bis 12.01.2027 ein.',false]
];
test('only direct, unambiguous requests with a fully explicit date are reviewable',()=>{
 for(const [text,want] of cases) assert.equal(Boolean(inspectMailActions({...mail,text})),want,text);
 const text=cases[0][0],a=inspectMailActions({...mail,text}).actions[0];
 assert.deepEqual(a,{kind:'submit',label:'Formular einreichen',due:'2027-01-10',evidence:text});
 assert.equal(inspectMailActions({...mail,subject:'Fwd: Unterlagen',text}),null);
 assert.equal(inspectMailActions({...mail,sender:'unverified',text}),null);
});
test('record mail action only on existing Outlook scan, exact fingerprint and deterministic per-action key',async()=>{
 const calls=[],service={rpc:async(name,args)=>{calls.push({name,args});return {error:null}}};
 const input={owner:'synthetic-owner',provider:'microsoft',fingerprint:'a'.repeat(64),mail:{...mail,text:cases[0][0]}};
 await recordMailActions(service,{...input,provider:'google'});assert.equal(calls.length,0);
 await recordMailActions(service,{...input,mail:{...mail,text:cases[5][0]}});assert.equal(calls.length,0);
 await recordMailActions(service,input);await recordMailActions(service,input);
 assert.equal(calls.length,2);assert.equal(calls[0].name,'lifecase_store_mail_actions');
 assert.equal(calls[0].args.p_fingerprint,input.fingerprint);
 assert.match(calls[0].args.p_actions[0].key,/^[0-9a-f]{64}$/);
 assert.deepEqual(calls[0].args,calls[1].args);
 assert.equal(Object.hasOwn(calls[0].args,'p_body'),false);
 const failed={rpc:async()=>({error:{code:'TEST_ERROR'}})};
 await assert.rejects(()=>recordMailActions(failed,input),/storage unavailable/);
});

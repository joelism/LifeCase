import test from 'node:test';
import assert from 'node:assert/strict';
import {exactRecordCreation,recoverableCreation,intakeReplayMatches,intakeReplayMessage,appointmentReplayMatches,scanIdentity,resolveLegacyScanReplay,importedSourceReplay} from '../src/persistence-model.js';
const fields={kind:'Termin',title:'Besprechung',date:'2027-01-09',time:'16:00',endTime:'16:30',location:'Büro'};
const row=(extra={})=>({id:'stable',section:'Kalender',archived_at:null,fields:{...fields},...extra});
test('committed but lost create acknowledgement is verified by stable ID, never inserted a second time',async()=>{
  let inserts=0,stored;
  const create=()=>recoverableCreation({section:'Kalender',fields,proposedId:'stable',
    insert:async(payload)=>{inserts++; if(stored) return {error:{code:'23505'}}; stored={...payload,archived_at:null}; return {error:{message:'network disconnected'}};},
    lookup:async id=>stored?.id===id?stored:null});
  assert.equal((await create()).id,'stable');
  assert.equal((await create()).id,'stable');
  assert.equal(inserts,2); // one initial insert, one rejected replay
  assert.equal(await exactRecordCreation(stored,'Kalender',{time:'16:00',...fields}),true);
});
test('a stable ID cannot silently overwrite a changed or archived record', async()=>{
  const earlier=row({fields:{...fields,time:'17:00'}});
  await assert.rejects(recoverableCreation({section:'Kalender',fields,proposedId:'stable',insert:async()=>({error:{code:'23505'}}),lookup:async()=>earlier}),
    error=>error.record===earlier && /17:00/.test(error.userMessage));
  assert.equal(exactRecordCreation(row({archived_at:'x'}),'Kalender',fields),false);
});
test('intake replay compares actual task/appointment facts and explicit links without removing existing optional details',()=>{
  assert.equal(intakeReplayMatches(row(),fields),true);
  assert.equal(intakeReplayMatches(row({fields:{...fields,time:'17:00'}}),fields),false);
  assert.equal(intakeReplayMatches(row({fields:{...fields,caseIds:['a']}}),{...fields,caseIds:['b']}),false);
  assert.equal(intakeReplayMatches(row(),{...fields,endTime:'',location:''}),true);
  assert.equal(appointmentReplayMatches(fields,{...fields,location:'Zentrale'}),false);
  assert.match(intakeReplayMessage(row({archived_at:'x'})),/im Archiv/);
});
test('same day/time are distinct scan captures when title/kind/source differs; legacy conflict reviewed',()=>{
  const first={...fields,notes:'Erster Termin'};
  const second={...fields,title:'Anderer Termin',notes:'Zweiter Termin'};
  assert.notEqual(scanIdentity(first,'source'),scanIdentity(second,'source'));
  assert.notEqual(scanIdentity(first,'source'),scanIdentity({...first,kind:'Aufgabe'},'source'));
  const old=row();
  assert.equal(resolveLegacyScanReplay(old,first,[first,second]),'replay');
  assert.equal(resolveLegacyScanReplay(old,second,[first,second]),'new');
  assert.equal(resolveLegacyScanReplay(old,second,[second]),'conflict');
  assert.equal(resolveLegacyScanReplay(row({archived_at:'x'}),first,[first,second]),'conflict');
});

import {selectedAccount,providerCacheIdentity,providerRefreshNeeded} from '../src/provider-cache.js';
test('selected provider identity changes across reconnect and failed lists can retry in bounded time',()=>{
  const old={microsoft:{connected:true,accountRef:'old'},drive:{connected:true,email:'old@example.org'}};
  const next={microsoft:{connected:true,accountRef:'new'},drive:{connected:true,email:'new@example.org'}};
  assert.notEqual(providerCacheIdentity(old,'microsoft'),providerCacheIdentity(next,'microsoft'));
  assert.notEqual(providerCacheIdentity(old,'drive'),providerCacheIdentity(next,'drive'));
  assert.equal(selectedAccount(next,'drive'),'new@example.org');
  assert.equal(selectedAccount({drive:{connected:true,email:'NEW@Example.Org'}},'drive'),'new@example.org');
  assert.equal(providerCacheIdentity({drive:{connected:false}},'drive'),'');
  const failed={loaded:true,error:'network',attemptedAt:1000};
  assert.equal(providerRefreshNeeded({...failed,now:1000+119999}),false);
  assert.equal(providerRefreshNeeded({...failed,now:1000+120000}),true);
  assert.equal(providerRefreshNeeded({loaded:true,checkedAt:1000,now:1000+120000,foreground:true}),true);
});

test('manual mail source replay distinguishes exact active import, archive and user edits',()=>{
  const mail={title:'Testmail',kind:'E-Mail',date:'2026-12-24',source:'Outlook',notes:'Test',externalKey:'mail:case',caseIds:['case']};
  const existing={id:'mail-record',section:'Beweismittel',archived_at:null,fields:{...mail}};
  assert.equal(importedSourceReplay(existing,mail),'existing');
  assert.equal(importedSourceReplay({...existing,fields:{...mail,category:'eigene Notiz'}},mail),'existing');
  assert.equal(importedSourceReplay({...existing,archived_at:'2026-12-24'},mail),'archived');
  assert.equal(importedSourceReplay({...existing,fields:{...mail,title:'Bearbeiteter Beleg'}},mail),'changed');
  assert.equal(importedSourceReplay({...existing,fields:{...mail,caseIds:[]}},mail),'changed');
  assert.equal(importedSourceReplay({...existing,section:'Kalender'},mail),'changed');
});

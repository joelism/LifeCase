import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../supabase/functions/lifecase-connect/push-reminders.js',import.meta.url),'utf8').replace(/^import[^\n]*\n/gm,'').replaceAll('export async function','async function');
class Failure extends Error { constructor(status,message){super(message);this.status=status} }
const {managePush,deliverTimedReminders}=new Function('webPush','Failure',source+'\nreturn {managePush,deliverTimedReminders};')({},Failure);

import assert from 'node:assert/strict';
import test from 'node:test';
const endpoint='https://web.push.apple.com/test-only-endpoint';
test('explicit setting is device-owned, idempotent and does not enroll devices',async()=>{
 const dev={id:'D',user_id:'owner',endpoint,timed_enabled_at:null},updates=[];
 const service={from(table){assert.equal(table,'lifecase_push_devices');const q={conditions:{},select(){return this},eq(k,v){this.conditions[k]=v;return this},is(k,v){this.conditions[k]=v;return this},update(v){this.patch=v;return this},maybeSingle(){return this},then(ok,err){const match=Object.entries(this.conditions).every(([k,v])=>dev[k]===v);if(match&&this.patch){Object.assign(dev,this.patch);updates.push(this.patch)}return Promise.resolve({data:match&&!this.patch?{id:dev.id,timed_enabled_at:dev.timed_enabled_at}:null,error:null}).then(ok,err)}};return q}};
 const first=await managePush(service,'owner','push-timed-status',{endpoint});assert.deepEqual(first,{subscribed:true,enabled:false,activatedAt:null});
 const enabled=await managePush(service,'owner','push-timed-enable',{endpoint,enabled:true});assert.equal(enabled.enabled,true);assert.ok(enabled.activatedAt);
 const again=await managePush(service,'owner','push-timed-enable',{endpoint,enabled:true});assert.equal(again.activatedAt,enabled.activatedAt);assert.equal(updates.length,1);
 await assert.rejects(()=>managePush(service,'other','push-timed-enable',{endpoint,enabled:true}),e=>e.status===409);
 const disabled=await managePush(service,'owner','push-timed-enable',{endpoint,enabled:false});assert.deepEqual(disabled,{subscribed:true,enabled:false,activatedAt:null});
});
test('delivery requires confirmed claim, generic payload only, definite HTTP errors retry; unknown errors do not',async()=>{
 let mode='none',finishes=[],captured=[];
 const service={async rpc(name,args){if(name==='lifecase_push_keys')return{data:{publicKey:'fake',privateKey:'fake'},error:null};if(name==='lifecase_claim_timed_push')return{data:mode==='none'?[]:[{claim_token:'T'}],error:null};if(name==='lifecase_confirm_timed_push')return{data:mode==='stale'?null:{endpoint,p256dh:'a'.repeat(87),auth:'b'.repeat(22),notificationId:'00000000-0000-4000-8000-000000000001'},error:null};if(name==='lifecase_finish_timed_push'){finishes.push(args.p_outcome);return{data:true,error:null}}throw Error(name)}};
 const transport={sendNotification:async(...args)=>{captured.push(args)}};
 assert.equal((await deliverTimedReminders(service,transport)).timedDelivered,0);assert.equal(captured.length,0);
 mode='stale';assert.equal((await deliverTimedReminders(service,transport)).timedDelivered,0);assert.equal(captured.length,0);
 mode='good';assert.equal((await deliverTimedReminders(service,transport)).timedDelivered,1);assert.equal(finishes.at(-1),'sent');
 assert.deepEqual(JSON.parse(captured[0][1]),{kind:'timed-reminder',notificationId:'00000000-0000-4000-8000-000000000001'});assert.equal(captured[0][2].TTL,300);
 const retry=await deliverTimedReminders(service,{sendNotification:async()=>{throw {statusCode:429}}});assert.equal(retry.timedFailures,1);assert.equal(finishes.at(-1),'retry');
 const fail=await deliverTimedReminders(service,{sendNotification:async()=>{throw Error('timeout')}});assert.equal(fail.timedFailures,1);assert.equal(finishes.at(-1),'failed');
 const gone=await deliverTimedReminders(service,{sendNotification:async()=>{throw {statusCode:410}}});assert.equal(gone.timedFailures,1);assert.equal(finishes.at(-1),'failed');
});

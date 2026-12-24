import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../supabase/functions/lifecase-connect/index.js',import.meta.url),'utf8');
import test from 'node:test';
import assert from 'node:assert/strict';

class Failure extends Error { constructor(status,message){super(message);this.status=status} }
function mockRoute(source) {
 let handler,active={account:'alice@example.invalid',revision:'rev-a',tokens:{access:'test-access-a',refresh:'test-refresh-a',expires:Date.now()+300000}};
 let initialReads=0,vaultCalls=[],providerCalls=[],refreshMode='good';
 const config={client_id:'fake-client',client_secret:'fake-secret'};
 const other={account:'bob@example.invalid',revision:'rev-b',tokens:{access:'test-access-b',refresh:'test-refresh-b',expires:Date.now()+300000}};
 const Deno={env:{get:k=>k==='SUPABASE_URL'?'https://example.invalid':'fake'},serve:f=>handler=f};
 const service={auth:{getUser:async()=>({data:{user:{id:'synthetic-owner'}},error:null})},rpc:async(name,args)=>{
   assert.equal(name,'lifecase_connection_vault');assert.equal(args.p_owner,'synthetic-owner');assert.equal(args.p_provider,'drive');vaultCalls.push(args.p_action);
   if(args.p_action==='config')return{data:config,error:null};
   if(args.p_action==='status')return{data:{connected:true,email:'Alice@Example.invalid'},error:null};
   if(args.p_action==='read'){initialReads++;return{data:active,error:null};}
   if(args.p_action==='refresh')return{data:refreshMode==='save-race'?(active=other,false):true,error:null};
   throw Error('Unexpected vault action');
 }};
 const exchange=async()=>{providerCalls.push('refresh');if(refreshMode==='error-race'){active=other;throw Error('old link');}return {access:'test-access-a-refreshed',expires:Date.now()+300000}};
 const listDriveFiles=async(access)=>{providerCalls.push('list:'+access);return {rows:[]}};
 const driveOriginal=async(access,id)=>{providerCalls.push('file:'+access+':'+id);return new Uint8Array([1,2,3])};
 const providers={drive:{}};
 new Function('Deno','createClient','Failure','providers','exchange','listDriveFiles','driveOriginal',source.replace(/^import[^\n]*\n/gm,''))(Deno,()=>service,Failure,providers,exchange,listDriveFiles,driveOriginal);
 const token=aal=>'head.'+Buffer.from(JSON.stringify({sub:'synthetic-owner',aal})).toString('base64url')+'.signature';
 const request=(values,auth='aal2')=>handler(new Request('https://example.invalid/functions/v1/lifecase-connect',{method:'POST',headers:{Origin:'https://joelism.github.io','Content-Type':'application/json',...(auth?{Authorization:'Bearer '+token(auth)}:{})},body:JSON.stringify(values)}));
 return {request,vaultCalls,providerCalls,expire(mode){active={...active,tokens:{...active.tokens,expires:Date.now()-1000}};refreshMode=mode},get reads(){return initialReads}};
}
test('Drive selected source expectation checks before any provider API and retains old clients',async()=>{
 const a=mockRoute(source);
 const status=await a.request({action:'status'});assert.equal(status.status,200);const json=await status.json();assert.equal(json.accounts.drive.accountRef,'alice@example.invalid');assert.equal(a.reads,0);
 const mismatch=await a.request({provider:'drive',action:'drive-list',account:'bob@example.invalid'});assert.equal(mismatch.status,409);
 assert.equal((await a.request({provider:'drive',action:'drive-file',account:'bob@example.invalid',id:'file1'})).status,409);
 assert.equal(a.providerCalls.length,0);
 assert.equal((await a.request({provider:'drive',action:'drive-list',account:22})).status,400);assert.equal(a.providerCalls.length,0);
 assert.equal((await a.request({provider:'drive',action:'drive-file',account:'Alice@Example.invalid',id:'file1'})).status,200);assert.deepEqual(a.providerCalls,['file:test-access-a:file1']);
 assert.equal((await a.request({provider:'drive',action:'drive-list'})).status,200);
 assert.equal((await a.request({provider:'drive',action:'drive-list',account:''})).status,200);
 assert.deepEqual(a.providerCalls,['file:test-access-a:file1','list:test-access-a','list:test-access-a']);
});
test('Drive refresh mismatch and reconnect races cannot read selected files via another account',async()=>{
 let a=mockRoute(source);a.expire('good');
 assert.equal((await a.request({provider:'drive',action:'drive-file',account:'bob@example.invalid',id:'file1'})).status,409);assert.equal(a.providerCalls.length,0);
 assert.equal((await a.request({provider:'drive',action:'drive-file',account:'alice@example.invalid',id:'file1'})).status,200);assert.deepEqual(a.providerCalls,['refresh','file:test-access-a-refreshed:file1']);
 for(const mode of ['error-race','save-race']){
  a=mockRoute(source);a.expire(mode);
  assert.equal((await a.request({provider:'drive',action:'drive-file',account:'alice@example.invalid',id:'file1'})).status,409,mode);
  assert.deepEqual(a.providerCalls,['refresh'],mode);
 }
});
test('Drive expected-account route still requires verified AAL2 before vault or provider access',async()=>{
 const a=mockRoute(source);const values={provider:'drive',action:'drive-file',account:'alice@example.invalid',id:'file1'};
 assert.equal((await a.request(values,null)).status,401);assert.equal((await a.request(values,'aal1')).status,403);
 assert.equal(a.vaultCalls.length,0);assert.equal(a.providerCalls.length,0);
});

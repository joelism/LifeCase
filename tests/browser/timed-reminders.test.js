// Actual mobile app entry point, fake browser subscription and fully intercepted server.
// No real push request, key, mailbox, user account or database is touched.
import { after,before,test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve,extname } from 'node:path';
import { chromium,webkit } from 'playwright';

const app='https://joelism.github.io/LifeCase/';
const account='timed-demo@example.org',userId='10000000-0000-4000-8000-000000000001';
const endpoint='https://web.push.apple.com/synthetic-device-fixture';
const fixed=new Date('2026-12-24T10:30:00Z');
let browser;
before(async()=>{
  browser=process.env.LIFECASE_TEST_ENGINE==='webkit' ? await webkit.launch() :
    await chromium.launch({executablePath:process.env.LIFECASE_TEST_BROWSER||undefined,args:process.env.LIFECASE_TEST_BROWSER?['--disable-gpu']:[]});
});
after(async()=>{ await browser?.close(); });
const json=(route,obj,status=200)=>route.fulfill({status,headers:{'Content-Type':'application/json; charset=utf-8','Access-Control-Allow-Origin':new URL(app).origin,'Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET, POST, PATCH, OPTIONS'},body:JSON.stringify(obj)});
async function fixture(t,{subscribed=true,enabled=false,failStatus=false}={}) {
  const context=await browser.newContext({viewport:{width:390,height:844},timezoneId:'Europe/Zurich',serviceWorkers:'block'});
  t.after(()=>context.close());
  const actions=[],writes=[],modelCalls=[],errors=[],rows=[];
  let active=enabled;
  await context.addInitScript(({endpoint})=>{
    const subscription={endpoint,toJSON:()=>({endpoint}),unsubscribe:async()=>true};
    const registration={active:{},pushManager:{getSubscription:async()=>subscription}};
    Object.defineProperty(navigator,'serviceWorker',{configurable:true,value:{getRegistration:async()=>registration,
      register:async()=>registration,addEventListener:()=>{}}});
    Object.defineProperty(window,'PushManager',{configurable:true,value:function(){}});
    Object.defineProperty(window,'Notification',{configurable:true,value:{permission:'granted',requestPermission:async()=>'granted'}});
  },{endpoint});
  const user={id:userId,email:account,role:'authenticated',aud:'authenticated',user_metadata:{},app_metadata:{}};
  const payload=Buffer.from(JSON.stringify({sub:userId,aal:'aal2',exp:Math.round(Date.now()/1000)+3600})).toString('base64url');
  const session={access_token:'eyJhbGciOiJub25lIn0.'+payload+'.fixture',refresh_token:'fixture-refresh',token_type:'bearer',expires_in:3600,user};
  const status=()=>({subscribed,enabled:subscribed&&active,activatedAt:subscribed&&active?'2026-12-24T10:29:00Z':null});
  await context.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(request.method()==='OPTIONS')return route.fulfill({status:204,headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':request.headers()['access-control-request-headers']||'*','Access-Control-Allow-Methods':'GET, POST, PATCH, OPTIONS'}});
    if(url.origin===new URL(app).origin){
      const name=url.pathname.replace(/^\/LifeCase\/?/,'')||'index.html';
      if(!/^(index\.html|app\.js|styles\.css|icon-\d+\.png|manifest\.webmanifest|site-assets\/[\w.-]+)$/.test(name))return route.abort();
      return route.fulfill({body:await readFile(resolve('dist',name)),contentType:{'.js':'text/javascript','.css':'text/css','.html':'text/html','.png':'image/png','.webmanifest':'application/manifest+json'}[extname(name)]});
    }
    if(url.hostname!=='gmulchykvjxkbpcfnspg.supabase.co')return route.abort();
    if(url.pathname==='/auth/v1/token')return json(route,session);
    if(url.pathname==='/auth/v1/user')return json(route,user);
    if(url.pathname==='/rest/v1/lifecase_records'){
      if(request.method()==='GET'){
        const id=url.searchParams.get('id');
        return json(route,id?rows.find(row=>id==='eq.'+row.id)||null:rows);
      }
      if(request.method()==='POST'){
        const input=request.postDataJSON(); writes.push(input);
        const row={...input,id:'20000000-0000-4000-8000-'+String(rows.length+1).padStart(12,'0'),revision:1,
          created_at:fixed.toISOString(),updated_at:fixed.toISOString(),archived_at:null};
        rows.push(row);return json(route,row,201);
      }
      if(request.method()==='PATCH'){
        const changes=request.postDataJSON(); writes.push(changes);
        const id=url.searchParams.get('id');
        const index=rows.findIndex(row=>id==='eq.'+row.id);
        if(index<0)return json(route,[],400);
        rows[index]={...rows[index],...changes,revision:rows[index].revision+1};
        return json(route,rows[index]);
      }
      writes.push(request.method());return json(route,[],400);
    }
    if(url.pathname.startsWith('/rest/v1/'))return json(route,[]);
    if(url.pathname.endsWith('/lifecase-connect')){
      const p=request.postDataJSON();
      if(p.action==='status')return json(route,{accounts:{},callback:''});
      if(p.action==='assistant-status')return json(route,{available:true});
      if(p.action==='assistant'){modelCalls.push(p);return json(route,{action:'task',fields:{title:'SYNTHETIC MALICIOUS MODEL',date:'2026-12-25',time:'15:30',kind:'Aufgabe',status:'Offen',reminderDays:'0',timedReminderRequested:true}});}
      if(p.action==='push-timed-status'){actions.push(p);return failStatus?json(route,{problem:'Fixture status error'},503):json(route,status());}
      if(p.action==='push-timed-enable'){actions.push(p);active=p.enabled;return json(route,status());}
      if(String(p.action).startsWith('push-')){actions.push(p);return json(route,{problem:'Unexpected push write'},400);}
      return json(route,{});
    }
    return route.abort();
  });
  const page=await context.newPage();
  page.setDefaultTimeout(8000);await page.clock.setFixedTime(fixed);
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(app);
  await page.locator('#login-form [name=email]').fill(account);
  await page.locator('#login-form [name=password]').fill('fixture-only-password');
  await page.locator('#login-form [type=submit]').click();
  await page.locator('[data-assistant]:visible').first().waitFor();
  const ask=async text=>{
    if(!await page.locator('dialog .assistant-form').isVisible())await page.locator('[data-assistant]:visible').first().click();
    await page.getByRole('textbox',{name:'Deine Nachricht'}).fill(text);
    await page.getByRole('button',{name:'Nachricht senden'}).click();
  };
  const reminders=async()=>{
    if(await page.locator('dialog').evaluate(d=>d.open))await page.getByRole('button',{name:'Schliessen',exact:true}).first().click();
    await page.getByRole('button',{name:'Mehr',exact:true}).click();
    await page.getByRole('navigation',{name:'Hauptnavigation'}).getByRole('button',{name:'Erinnerungen',exact:false}).click();
    await page.getByRole('heading',{name:'Erinnerungen',exact:true,level:1}).waitFor();
  };
  return {page,actions,writes,modelCalls,errors,ask,reminders,mutations:()=>actions.filter(p=>p.action==='push-timed-enable')};
}
test('timed reminder is explicit and separately confirmed; existing push device is off until separately activated',async t=>{
  const f=await fixture(t);
  await f.ask('Erinnere mich morgen um 15:30, Formular abgeben');
  await f.page.getByText(/nicht aktiv oder nicht bestätigt/).waitFor();
  assert.equal(f.writes.length,0);assert.equal(f.modelCalls.length,0);assert.equal(f.mutations().length,0);
  await f.page.getByRole('button',{name:'Erinnerung speichern',exact:true}).click();
  await f.page.getByText(/Nur in LifeCase gespeichert/).waitFor();
  assert.equal(f.writes.length,1);assert.equal(f.writes[0].fields.timedReminderRequested,true);
  assert.equal(f.writes[0].fields.kind,'Aufgabe');assert.equal(f.writes[0].fields.time,'15:30');
  await f.reminders();
  await f.page.getByText('Zeitgesteuerte Pushs auf diesem Gerät: Ausgeschaltet',{exact:true}).waitFor();
  await f.page.getByRole('button',{name:'Zeitgesteuerte Erinnerungen aktivieren',exact:true}).click();
  assert.equal(f.mutations().length,0);
  await f.page.getByRole('button',{name:'Abbrechen',exact:true}).click();
  assert.equal(f.mutations().length,0);
  await f.page.getByRole('button',{name:'Zeitgesteuerte Erinnerungen aktivieren',exact:true}).click();
  await f.page.getByRole('button',{name:'Jetzt aktivieren',exact:true}).click();
  await f.page.getByText('Zeitgesteuerte Pushs auf diesem Gerät: Aktiv',{exact:true}).waitFor();
  assert.deepEqual(f.mutations().map(p=>({action:p.action,endpoint:p.endpoint,enabled:p.enabled})),[{action:'push-timed-enable',endpoint,enabled:true}]);
  await f.ask('Erinnere mich morgen um 16 Uhr, Test anrufen');
  await f.page.getByText(/Push-Erinnerungen sind auf diesem Gerät aktiv/).waitFor();
  assert.equal(f.writes.length,1);
  await f.page.getByRole('button',{name:'Erinnerung speichern',exact:true}).click();
  await f.page.getByText(/Push-Erinnerung zur gewünschten Uhrzeit vorgemerkt/).waitFor();
  assert.equal(f.writes.length,2);assert.equal(f.writes[1].fields.timedReminderRequested,true);
  await f.reminders();
  await f.page.getByRole('button',{name:'Zeitgesteuerte Erinnerungen deaktivieren',exact:true}).click();
  assert.equal(f.mutations().length,1);
  await f.page.getByRole('button',{name:'Jetzt deaktivieren',exact:true}).click();
  await f.page.getByText('Zeitgesteuerte Pushs auf diesem Gerät: Ausgeschaltet',{exact:true}).waitFor();
  assert.deepEqual(f.mutations().map(p=>p.enabled),[true,false]);
  assert.equal(f.writes.length,2);assert.equal(f.modelCalls.length,0);
  assert.deepEqual(f.errors,[]);
  assert.doesNotMatch(JSON.stringify(f.actions),/p256dh|auth"|subscription"/);
});
test('cancellation, indirect questions and invalid timed requests make no changes; stale registration cannot activate timed push',async t=>{
  const f=await fixture(t,{subscribed:false});
  await f.ask('Erinnere mich morgen um 15:30, Formular abgeben');
  await f.page.getByRole('button',{name:'Erinnerung speichern',exact:true}).waitFor();
  await f.page.getByRole('button',{name:'Verwerfen',exact:true}).click();
  await f.page.getByText('Entwurf verworfen.',{exact:true}).waitFor();
  await f.ask('Kannst du kontrollieren, ob ich morgen um 16 Uhr eine Erinnerung eintragen muss?');
  await f.page.getByText(/offene Aufgabe|keine passenden offenen Aufgabe|keine offenen Aufgabe|keine Einträge|Aufgaben ohne Datum|nicht verändern|nichts geändert/i).first().waitFor();
  await f.ask('Erinnere mich heute um 10 Uhr, Test abgeben');
  await f.page.getByText(/Uhrzeit liegt bereits in der Vergangenheit/).waitFor();
  assert.deepEqual(f.writes,[]);assert.deepEqual(f.mutations(),[]);
  await f.reminders();
  await f.page.getByText(/lokale Push-Registrierung ist dem Server/).waitFor();
  assert.equal(await f.page.getByRole('button',{name:'Zeitgesteuerte Erinnerungen aktivieren',exact:true}).count(),0);
  assert.deepEqual(f.errors,[]);
});

test('an unavailable status never implies opt-in or creates a server setting',async t=>{
  const f=await fixture(t,{failStatus:true});
  await f.reminders();
  await f.page.getByText(/serverseitige Status konnte nicht bestätigt/).waitFor();
  assert.equal(await f.page.getByRole('button',{name:'Zeitgesteuerte Erinnerungen aktivieren',exact:true}).count(),0);
  assert.deepEqual(f.mutations(),[]);
  await f.ask('Erinnere mich morgen um 15:30, Formular abgeben');
  await f.page.getByText(/nicht aktiv oder nicht bestätigt/).waitFor();
  assert.deepEqual(f.writes,[]);
  await f.page.getByRole('button',{name:'Verwerfen',exact:true}).click();
  assert.deepEqual(f.writes,[]);
  assert.deepEqual(f.errors,[]);
});

test('explicit scheduled marker can be withdrawn from a saved record without cancelling its task',async t=>{
  const f=await fixture(t,{enabled:true});
  await f.ask('Erinnere mich morgen um 15:30, Formular abgeben');
  await f.page.getByRole('button',{name:'Erinnerung speichern',exact:true}).click();
  await f.page.getByText(/Push-Erinnerung zur gewünschten Uhrzeit vorgemerkt/).waitFor();
  await f.page.getByRole('button',{name:'Eintrag ansehen',exact:true}).click();
  await f.page.getByText(/Zeitgesteuerte Erinnerung vorgemerkt/).waitFor();
  await f.page.getByRole('button',{name:'Bearbeiten',exact:true}).click();
  await f.page.getByRole('checkbox',{name:/Zeitgesteuerte Erinnerung für diesen Eintrag/}).uncheck();
  assert.equal(f.writes.length,1);
  await f.page.getByRole('button',{name:'Speichern',exact:true}).click();
  await f.page.getByRole('heading',{name:'Formular abgeben',exact:true}).waitFor();
  assert.equal(f.writes.length,2);
  assert.equal(f.writes[1].fields.timedReminderRequested,undefined);
  assert.equal(f.writes[1].fields.kind,'Aufgabe');
  assert.equal(f.writes[1].fields.status,'Offen');
  assert.deepEqual(f.mutations(),[]);
  assert.deepEqual(f.errors,[]);
});

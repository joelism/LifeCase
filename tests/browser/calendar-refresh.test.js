// All requests are intercepted. This exercises the actual mobile app's refresh
// paths, without a live mailbox, calendar, identity or paid assistant call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { chromium, webkit } from 'playwright';

test('the same open agenda refreshes after foreground time, retries temporary failure and retains the last known event',async t=>{
  const browser=await (process.env.LIFECASE_TEST_ENGINE==='webkit' ? webkit.launch() : chromium.launch({
    executablePath:process.env.LIFECASE_TEST_BROWSER || undefined
  }));
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:390,height:844},timezoneId:'Europe/Zurich',serviceWorkers:'block'});
  const origin='https://joelism.github.io', app=origin+'/LifeCase/';
  const owner='10000000-0000-4000-8000-000000000001', account='demo@example.invalid';
  const day='2026-12-24';
  const user={id:owner,email:account,role:'authenticated',app_metadata:{},user_metadata:{}};
  const payload=Buffer.from(JSON.stringify({sub:owner,aal:'aal2',exp:Math.round(Date.now()/1000)+86400*365})).toString('base64url');
  const session={access_token:'eyJhbGciOiJub25lIn0.'+payload+'.fixture',refresh_token:'fixture-refresh',token_type:'bearer',expires_in:86400*365,user};
  const headers={'Content-Type':'application/json','Access-Control-Allow-Origin':origin,
    'Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET, POST, PATCH, OPTIONS'};
  const json=(route,data,status=200)=>route.fulfill({status,headers,body:JSON.stringify(data)});
  let requests=0, fail=false, title='Alter Kalendereintrag', called=[];
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    if(url.origin===origin) {
      const file=url.pathname.replace(/^\/LifeCase\/?/,'')||'index.html';
      if(!/^(index\.html|app\.js|styles\.css|icon-\d+\.png|manifest\.webmanifest|site-assets\/[\w.-]+)$/.test(file))return route.abort();
      return route.fulfill({body:await readFile(resolve('dist',file)),contentType:{'.js':'text/javascript','.css':'text/css','.html':'text/html','.png':'image/png','.webmanifest':'application/manifest+json'}[extname(file)]});
    }
    if(url.hostname!=='gmulchykvjxkbpcfnspg.supabase.co')return route.abort();
    if(url.pathname==='/auth/v1/token')return json(route,session);
    if(url.pathname==='/auth/v1/user')return json(route,user);
    if(url.pathname.endsWith('/lifecase-connect')) {
      const p=req.postDataJSON(); called.push(p.action);
      if(p.action==='status')return json(route,{accounts:{microsoft:{connected:true,available:true,email:account,accountRef:'fixture'}},callback:''});
      if(p.action==='calendar'){
        requests++;
        if(fail)return json(route,{problem:'Kalender vorübergehend nicht erreichbar'},503);
        return json(route,{events:[{id:'remote-event',provider:'microsoft',date:day,endDate:day,time:'14:00',endTime:'14:30',timeEndDate:day,title}]});
      }
      if(p.action==='assistant-status')return json(route,{available:false});
      throw new Error('Unexpected external request: '+p.action);
    }
    if(url.pathname.startsWith('/rest/v1/')) {
      assert.equal(req.method(),'GET');
      return json(route,[]);
    }
    return route.abort();
  });
  const page=await context.newPage();
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.clock.install({time:new Date('2026-12-24T08:00:00Z')});
  await page.goto(app);
  await page.locator('#login-form [name=email]').fill(account);
  await page.locator('#login-form [name=password]').fill('fixture-only-password');
  await page.locator('#login-form [type=submit]').click();
  const agenda=page.locator('.focus-agenda');
  await agenda.getByText(title,{exact:true}).waitFor();
  assert.equal(requests,1);
  // Ordinary local sync does not contact the connected calendar every minute.
  await page.clock.fastForward(61_000);
  assert.equal(requests,1);
  await page.clock.fastForward(65_000);
  assert.equal(requests,1);
  title='Verschobener Kalendereintrag';
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await agenda.getByText(title,{exact:true}).waitFor();
  assert.equal(requests,2);
  assert.equal(await agenda.getByText('Alter Kalendereintrag',{exact:true}).count(),0);
  // A later provider outage keeps cached data visible and marks it partial.
  fail=true;
  await page.clock.fastForward(125_000);
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await agenda.getByText(/Der letzte bekannte Stand bleibt sichtbar/).waitFor();
  assert.equal(requests,3);
  await agenda.getByText(title,{exact:true}).waitFor();
  await page.clock.fastForward(30_000);
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  assert.equal(requests,3); // no retry storm
  fail=false;
  title='Aktualisierter Kalendereintrag';
  await page.clock.fastForward(95_000);
  await agenda.getByText(title,{exact:true}).waitFor();
  assert.equal(requests,4);
  assert.equal(await agenda.getByText(/Der letzte bekannte Stand bleibt sichtbar/).count(),0);
  assert.ok(called.every(action=>['status','calendar','assistant-status'].includes(action)));
  assert.deepEqual(errors,[]);
});

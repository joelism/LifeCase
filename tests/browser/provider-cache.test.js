// All requests are intercepted. This exercises the actual mobile app's refresh
// paths, without a live mailbox, calendar, identity or paid assistant call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { chromium, webkit } from 'playwright';

test('mobile mailbox and Drive reset on same-provider account switch, and stale selected Drive file cannot be fetched',async t=>{
  const browser=await (process.env.LIFECASE_TEST_ENGINE==='webkit' ? webkit.launch() : chromium.launch({
    executablePath:process.env.LIFECASE_TEST_BROWSER || undefined
  }));
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:390,height:844},timezoneId:'Europe/Zurich',serviceWorkers:'block'});
  const origin='https://joelism.github.io', app=origin+'/LifeCase/';
  const owner='10000000-0000-4000-8000-000000000001', account='demo@example.invalid';

  const user={id:owner,email:account,role:'authenticated',app_metadata:{},user_metadata:{}};
  const payload=Buffer.from(JSON.stringify({sub:owner,aal:'aal2',exp:Math.round(Date.now()/1000)+86400*365})).toString('base64url');
  const session={access_token:'eyJhbGciOiJub25lIn0.'+payload+'.fixture',refresh_token:'fixture-refresh',token_type:'bearer',expires_in:86400*365,user};
  const headers={'Content-Type':'application/json','Access-Control-Allow-Origin':origin,
    'Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET, POST, PATCH, OPTIONS'};
  const json=(route,data,status=200)=>route.fulfill({status,headers,body:JSON.stringify(data)});

  let current='old', staleRequests=0, remoteFetches=0;
  const calls=[];
  await context.route('**/*', async route=>{
    const req=route.request(),url=new URL(req.url());
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
    if(url.origin===origin){
      const file=url.pathname.replace(/^\/LifeCase\/?/,'')||'index.html';
      if(!/^(index\.html|app\.js|styles\.css|icon-\d+\.png|manifest\.webmanifest|site-assets\/[\w.-]+)$/.test(file))return route.abort();
      return route.fulfill({body:await readFile(resolve('dist',file)),contentType:{'.js':'text/javascript','.css':'text/css','.html':'text/html','.png':'image/png','.webmanifest':'application/manifest+json'}[extname(file)]});
    }
    if(url.hostname!=='gmulchykvjxkbpcfnspg.supabase.co')return route.abort();
    if(url.pathname==='/auth/v1/token')return json(route,session);
    if(url.pathname==='/auth/v1/user')return json(route,user);
    if(url.pathname.endsWith('/lifecase-connect')){
      const p=req.postDataJSON();calls.push(p);
      if(p.action==='status')return json(route,{accounts:{microsoft:{connected:true,available:true,email:current+'@example.invalid',accountRef:current},drive:{connected:true,available:true,email:current+'@drive.invalid'}},callback:''});
      if(p.action==='calendar')return json(route,{events:[]});
      if(p.action==='assistant-status')return json(route,{available:false});
      if(p.action==='mail'){
        if(p.account!==current){staleRequests++;return json(route,{problem:'Postfach gewechselt'},409);}
        return json(route,{rows:[{id:current,subject:current+' Mail',date:'2026-12-24T08:00:00Z',sender:'Demo'}],next:'fixture-cursor'});
      }
      if(p.action==='drive-list'){
        if(p.account!==current+'@drive.invalid'){staleRequests++;return json(route,{problem:'Drive gewechselt'},409);}
        return json(route,{rows:[{id:current,name:current+' Dokument.txt',size:40,canDownload:true,mime:'text/plain',date:'2026-12-24'}],next:''});
      }
      if(p.action==='drive-file'){remoteFetches++;return json(route,{});}
      throw new Error('Unexpected network action '+p.action);
    }
    if(url.pathname.startsWith('/rest/v1/')){assert.equal(req.method(),'GET');return json(route,[]);}
    return route.abort();
  });
  const page=await context.newPage();
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.clock.install({time:new Date('2026-12-24T08:00:00Z')});
  await page.goto(app);
  await page.locator('#login-form [name=email]').fill(account);
  await page.locator('#login-form [name=password]').fill('fixture-only-password');
  await page.locator('#login-form [type=submit]').click();
  await page.locator('[data-assistant]:visible').first().waitFor();
  await page.getByRole('button',{name:'Mehr',exact:true}).click();
  await page.locator('[data-view="Posteingang"]:visible').first().click();
  await page.getByText('old Mail',{exact:true}).waitFor();
  current='new';
  await page.clock.fastForward(125000);
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await page.getByText('new Mail',{exact:true}).waitFor();
  assert.equal(await page.getByText('old Mail',{exact:true}).count(),0);
  await page.getByRole('button',{name:'Mehr',exact:true}).click();
  await page.getByRole('navigation',{name:'Hauptnavigation'}).getByRole('button',{name:'Dokumente',exact:true}).click();
  await page.getByRole('button',{name:'Google Drive',exact:true}).click();
  await page.getByText('new Dokument.txt',{exact:true}).waitFor();
  await page.getByText('new Dokument.txt',{exact:true}).click();
  await page.getByRole('button',{name:'In LifeCase ablegen'}).click();
  current='third';
  await page.getByRole('button',{name:'Importieren',exact:true}).click();
  await page.getByText('Google Drive wurde neu verbunden. Wähle die Datei erneut.',{exact:true}).waitFor();
  assert.equal(remoteFetches,0);
  await page.getByRole('button',{name:'Abbrechen',exact:true}).click();
  await page.clock.fastForward(125000);
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await page.getByText('third Dokument.txt',{exact:true}).waitFor();
  assert.equal(await page.getByText('new Dokument.txt',{exact:true}).count(),0);
  assert.deepEqual(errors,[]);
});

// Isolated production-bundle smoke test. Local routes only; no real mailbox or database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { chromium, webkit } from 'playwright';

test('an overdue mail commitment shows its evidence, opens a draft and needs an explicit status change', async t => {
  const browser=await (process.env.LIFECASE_TEST_ENGINE==='webkit' ? webkit.launch() : chromium.launch({
    executablePath:process.env.LIFECASE_TEST_BROWSER || undefined
  }));
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:390,height:844},timezoneId:'Europe/Zurich',serviceWorkers:'block'});
  const base='https://joelism.github.io/LifeCase/';
  const origin=new URL(base).origin;
  const account='demo@example.invalid', owner='10000000-0000-4000-8000-000000000001';
  const row={id:'40000000-0000-4000-8000-000000000010',provider:'microsoft',document_label:'Unterlagen',
    sender_label:'Demo Person · antwort@example.invalid',subject:'Unterlagen für Termin',received_at:'2026-11-23T13:00:00.000Z',
    due_on:'2026-11-25',evidence:'Ich sende Ihnen die Unterlagen bis Mittwoch.',status:'open',
    match_received_at:'2026-11-26T13:00:00.000Z',match_evidence:'Im Anhang finden Sie die Unterlagen.'};
  const user={id:owner,email:account,role:'authenticated',app_metadata:{},user_metadata:{}};
  const claims=Buffer.from(JSON.stringify({sub:owner,aal:'aal2',exp:Math.round(Date.now()/1000)+3600})).toString('base64url');
  const session={access_token:'eyJhbGciOiJub25lIn0.'+claims+'.fixture',refresh_token:'fixture-refresh',token_type:'bearer',expires_in:3600,user};
  const headers={'Content-Type':'application/json','Access-Control-Allow-Origin':origin,
    'Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET, POST, PATCH, OPTIONS'};
  const json=(route,data)=>route.fulfill({status:200,headers,body:JSON.stringify(data)});
  const mutations=[];
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(req.method()==='OPTIONS') return route.fulfill({status:204,headers});
    if(url.origin===origin) {
      const file=url.pathname.replace(/^\/LifeCase\/?/,'')||'index.html';
      if(!/^(index\.html|app\.js|styles\.css|icon-\d+\.png|manifest\.webmanifest|site-assets\/[\w.-]+)$/.test(file)) return route.abort();
      const contentType={'.js':'text/javascript','.css':'text/css','.html':'text/html','.png':'image/png','.webmanifest':'application/manifest+json'}[extname(file)];
      return route.fulfill({body:await readFile(resolve('dist',file)),contentType});
    }
    if(url.hostname!=='gmulchykvjxkbpcfnspg.supabase.co') return route.abort();
    if(url.pathname==='/auth/v1/token') return json(route,session);
    if(url.pathname==='/auth/v1/user') return json(route,user);
    if(url.pathname.endsWith('/lifecase_followups')) {
      if(req.method()==='PATCH') {
        mutations.push(req.postDataJSON());
        assert.equal(url.searchParams.get('id'),'eq.'+row.id);
        row.status='done';
        return json(route,[{id:row.id}]);
      }
      return json(route,row.status==='open'?[row]:[]);
    }
    if(url.pathname.endsWith('/lifecase-connect')) {
      const action=req.postDataJSON()?.action;
      assert.ok(action!=='mail-draft' && action!=='mail-send','Draft flow must not contact the mail provider.');
      return json(route,action==='status'?{accounts:{}}:action==='assistant-briefing'?{action:'briefing',text:'Übersicht',help:''}:{});
    }
    return json(route,[]);
  });

  const page=await context.newPage();
  await page.goto(base);
  await page.locator('#login-form [name=email]').fill(account);
  await page.locator('#login-form [name=password]').fill('fixture-only-password');
  await page.locator('#login-form [type=submit]').click();
  await page.getByRole('button',{name:'Mehr',exact:true}).click();
  await page.locator('[data-view="Entscheidungen"]:visible').first().click();
  await page.getByText('Überfällig',{exact:true}).waitFor();
  await page.getByText('Möglicher Eingang',{exact:true}).waitFor();
  assert.deepEqual(mutations,[]);
  await page.getByRole('button',{name:'Nachfrage entwerfen'}).click();
  const dialog=page.getByRole('dialog');
  assert.match(await dialog.getByLabel('Betreff').inputValue(),/^AW:/);
  assert.match(await dialog.getByLabel('Nachricht').inputValue(),/Unterlagen/);
  await dialog.getByRole('button',{name:'Schliessen',exact:true}).last().click();
  assert.deepEqual(mutations,[]);
  await page.getByRole('button',{name:'Als erledigt markieren'}).click();
  await page.getByText('Noch keine offenen Zusagen',{exact:true}).waitFor();
  assert.deepEqual(mutations,[{status:'done'}]);
});

// Isolated production-bundle smoke test. Local routes only; no real mailbox or database.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { chromium, webkit } from 'playwright';

async function fixture(t, showConnections = false, revision = false) {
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
  if (revision) Object.assign(row,{revision_id:'40000000-0000-4000-8000-000000000011',
    revision_due_on:'2027-01-15',revision_evidence:'Korrektur: Ich sende Ihnen dieselben Unterlagen neu bis 15.01.2027.',
    original_due_on:row.due_on,match_received_at:null,match_evidence:null});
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
      const request=req.postDataJSON(), action=request?.action;
      if(action==='followup-revision') {
        mutations.push(request);
        assert.equal(request.original,row.id);
        assert.equal(request.revision,row.revision_id);
        if(request.accept) {
          row.due_on=row.revision_due_on;
          row.applied_revision_evidence=row.revision_evidence;
        }
        row.revision_id=null;
        return json(route,{saved:true});
      }
      assert.ok(action!=='mail-draft' && action!=='mail-send','Draft flow must not contact the mail provider.');
      if (action === 'status') return json(route,{accounts:showConnections?{microsoft:{connected:true,available:true,email:account,accountRef:'demo-account'},
        google:{available:true,connected:false},drive:{connected:true,available:true}}:{}});
      if (action === 'mail') return json(route,{rows:[{id:'mail-demo',subject:'Ein sehr langer Testbetreff ohne Zeilenumbruch: '+ 'abc'.repeat(32),
        sender:'Sara Beispiel',date:'2026-12-02T08:00:00Z',hasAttachments:true}],next:''});
      return json(route,action==='assistant-briefing'?{action:'briefing',text:'Übersicht',help:''}:{});
    }
    return json(route,[]);
  });

  const page=await context.newPage();
  await page.goto(base);
  await page.locator('#login-form [name=email]').fill(account);
  await page.locator('#login-form [name=password]').fill('fixture-only-password');
  await page.locator('#login-form [type=submit]').click();
  const openDecision=async()=>{
    await page.getByRole('button',{name:'Mehr',exact:true}).click();
    await page.locator('[data-view="Entscheidungen"]:visible').first().click();
  };
  return {page,mutations,row,openDecision};
}

test('an overdue mail commitment shows its evidence, opens a draft and needs an explicit status change', async t => {
  const {page,mutations,openDecision}=await fixture(t);
  await openDecision();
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


test('mobile connections, mail and health remain navigable without horizontal overflow', async t => {
  const {page}=await fixture(t,true);
  await page.setViewportSize({width:320,height:740});
  const open = async (name) => {
    await page.getByRole('button',{name:'Mehr',exact:true}).click();
    await page.locator('[data-view="' + name + '"]:visible').first().click();
  };
  const width = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth),320);
  await open('Verbindungen');
  await page.getByText('Mail und Kalender',{exact:true}).waitFor();
  await page.getByText('Dokumente und Gesundheitsdaten',{exact:true}).waitFor();
  const outlook = page.locator('.lc-service-card').filter({has:page.getByRole('heading',{name:'Outlook',exact:true})});
  await outlook.getByText('Verbunden',{exact:true}).waitFor();
  await outlook.getByText('Berechtigungen und Konto',{exact:true}).click();
  await outlook.getByRole('button',{name:'Trennen',exact:true}).waitFor();
  await width();
  await outlook.getByRole('button',{name:'Posteingang öffnen',exact:true}).click();
  await page.getByText('Sara Beispiel',{exact:true}).waitFor();
  await page.getByRole('searchbox',{name:'In Outlook suchen'}).waitFor();
  await width();
  await open('Gesundheitsdaten');
  await page.getByRole('group',{name:'Messwert'}).waitFor();
  await page.getByRole('combobox',{name:'Zeitraum'}).selectOption('30');
  await page.getByText('Keine Werte in diesem Zeitraum',{exact:true}).waitFor();
  await width();
});
test('a revised commitment shows both dates and sources before a single explicit LifeCase update',async t=>{
  const {page,mutations,row,openDecision}=await fixture(t,false,true);
  await openDecision();
  await page.getByText('Neue Frist prüfen',{exact:true}).waitFor();
  assert.equal(await page.getByText('Überfällig',{exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Nachfrage entwerfen'}).count(),0);
  await page.getByRole('button',{name:'Friständerung prüfen'}).click();
  const dialog=page.getByRole('dialog');
  await dialog.getByText(/Bisher: .*25/).waitFor();
  await dialog.getByText(/Vorgeschlagen: .*15/).waitFor();
  await dialog.getByText(/Korrektur: Ich sende Ihnen dieselben/).waitFor();
  await dialog.getByText(/Ich sende Ihnen die Unterlagen bis Mittwoch/).waitFor();
  assert.deepEqual(mutations,[]);
  await dialog.getByRole('button',{name:'Neue Frist übernehmen'}).click();
  await page.getByText('Bestätigte neue Frist',{exact:true}).waitFor();
  assert.equal(mutations.length,1);
  assert.equal(mutations[0].accept,true);
  assert.equal(row.status,'open');
  await page.getByRole('button',{name:'Nachfrage entwerfen'}).click();
  assert.match(await page.getByRole('dialog').getByLabel('Nachricht').inputValue(),/15\.01\.2027/);
});

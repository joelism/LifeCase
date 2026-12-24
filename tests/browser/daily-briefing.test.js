// Checks the actual mobile entry point with synthetic rows and intercepted requests only.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { chromium, webkit } from 'playwright';

const app='https://joelism.github.io/LifeCase/';
const account='briefing-demo@example.org', userId='10000000-0000-4000-8000-000000000001';
const day='2026-12-24', tomorrow='2026-12-25';
let browser;
before(async()=>{
  const engine=process.env.LIFECASE_TEST_ENGINE || 'chromium';
  browser=engine === 'webkit' ? await webkit.launch() : await chromium.launch({
    executablePath:process.env.LIFECASE_TEST_BROWSER || undefined, args:process.env.LIFECASE_TEST_BROWSER ? ['--disable-gpu'] : []});
});
after(async()=>{await browser?.close();});
const json=(route,obj,status=200)=>route.fulfill({status,headers:{'Content-Type':'application/json; charset=utf-8','Access-Control-Allow-Origin':new URL(app).origin,'Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET, POST, PATCH, OPTIONS'},body:JSON.stringify(obj)});
const mk=(n,title,fields,section='Kalender')=>({
  id:'20000000-0000-4000-8000-'+String(n).padStart(12,'0'), section, revision:1,
  fields:{title,kind:'Termin',status:'Offen',...fields}, created_at:'2026-12-01T08:00:00Z',
  updated_at:'2026-12-01T08:00:00Z', archived_at:null
});
const rows=[
  mk(1,'Kontrolltermin DEMO',{date:day,time:'15:00',endTime:'15:30'}),
  mk(2,'Schicht DEMO',{date:day,time:'13:00',endTime:'17:00',kind:'Schicht'}),
  mk(3,'Formular DEMO',{date:'2026-12-23',kind:'Aufgabe'}),
  mk(4,'Abgabe DEMO',{date:day,time:'16:00',kind:'Frist'}),
  mk(5,'Ohne Datum DEMO',{date:'',kind:'Aufgabe'}),
  mk(6,'Dokument DEMO',{validUntil:'2026-12-23'},'Rezepte'),
  mk(7,'Morgen DEMO',{date:tomorrow,time:'08:30',kind:'Schicht',endTime:'12:30'}),
];
async function fixture(t, partial=false, autoMail=false) {
  const context=await browser.newContext({viewport:{width:390,height:844},timezoneId:'Europe/Zurich',serviceWorkers:'block'});
  t.after(()=>context.close());
  const AI=[],errors=[],writes=[],reviewRequests=[];
  const autoKey='mail:microsoft:'+'a'.repeat(64)+':2027-02-25:14:00';
  const manualKey='mail:microsoft:'+'b'.repeat(64)+':2027-02-25:15:00';
  const fixtureRows=autoMail?[...rows,
    {...mk(8,'Automatischer Termin DEMO',{date:'2027-02-25',time:'14:00',intakeKey:autoKey,intakeSource:'microsoft'}),created_at:'2026-12-24T08:00:00Z'},
    {...mk(9,'Manuell bestätigter Termin DEMO',{date:'2027-02-25',time:'15:00',intakeKey:manualKey,intakeSource:'microsoft'}),created_at:'2026-12-24T08:10:00Z'}
  ]:rows;
  const user={id:userId,email:account,role:'authenticated',aud:'authenticated',user_metadata:{},app_metadata:{}};
  const payload=Buffer.from(JSON.stringify({sub:userId,aal:'aal2',exp:Math.round(Date.now()/1000)+3600})).toString('base64url');
  const session={access_token:'eyJhbGciOiJub25lIn0.'+payload+'.fixture',refresh_token:'fixture-refresh',
    token_type:'bearer',expires_in:3600,user};
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if (req.method()==='OPTIONS') return route.fulfill({status:204,headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':req.headers()['access-control-request-headers'] || '*','Access-Control-Allow-Methods':'GET, POST, PATCH, OPTIONS'}});
    if (url.origin===new URL(app).origin) {
      const name=url.pathname.replace(/^\/LifeCase\/?/,'') || 'index.html';
      if (!/^(index\.html|app\.js|styles\.css|icon-\d+\.png|manifest\.webmanifest|site-assets\/[\w.-]+)$/.test(name)) return route.abort();
      const contentType={'.js':'text/javascript','.css':'text/css','.html':'text/html','.png':'image/png','.webmanifest':'application/manifest+json'}[extname(name)];
      return route.fulfill({body:await readFile(resolve('dist',name)),contentType});
    }
    if (url.hostname!=='gmulchykvjxkbpcfnspg.supabase.co') return route.abort();
    if (url.pathname==='/auth/v1/token') return json(route,session);
    if (url.pathname==='/auth/v1/user') return json(route,user);
    if (url.pathname==='/rest/v1/lifecase_records') {
      if (req.method()!=='GET') { writes.push(req.method()); return json(route,[],400); }
      const id=url.searchParams.get('id');
      return json(route,id?fixtureRows.find(row=>'eq.'+row.id===id):fixtureRows);
    }
    if (url.pathname.endsWith('/lifecase_appointment_suggestions') && url.searchParams.has('intake_key')) {
      reviewRequests.push(url.searchParams.get('intake_key'));
      assert.equal(url.searchParams.get('select'),'intake_key');
      assert.match(url.searchParams.get('intake_key'),/mail:microsoft/);
      return json(route,autoMail?[{intake_key:manualKey}]:[]);
    }
    if (url.pathname.endsWith('/lifecase_appointment_suggestions')) return json(route,[{
      id:'40000000-0000-4000-8000-000000000001',provider:'microsoft',intake_key:'briefing-fixture',
      details:{title:'Vorschlag DEMO',date:day,time:'16:00',reason:'Zeitänderung prüfen',evidence:'Testbeleg'}
    }]);
    if (url.pathname.startsWith('/rest/v1/')) return json(route,[]);
    if (url.pathname.endsWith('/lifecase-connect')) {
      const p=req.postDataJSON();
      switch(p.action) {
        case 'status': return json(route,{accounts:{microsoft:{connected:true,available:true,email:account,accountRef:'demo'}},callback:''});
        case 'calendar': return partial ? json(route,{problem:'Synthetischer Kalenderfehler'},503) : json(route,{events:[
          {provider:'microsoft',id:'external-demo',date:day,endDate:day,time:'14:00',endTime:'14:30',timeEndDate:day,title:'Outlook DEMO'}
        ]});
        case 'assistant-status': return json(route,{available:true});
        case 'assistant-briefing': AI.push(p); return json(route,{action:'briefing',text:'Dein Überblick.',help:''});
        default: return json(route,{});
      }
    }
    return route.abort();
  });
  const page=await context.newPage();
  page.setDefaultTimeout(8000);
  await page.clock.setFixedTime(new Date('2026-12-24T11:30:00Z'));
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(app);
  await page.locator('#login-form [name=email]').fill(account);
  await page.locator('#login-form [name=password]').fill('fixture-only-password');
  await page.locator('#login-form [type=submit]').click();
  return {page,AI,errors,writes,reviewRequests};
}

test('mobile home shows actionable day priorities instantly; the full briefing links to saved records and sends only aggregate facts to on-demand AI',async t=>{
  const {page,AI,errors,writes}=await fixture(t);
  const home=page.locator('.home-brief');
  await home.getByText(/Nächster Termin: 14:00–14:30 Uhr · Outlook DEMO/).waitFor();
  await home.getByText(/Arbeit: 13:00–17:00 Uhr · Schicht DEMO/).waitFor();
  await home.getByText(/Priorität: Überfällig.*Formular DEMO/).waitFor();
  await home.getByText(/Dokument: Abgelaufen.*Dokument DEMO/).waitFor();
  await home.getByText(/Morgen: 08:30–12:30 Uhr · Morgen DEMO/).waitFor();
  assert.equal(await home.getByRole('button',{name:'1 Terminvorschlag prüfen',exact:true}).count(),1);
  assert.equal(AI.length,0);
  await home.getByRole('button',{name:'Tagesbrief öffnen',exact:true}).click();
  await page.getByRole('heading',{name:'Tagesbrief',level:1}).waitFor();
  const full=page.locator('.daily-briefing');
  await full.getByRole('button',{name:'Outlook DEMO',exact:true}).waitFor();
  await full.getByRole('button',{name:'Abgabe DEMO',exact:true}).waitFor();
  await full.getByRole('button',{name:'Terminvorschläge prüfen',exact:true}).first().waitFor();
  await full.getByText('Dein Überblick.',{exact:true}).waitFor();
  assert.ok(AI.length>=1);
  assert.doesNotMatch(JSON.stringify(AI),/DEMO|external-demo|20000000-0000/);
  await full.getByRole('button',{name:'Formular DEMO',exact:true}).click();
  await page.getByRole('dialog').getByText('Formular DEMO',{exact:true}).first().waitFor();
  assert.deepEqual(writes,[]);
  assert.deepEqual(errors,[]);
});

test('mobile partial calendar shows known local appointment without asserting completeness or sending an AI summary', async t=>{
  const {page,AI,errors,writes}=await fixture(t,true);
  const home=page.locator('.home-brief');
  await home.getByText(/Nächster Termin: 15:00–15:30 Uhr · Kontrolltermin DEMO/).waitFor();
  await home.getByText(/noch nicht vollständig geladen/).waitFor();
  await home.getByRole('button',{name:'Tagesbrief öffnen',exact:true}).click();
  const full=page.locator('.daily-briefing');
  await full.getByText(/nur bekannte Einträge/).waitFor();
  await full.getByRole('button',{name:'Kontrolltermin DEMO',exact:true}).waitFor();
  assert.deepEqual(AI,[]);
  assert.deepEqual(writes,[]);
  assert.deepEqual(errors,[]);
});

test('mobile Home and full Tagesbrief announce actual automatically imported mail appointments without marking a manually accepted one',async t=>{
  const {page,AI,writes,reviewRequests}=await fixture(t,false,true);
  const home=page.locator('.home-brief');
  await home.getByText(/1 Termin automatisch eingetragen: Automatischer Termin DEMO/).waitFor();
  assert.equal(await home.getByText(/Manuell bestätigter Termin DEMO/).count(),0);
  assert.ok(reviewRequests.length>0);
  await home.getByRole('button',{name:'Tagesbrief öffnen',exact:true}).click();
  const section=page.locator('.daily-briefing .briefing-auto-mail');
  await section.getByText('Automatisch eingetragen (letzte 24 Std.)').waitFor();
  await section.getByText('Automatischer Termin DEMO').waitFor();
  assert.equal(await section.getByText('Manuell bestätigter Termin DEMO').count(),0);
  await section.getByText('Automatischer Termin DEMO').click();
  await page.getByRole('dialog').getByText('Automatischer Termin DEMO',{exact:true}).first().waitFor();
  assert.deepEqual(writes,[]);
  assert.doesNotMatch(JSON.stringify(AI),/Automatischer Termin DEMO|Manuell bestätigter Termin DEMO|mail:microsoft/);
});

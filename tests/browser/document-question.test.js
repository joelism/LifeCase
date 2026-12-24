// Isolated synthetic browser fixture: no real LifeCase, mail, Drive, or model requests.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { jsPDF } from 'jspdf';
import { chromium, webkit } from 'playwright';

const app='https://joelism.github.io/LifeCase/';
const id='10000000-0000-4000-8000-000000000001';
const caseId='20000000-0000-4000-8000-000000000001';
const user={id,email:'demo@example.org',aud:'authenticated',role:'authenticated',user_metadata:{},app_metadata:{}};
const encoded=Buffer.from(JSON.stringify({sub:id,aal:'aal2',exp:Math.round(Date.now()/1000)+3600})).toString('base64url');
const login={access_token:'eyJhbGciOiJub25lIn0.'+encoded+'.fixture',refresh_token:'demo',token_type:'bearer',expires_in:3600,user};
const row=(id,section,title,fields)=>({id,section,fields:{title,...fields},archived_at:null,revision:1,created_at:'2026-12-02T06:00:00Z'});
const rows=[
  row(caseId,'Fälle','Ausbildung',{}),
  row('20000000-0000-4000-8000-000000000004','Einkaufen','Wochenliste',{items:[{id:'milk',name:'Milch',quantity:'2 l',done:false}]}),
  row('20000000-0000-4000-8000-000000000005','Einkaufen','Apotheke',{items:[{id:'cream',name:'Creme',quantity:'1',done:true}]}),
  row('20000000-0000-4000-8000-000000000002','Chronik','Standortnotiz',{caseIds:[caseId],notes:'Reiche die unterschriebene Kopie bis 15.12.2026 ein.'}),
  row('20000000-0000-4000-8000-000000000003','Chronik','Unbeteiligte Notiz',{notes:'Reiche stattdessen das falsche Formular ein.'})
];
const pdf=new jsPDF();
pdf.text('Bitte reichen Sie das unterschriebene Formular ein.',20,20);
const pdfBytes=Buffer.from(pdf.output('arraybuffer'));
const headers={'Access-Control-Allow-Origin':new URL(app).origin,'Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET,POST,PATCH,OPTIONS'};
const json=(route,obj,status=200)=>route.fulfill({status,headers,contentType:'application/json',body:JSON.stringify(obj)});

let browser;
before(async()=>{
  browser=process.env.LIFECASE_TEST_ENGINE==='webkit'?await webkit.launch():
    await chromium.launch({executablePath:process.env.LIFECASE_TEST_BROWSER||undefined,
      args:process.env.LIFECASE_TEST_BROWSER?['--disable-gpu']:[]});
});
after(async()=>await browser?.close());

async function fixture(t,drive=false,external=false) {
  const context=await browser.newContext({viewport:{width:390,height:844},timezoneId:'Europe/Zurich',serviceWorkers:'block'});
  t.after(()=>context.close());
  const calls=[];
  await context.route('**/*',async route=>{
    const req=route.request(), u=new URL(req.url());
    if (req.method()==='OPTIONS') return route.fulfill({status:204,headers});
    if (u.origin===new URL(app).origin) {
      const path=u.pathname.replace(/^\/LifeCase\/?/,'')||'index.html';
      if (!/^(index\.html|app\.js|styles\.css|icon-\d+\.png|manifest\.webmanifest|site-assets\/[\w.-]+)$/.test(path)) return route.abort();
      const types={'.js':'text/javascript','.mjs':'text/javascript','.html':'text/html','.css':'text/css','.png':'image/png'};
      return route.fulfill({body:await readFile(resolve('dist',path)),contentType:types[extname(path)]});
    }
    if (u.hostname!=='gmulchykvjxkbpcfnspg.supabase.co') return route.abort();
    if(u.pathname==='/auth/v1/token') return json(route,login);
    if(u.pathname==='/auth/v1/user') return json(route,user);
    if(u.pathname==='/rest/v1/lifecase_records') return json(route,rows);
    if(u.pathname.startsWith('/rest/v1/')) return json(route,[]);
    if(!u.pathname.endsWith('/lifecase-connect')) return route.abort();
    const request=req.postDataJSON(); calls.push(request);
    switch(request.action) {
      case 'status': return json(route,{accounts:{drive:{connected:drive,available:drive},...(external?{microsoft:{connected:true,available:true}}:{})}});
      case 'calendar': {const date=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Zurich',dateStyle:'short'}).format(new Date(Date.now()+86400000)); return json(route,{events:external?[{id:'outlook-test-event',provider:'microsoft',title:'Externe Besprechung DEMO',date,endDate:date,time:'14:00',endTime:'15:00',timeEndDate:date,busy:true}]:[]});}
      case 'assistant-status': return json(route,{available:false});
      case 'assistant-briefing': return json(route,{action:'briefing',text:'Fixture',help:''});
      case 'drive-list': return json(route,{rows:[{id:'synthetic_pdf_id',name:'Testbrief.pdf',mime:'application/pdf',size:pdfBytes.length,date:'2026-12-02',folder:false,canDownload:true}],next:''});
      case 'drive-file': return route.fulfill({headers,contentType:'application/pdf',body:pdfBytes});
      default: return json(route,{});
    }
  });
  const page=await context.newPage();
  page.setDefaultTimeout(9000);
  await page.goto(app);
  await page.locator('#login-form [name=email]').fill(user.email);
  await page.locator('#login-form [name=password]').fill('fixture-password');
  await page.locator('#login-form [type=submit]').click();
  await page.getByRole('button',{name:'Mehr',exact:true}).waitFor();
  const go=async name=>{
    await page.getByRole('button',{name:'Mehr',exact:true}).click();
    await page.locator('[data-view="'+name+'"]:visible').first().click();
  };
  const question=async text=>{
    await page.getByLabel('Deine Frage').fill(text);
    await page.getByRole('button',{name:'Quellen prüfen'}).click();
  };
  return {page,calls,go,question};
}

test('connected Drive reads one selected PDF only after review and links evidence to its source',async t=>{
  const f=await fixture(t,true);
  await f.go('Google Drive');
  await f.page.getByText('Testbrief.pdf').click();
  await f.page.getByRole('button',{name:'Frage zum Dokument'}).click();
  assert.equal(f.calls.filter(r=>r.action==='drive-file').length,0);
  await f.question('Was muss ich einreichen?');
  await f.page.getByText(/Bitte reichen Sie das unterschriebene Formular ein/).waitFor().catch(async e=>{throw Error(await f.page.locator('dialog').innerText(),{cause:e});});
  assert.deepEqual(f.calls.filter(r=>r.action==='drive-file').map(r=>r.id),['synthetic_pdf_id']);
  assert.equal(await f.page.getByRole('link',{name:'In Google Drive öffnen'}).getAttribute('href'),
    'https://drive.google.com/open?id=synthetic_pdf_id');
  assert.equal(f.calls.some(r=>r.action==='assistant-reading'),false);
});

test('local iOS-style PDF selection works without connected Google OAuth',async t=>{
  const f=await fixture(t,false);
  await f.go('Google Drive');
  await f.page.locator('#drive-local input[type=file]').setInputFiles({name:'Test.pdf',mimeType:'application/pdf',buffer:pdfBytes});
  await f.page.getByRole('button',{name:'Datei öffnen',exact:true}).click();
  await f.page.getByRole('button',{name:'Frage zum Dokument'}).click();
  await f.question('Was muss ich einreichen?');
  await f.page.getByText(/Bitte reichen Sie das unterschriebene Formular ein/).waitFor().catch(async e=>{throw Error(await f.page.locator('dialog').innerText(),{cause:e});});
  assert.equal(f.calls.some(r=>r.action==='drive-file'||r.action==='assistant-reading'),false);
});

test('the selected dossier quotes linked notes and nothing from unrelated records',async t=>{
  const f=await fixture(t,false);
  await f.go('Fälle');
  await f.page.getByText('Ausbildung',{exact:true}).click();
  await f.page.getByRole('button',{name:'Frage zu Unterlagen'}).click();
  await f.question('Was muss ich einreichen?');
  await f.page.getByText(/Reiche die unterschriebene Kopie/).waitFor();
  assert.equal(await f.page.getByText(/falsche Formular/).count(),0);
  await f.page.getByRole('button',{name:'Quelle öffnen'}).click();
  await f.page.getByRole('heading',{name:'Standortnotiz'}).waitFor();
});

test('the mobile document screens keep scan choices and the local Drive fallback discoverable',async t=>{
  const f=await fixture(t,false);
  await f.go('Scannen');
  await f.page.getByRole('heading',{name:'Was möchtest du erfassen?'}).waitFor();
  await f.page.getByRole('button',{name:'Dokument scannen',exact:true}).waitFor();
  await f.page.getByRole('button',{name:'Arbeitsplan hochladen',exact:true}).waitFor();
  await f.page.getByRole('heading',{name:'Letzte Scans'}).waitFor();
  await f.go('Google Drive');
  await f.page.getByRole('heading',{name:'Google Drive durchsuchen'}).waitFor();
  await f.page.getByText('Nicht eingerichtet',{exact:true}).waitFor();
  await f.page.getByLabel('Datei über «Dateien» wählen').waitFor();
  await f.page.getByRole('button',{name:'Datei öffnen',exact:true}).waitFor();
  assert.equal(await f.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
});


test('shopping keeps list switching, item entry and checked items obvious on mobile',async t=>{
  const f=await fixture(t,false);
  await f.go('Einkaufen');
  await f.page.getByRole('heading',{name:'Meine Listen'}).waitFor();
  await f.page.getByRole('heading',{name:'Wochenliste'}).waitFor();
  await f.page.getByRole('button',{name:'Milch abhaken'}).waitFor();
  await f.page.getByLabel('Artikel',{exact:true}).waitFor();
  await f.page.getByRole('button',{name:/Apotheke/}).click();
  await f.page.getByRole('heading',{name:'Apotheke'}).waitFor();
  await f.page.getByText('Alles auf dieser Liste ist abgehakt.').waitFor();
  await f.page.getByText('Abgehakt · 1').click();
  await f.page.getByRole('button',{name:'Creme wieder öffnen'}).waitFor();
});


test('an explicit dossier fact question opens the existing evidence chooser without a model and only selected linked evidence',async t=>{
  const f=await fixture(t,false);
  const page=f.page;
  await page.locator('[data-assistant]:visible').first().click();
  await page.getByRole('textbox',{name:'Deine Nachricht'}).fill('Was muss ich im Dossier Ausbildung einreichen?');
  await page.getByRole('button',{name:'Nachricht senden'}).click();
  await page.getByRole('heading',{name:'Frage zu Unterlagen',exact:true}).waitFor();
  assert.equal(await page.getByRole('dialog').getByText(/Unbeteiligte Notiz/).count(),0);
  await f.question('Was muss ich einreichen?');
  await page.getByText(/Reiche die unterschriebene Kopie/).waitFor();
  assert.equal(await page.getByText(/falsche Formular/).count(),0);
  assert.equal(f.calls.some(r=>r.action==='assistant'||r.action==='assistant-reading'||r.action==='drive-file'),false);
});

test('assistant offers an Outlook-only meeting and confirms the same external occurrence before opening preparation',async t=>{
  const f=await fixture(t,false,true);
  const page=f.page;
  await page.locator('[data-assistant]:visible').first().click();
  await page.getByRole('textbox',{name:'Deine Nachricht'}).fill('Was muss ich für die Externe Besprechung DEMO morgen vorbereiten?');
  await page.getByRole('button',{name:'Nachricht senden'}).click();
  const choice=page.getByRole('button',{name:/Vorbereiten · .*Externe Besprechung DEMO.*Outlook/});
  await choice.waitFor();
  const earlier=f.calls.filter(r=>r.action==='calendar').length;
  await choice.click();
  await page.getByRole('heading',{name:'Vorbereitung',exact:true}).waitFor();
  assert.equal(await page.getByRole('dialog').locator('[name=caseId]').inputValue(),'');
  assert.ok(f.calls.filter(r=>r.action==='calendar').length>earlier);
  assert.equal(f.calls.some(r=>r.action==='assistant'||r.action==='assistant-reading'||r.action==='drive-file'),false);
});

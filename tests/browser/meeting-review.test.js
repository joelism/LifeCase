// Exercise the shipped LifeCase page without touching a real account or project.
import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {extname,resolve} from 'node:path';
import {chromium,webkit} from 'playwright';

const app='https://joelism.github.io/LifeCase/';
const origin=new URL(app).origin;
const owner='10000000-0000-4000-8000-000000000001';
let browser;
before(async()=>{
  browser=process.env.LIFECASE_TEST_ENGINE==='webkit' ? await webkit.launch() : await chromium.launch({
    executablePath:process.env.LIFECASE_TEST_BROWSER || undefined,
    args:process.env.LIFECASE_TEST_BROWSER ? ['--disable-gpu'] : [] });
});
after(async()=>browser?.close());

test('opens a meeting’s linked dossier and writes protocol/tasks only after editable review',async t=>{
  const context=await browser.newContext({viewport:{width:390,height:844},timezoneId:'Europe/Zurich',serviceWorkers:'block'});
  t.after(()=>context.close());
  const day = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Zurich',dateStyle:'short'}).format(new Date());
  const mk=(tail,section,fields)=>({id:'20000000-0000-4000-8000-'+String(tail).padStart(12,'0'),section,revision:1,fields,created_at:day+'T08:00:00Z',archived_at:null});
  const dossier=mk(1,'Fälle',{title:'Dossier Ausbildung',status:'Offen',category:'Ausbildung',notes:'Neue Zielvereinbarung prüfen'});
  const event=mk(2,'Kalender',{title:'Standortgespräch Test',date:day,time:'15:00',kind:'Termin',status:'Offen',caseIds:[dossier.id]});
  const open=mk(3,'Kalender',{title:'Offene Kursfrage',date:day,kind:'Aufgabe',status:'Offen',caseIds:[dossier.id]});
  const file=mk(4,'Beweismittel',{title:'Unterlage zum Gespräch',caseIds:[dossier.id]});
  const pre=mk(5,'Gespräche',{title:'Vorherige Besprechung',date:'2025-02-01',status:'Durchgeführt',notes:'Gemeinsam Prioritäten festlegen',caseIds:[dossier.id]});
  const shift=mk(6,'Kalender',{title:'Filiale · Schicht',date:day,time:'07:30',endTime:'12:00',kind:'Schicht',status:'Offen'});
  const personal=mk(7,'Kalender',{title:'Privater Kontrolltermin',date:day,time:'17:30',kind:'Termin',status:'Offen'});
  const written=[];
  const rows=[dossier,event,open,file,pre,shift,personal];
  const user={id:owner,email:'test@example.org',role:'authenticated',aud:'authenticated',user_metadata:{}};
  const payload=Buffer.from(JSON.stringify({sub:owner,aal:'aal2',exp:Math.round(Date.now()/1000)+3600})).toString('base64url');
  const session={access_token:'eyJhbGciOiJub25lIn0.'+payload+'.fixture',refresh_token:'fixture-refresh',token_type:'bearer',expires_in:3600,user};
  const cors={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET, POST, PATCH, OPTIONS'};
  const json=(route,obj)=>route.fulfill({contentType:'application/json',headers:cors,body:JSON.stringify(obj)});
  await context.route('**/*',async route=>{
    const req=route.request();const url=new URL(req.url());
    if(req.method()==='OPTIONS') return route.fulfill({status:204,headers:cors});
    if(url.origin===origin){
      const name=url.pathname.replace(/^\/LifeCase\/?/,'') || 'index.html';
      if(!/^(?:index\.html|app\.js|styles\.css|icon-\d+\.png|manifest\.webmanifest|site-assets\/[\w.-]+)$/.test(name)) return route.abort();
      const mime={'.js':'text/javascript','.css':'text/css','.html':'text/html','.png':'image/png','.webmanifest':'application/manifest+json'};
      return route.fulfill({body:await readFile(resolve('dist',name)),contentType:mime[extname(name)]});
    }
    if(url.hostname!=='gmulchykvjxkbpcfnspg.supabase.co') return route.abort();
    if(url.pathname==='/auth/v1/token') return json(route,session);
    if(url.pathname==='/auth/v1/user') return json(route,user);
    if(url.pathname==='/rest/v1/lifecase_records'){
      if(req.method()==='POST'){
        const body=req.postDataJSON();const record={...mk(10+written.length,body.section,body.fields),...(body.id ? {id:body.id} : {})};
        rows.push(record);written.push(record);return json(route,record);
      }
      const id=url.searchParams.get('id')?.slice(3);
      return json(route,id ? rows.filter(row=>row.id===id) : rows);
    }
    if(url.pathname.startsWith('/rest/v1/')) return json(route,[]);
    if(url.pathname.endsWith('/lifecase-connect')){
      const {action}=req.postDataJSON();
      if(action==='status') return json(route,{accounts:{}});
      if(action==='calendar') return json(route,{events:[]});
      return json(route,{available:false});
    }
    return route.abort();
  });
  const page=await context.newPage();
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(app);
  await page.locator('#login-form [name=email]').fill(user.email);
  await page.locator('#login-form [name=password]').fill('fixture-only');
  await page.locator('#login-form [type=submit]').click();
  await page.locator('.bottom-nav [data-view="Meine Woche"]').click();
  const week=page.locator('.planner-page');
  await week.getByRole('navigation',{name:'Tage im Wochenblick'}).getByRole('button').first().waitFor();
  assert.equal(await week.locator('.planner-strip button').count(),7);
  assert.equal(await week.evaluate(el=>el.getBoundingClientRect().right<=window.innerWidth),true);
  await week.locator('[data-planner-filter="work"]').click();
  await week.getByText('Filiale · Schicht',{exact:true}).waitFor();
  await week.getByText('Standortgespräch Test',{exact:true}).waitFor();
  assert.equal(await week.getByText('Privater Kontrolltermin',{exact:true}).count(),0);
  await week.locator('[data-planner-filter="appointments"]').click();
  await week.getByText('Privater Kontrolltermin',{exact:true}).waitFor();
  assert.equal(await week.getByText('Filiale · Schicht',{exact:true}).count(),0);
  await week.locator('[data-planner-filter="tasks"]').click();
  await week.getByText('Offene Kursfrage',{exact:true}).waitFor();
  assert.equal(await week.getByText('Privater Kontrolltermin',{exact:true}).count(),0);
  await week.locator('[data-planner-filter="all"]').click();
  await week.locator('[data-planner-day="'+day+'"]').click();
  assert.equal(await week.locator('[data-planner-day="'+day+'"]').getAttribute('aria-pressed'),'true');
  await week.getByRole('button',{name:'Alle Tage',exact:true}).click();
  assert.equal(await week.locator('[data-planner-day="'+day+'"]').getAttribute('aria-pressed'),'false');
  await week.getByRole('button',{name:'Monatskalender',exact:true}).click();
  await page.locator('main').getByRole('heading',{name:'Kalender',exact:true}).waitFor();
  await page.locator('.bottom-nav [data-view="Meine Woche"]').click();
  await week.getByRole('button',{name:'Tagesbrief',exact:true}).click();
  await page.locator('main').getByRole('heading',{name:'Tagesbrief',exact:true}).waitFor();
  await page.locator('.bottom-nav [data-view="Meine Woche"]').click();
  await week.locator('[data-planner-prepare="'+event.id+'"]').click();
  const dialog=page.getByRole('dialog');
  await dialog.getByText('Letzter Stand im Dossier',{exact:true}).waitFor();
  await dialog.getByText(/Gemeinsam Prioritäten festlegen/).waitFor();
  await dialog.getByRole('button',{name:'Offene Kursfrage',exact:true}).waitFor();
  await dialog.getByRole('button',{name:'Unterlage zum Gespräch',exact:true}).waitFor();
  await dialog.getByRole('button',{name:'Gespräch nachbereiten',exact:true}).click();
  await dialog.getByRole('textbox',{name:'Notizen zum Gespräch',exact:false}).fill('Notizen: Abgleich gemacht\nVereinbarung: Neuer Termin folgt\nAufgaben:\n- Nora bestätigt den Termin bis 2031-12-10\n- Luca fragt die Ausbildungsleitung bis 2031-12-11\n- Ich schicke meinen Entwurf bis 2031-12-12\n- Ich muss die Liste nicht mehr schicken\n- Ich habe die Mail bereits geschickt');
  await dialog.getByRole('button',{name:'Entwurf erstellen',exact:true}).click();
  assert.deepEqual(written,[]);
  assert.equal(await dialog.locator('[name=meetingTaskDate]').nth(0).inputValue(),'2031-12-10');
  assert.equal(await dialog.locator('[name=meetingTaskDate]').nth(1).inputValue(),'2031-12-11');
  const selections=dialog.locator('[name=meetingTaskSelected]');
  assert.equal(await selections.count(),3);
  assert.equal(await selections.nth(0).isChecked(),false);
  assert.equal(await selections.nth(1).isChecked(),false);
  assert.equal(await selections.nth(2).isChecked(),true);
  await selections.nth(0).check();
  assert.equal(await selections.nth(0).isChecked(),true);
  await selections.nth(0).uncheck();
  await dialog.getByRole('button',{name:'Protokoll und Aufgaben speichern',exact:true}).click();
  await page.getByText(/Protokoll gespeichert/).waitFor();
  assert.equal(written.length,2);
  assert.equal(written[0].section,'Gespräche');
  assert.equal(written[0].fields.agreements,'Neuer Termin folgt');
  assert.deepEqual(written[0].fields.caseIds,[dossier.id]);
  assert.match(written[0].fields.notes,/Nora bestätigt den Termin bis 2031-12-10/);
  assert.match(written[0].fields.notes,/Luca fragt die Ausbildungsleitung bis 2031-12-11/);
  assert.match(written[0].fields.notes,/nicht mehr schicken/);
  assert.match(written[0].fields.notes,/bereits geschickt/);
  assert.equal(written[1].fields.date,'2031-12-12');
  assert.equal(written[1].fields.title,'Ich schicke meinen Entwurf bis 2031-12-12');
  assert.deepEqual(written[1].fields.relatedIds,[written[0].id]);
  assert.deepEqual(errors,[]);
});

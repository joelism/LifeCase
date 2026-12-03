// Test the actual Pages bundle and UI. All network requests are intercepted;
// the fixture cannot access a real identity, mailbox or LifeCase record.
import { after,before,test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve,extname } from 'node:path';
import { chromium,webkit } from 'playwright';

const app='https://joelism.github.io/LifeCase/';
const account='demo@example.org', userId='10000000-0000-4000-8000-000000000001';
let browser;
before(async()=>{
  const engine=process.env.LIFECASE_TEST_ENGINE || 'chromium';
  if (!['chromium','webkit'].includes(engine)) throw new Error('Unbekannter Testbrowser');
  browser=engine === 'webkit' ? await webkit.launch() : await chromium.launch({
    executablePath:process.env.LIFECASE_TEST_BROWSER || undefined, args:process.env.LIFECASE_TEST_BROWSER ? ['--disable-gpu'] : []});
});
after(async()=>{await browser?.close();});
const json=(route,obj,status=200)=>route.fulfill({status,headers:{'Content-Type':'application/json; charset=utf-8','Access-Control-Allow-Origin':new URL(app).origin,'Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET, POST, PATCH, OPTIONS'},body:JSON.stringify(obj)});
const baseRecord={id:'20000000-0000-4000-8000-000000000001',section:'Einkaufen',revision:1,fields:{title:'Haushalt',items:[]},
  created_at:'2026-11-28T08:00:00Z',updated_at:'2026-11-28T08:00:00Z',archived_at:null};
async function fixture(t,installed=false,agendaFixture=false,homeFixture=null) {
  const context=await browser.newContext({viewport:{width:390,height:844},timezoneId:'Europe/Zurich',serviceWorkers:'block'});
  t.after(()=>context.close());
  if (installed) await context.addInitScript(()=>{Object.defineProperty(navigator,'standalone',{value:true});});
  let allowed=false,ready=false,logins=0,refreshes=0,patches=0,confirmScope;
  let row=structuredClone(baseRecord);
  const calendarReads=[];
  let outlookTime='08:00', outlookUnavailable=homeFixture==='calendar-error';
  const writes=[],errors=[],calendarWrites=[],AI=[],briefingCalls=[],scanWrites=[],scanChanges=[];
  const day = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Zurich',dateStyle:'short'}).format(homeFixture ? new Date('2026-12-02T21:29:00Z') : new Date());
  const shift={...baseRecord,id:'30000000-0000-4000-8000-000000000001',section:'Kalender',
    fields:{ title:'Schicht Testfiliale', date:day, time:'10:30', endTime:'17:00', kind:'Schicht', status:'Offen' }};
  const tomorrowRows=homeFixture ? [
    {...shift,id:'30000000-0000-4000-8000-000000000002',fields:{...shift.fields,title:'Filiale Morgen',date:'2026-12-03',time:'10:30',endTime:'18:00'}},
    {...shift,id:'30000000-0000-4000-8000-000000000003',fields:{...shift.fields,title:'Über Arbeit sprechen',date:'2026-12-03',time:'15:00',endTime:'15:30',kind:'Termin'}},
  ].filter((_,i)=>i || homeFixture!=='no-shift') : [];
  const caseId='50000000-0000-4000-8000-000000000001';
  const cases=[
    {...baseRecord,id:caseId,section:'Fälle',fields:{title:'Ausbildung'}},
    {...baseRecord,id:'50000000-0000-4000-8000-000000000002',section:'Fälle',fields:{title:'Wohnen'}},
  ];
  const future = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Zurich',dateStyle:'short'})
    .format(new Date(Date.now()+3*86400000));
  let existingShift={...shift,fields:{...shift.fields,date:future,time:'09:00',endTime:agendaFixture==='split-shift' ? '12:00' : '18:00',
    notes:'Beibehaltene Notiz',caseIds:[caseId],relatedIds:['linked-original']}};
  const ordinary={...shift,id:'30000000-0000-4000-8000-000000000005',
    fields:{...shift.fields,kind:'Termin',date:future,title:'Termin am gleichen Tag',time:'15:00',endTime:'15:15'}};
  const shiftFixture=['shift-change','split-shift'].includes(agendaFixture);
  const suggested={id:'40000000-0000-4000-8000-000000000001',provider:'microsoft',intake_key:'fixture',
    details:{title:'Unbestätigtes Gespräch',date:day,time:agendaFixture==='typo'?'18:00':'15:00',endTime:'',reason:'Startzeit bitte prüfen',evidence:'Beispielbeleg: Für das Gespräch wäre 15 Uhr möglich.'}};
  const user={id:userId,email:account,role:'authenticated',aud:'authenticated',user_metadata:homeFixture === 'confirmed' ?
    {'lifecase_sleep_morning_2026-12-03':{date:'2026-12-03',wake:'07:30'}} : {},app_metadata:{}};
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
    if (url.hostname==='login.microsoftonline.com' && url.pathname==='/fixture') {
      return route.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><meta charset="utf-8"><a id="grant" href="'+app+'?lcWindow=1&amp;lcConnection=connected">Kontofreigabe bestätigen</a>'});
    }
    if (url.hostname!=='gmulchykvjxkbpcfnspg.supabase.co') return route.abort();
    if (url.pathname==='/auth/v1/token') {
      if (url.searchParams.get('grant_type')==='refresh_token') refreshes++; else logins++;
      return json(route,session);
    }
    if (url.pathname==='/auth/v1/user') return json(route,user);
    if (url.pathname==='/rest/v1/lifecase_records'){
      const single=url.searchParams.has('id');
      if ((agendaFixture==='scan'||shiftFixture) && req.method()==='POST') {
        const incoming=req.postDataJSON();
        const created={...baseRecord,...incoming,id:'60000000-0000-4000-8000-'+String(scanWrites.length+1).padStart(12,'0')};
        scanWrites.push(created);
        return json(route,created);
      }
      if (req.method()==='PATCH' && shiftFixture) {
        const incoming=req.postDataJSON();
        assert.equal(url.searchParams.get('id'),'eq.'+existingShift.id);
        assert.equal(url.searchParams.get('revision'),'eq.'+existingShift.revision);
        existingShift={...existingShift,...incoming,revision:existingShift.revision+1};
        scanChanges.push(existingShift);
        return json(route,existingShift);
      }
      if (req.method()==='PATCH') {
        patches++;
        if (patches===1) {
          row={...row,revision:2,fields:{...row.fields,items:[{id:'other',name:'Eier',quantity:'',done:false}]}};
          return json(route,[]);
        }
        assert.equal(url.searchParams.get('revision'),'eq.2');
        row={...row,...req.postDataJSON(),revision:3};return json(route,[row]);
      }
      if (shiftFixture) return json(route,[row,existingShift,ordinary,...cases,...scanWrites]);
      return json(route,single?row:agendaFixture==='scan'?[row,...cases,...scanWrites]:agendaFixture?[row,shift,...tomorrowRows]:[row,...tomorrowRows]);
    }
    if (url.pathname.endsWith('/lifecase_appointment_suggestions') && agendaFixture) return json(route,agendaFixture==='multiple'?[suggested,{...suggested,id:'40000000-0000-4000-8000-000000000002',details:{...suggested.details,title:'Zweiter Vorschlag',time:'16:00'}}]:[suggested]);
    if (url.pathname.includes('/rpc/') && req.method()==='POST') calendarWrites.push(req.postDataJSON());
    if (url.pathname.startsWith('/rest/v1/')) return json(route,[]);
    if (url.pathname.endsWith('/lifecase-connect')){
      const p=req.postDataJSON();
      switch(p.action){
        case 'status': return json(route,{accounts:{microsoft:{connected:true,available:true,email:account,accountRef:'account',mailDrafts:allowed}},callback:''});
        case 'calendar': {
          calendarReads.push({from:p.from,through:p.through,provider:p.provider});
          if (outlookUnavailable) return json(route,{error:'fixture outage'},503);
          if (homeFixture==='calendar-availability') {
            const date='2026-12-03';
            const entries=[
              ['Frei vor der Schicht','09:50','10:25',false],
              ['Frei während der Schicht','11:00','11:30',false],
              ['Belegter Termin','09:45','10:20',true],
              ['Termin mit unbekanntem Status','11:40','12:00',undefined],
            ];
            return json(route,{events:entries.map(([title,time,endTime,busy],i)=>({
              id:'availability-'+i,provider:'microsoft',date,endDate:date,time,endTime,title,busy,
            }))});
          }
          if (['calendar-stale','calendar-error','briefing-cache'].includes(homeFixture)) return json(route,{events:[{
            id:'outlook-morning',provider:'microsoft',date:'2026-12-03',endDate:'2026-12-03',time:outlookTime,endTime:outlookTime.slice(0,2)+':45',title:'Outlook-Termin am Morgen',
          }]});
          return json(route,{events:agendaFixture?[{id:'outlook-appointment',provider:'microsoft',date:day,endDate:day,time:'09:00',endTime:'09:30',title:'Bestätigter Termin'}]:[]});
        }
        case 'assistant-status': return json(route,{available:true});
        case 'assistant-briefing': briefingCalls.push(p); return json(route,{action:'briefing',
          text:homeFixture==='briefing-cache' ? 'Erster Eintrag: '+p.briefing.days[1].firstTime : 'Dein Überblick.',help:''});
        case 'mail': return json(route,{rows:[],next:''});
        case 'assistant': {
          AI.push(p.messages);
          if (agendaFixture) return json(route,{action:'agenda',date:day});
          if (p.messages.at(-1).content.includes('Freitag oder Montag')) {
            return json(route,{action:'appointment',fields:{title:'Kontrolltermin',date:'2027-01-01',time:'14:30'}});
          }
          const shopping=p.messages.at(-1).content.includes('Milch');
          return json(route,{action:'workspace',operation:shopping?'shopping_add':'mail_draft',section:'',query:'',position:0,provider:'',from:'',through:'',
            pairs:shopping?[{key:'Milch',value:'2 Liter'},{key:'Brot',value:''}]:[{key:'to',value:'person@example.org'},{key:'subject',value:'Einladung'},{key:'body',value:'Danke für die Einladung.'}]});
        }
        case 'start-mail-drafts': confirmScope=p;ready=true;return json(route,{url:'https://login.microsoftonline.com/fixture'});
        case 'mail-draft': writes.push(p);return json(route,{saved:allowed});
        default: return json(route,{});
      }
    }
    return route.abort();
  });
  const page=await context.newPage();page.setDefaultTimeout(8000);
  if (homeFixture) await page.clock.setFixedTime(new Date('2026-12-02T21:29:00Z'));
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(app);await page.locator('#login-form [name=email]').fill(account);
  await page.locator('#login-form [name=password]').fill('fixture-only-password');
  await page.locator('#login-form [type=submit]').click();
  await page.locator('[data-assistant]:visible').first().waitFor();
  const ask=async text=>{
    await page.locator('[data-assistant]:visible').first().click();
    await page.getByText('OpenAI verarbeitet deine Chatnachricht',{exact:false}).waitFor();
    await page.getByRole('textbox',{name:'Deine Nachricht'}).fill(text);
    await page.getByRole('button',{name:'Nachricht senden'}).click();
  };
  return {page,context,writes,errors,calendarWrites,calendarReads,AI,
    setOutlook:(time,unavailable=false)=>{outlookTime=time;outlookUnavailable=unavailable;},briefingCalls,scanWrites,scanChanges,caseId,future,ask,
    moveExistingShift: time => { existingShift={...existingShift,revision:existingShift.revision+1,fields:{...existingShift.fields,time}}; },get row(){return row;},get logins(){return logins;},get refreshes(){return refreshes;},get patches(){return patches;},
    grant:()=>{assert.equal(ready,true);assert.equal(confirmScope.separateWindow,true);allowed=true;}};
}
test('shared iPhone-sized browser tab keeps its draft and login through provider consent',async t=>{
  const f=await fixture(t);
  await f.ask('Schreib mir eine E-Mail.');
  const form=f.page.locator('dialog form');
  await form.locator('[name=body]').fill('Mein korrigierter Text bleibt erhalten.');
  const newTab=f.context.waitForEvent('page');
  await f.page.getByRole('button',{name:'Entwürfe erlauben'}).click();
  const provider=await newTab;
  const allow=provider.locator('#grant');
  await allow.waitFor(); f.grant(); await allow.click();
  await f.page.bringToFront();
  const save=f.page.getByRole('button',{name:'Im Postfach speichern'});
  await save.waitFor();await save.click();
  await f.page.getByText('Der Entwurf ist in Outlook',{exact:false}).waitFor();
  assert.equal(f.logins,1);assert.equal(f.writes.length,1);
  assert.equal(f.writes[0].body,'Mein korrigierter Text bleibt erhalten.');assert.equal(f.writes[0].to,'person@example.org');assert.deepEqual(f.errors,[]);
});

test('installed-mode reload renews an expired session and simultaneous shopping changes survive retry',async t=>{
  const f=await fixture(t,true);
  await f.page.evaluate(()=>{
    const key='lifecase-auth-v1';
    const stored=JSON.parse(localStorage.getItem(key));
    stored.expires_at=Math.floor(Date.now()/1000)-300;
    localStorage.setItem(key,JSON.stringify(stored));
  });
  await f.page.reload();await f.page.locator('[data-assistant]:visible').first().waitFor();
  assert.equal(f.logins,1);assert.ok(f.refreshes>=1);
  await f.ask('Setze Milch und Brot auf meine Einkaufsliste.');
  await f.page.getByText('auf der Liste.',{exact:false}).waitFor();
  assert.equal(f.patches,2);assert.deepEqual(f.row.fields.items.map(i=>i.name),['Eier','Milch','Brot']);
  await f.page.locator('dialog [data-close]').first().click();
  await f.page.getByRole('button',{name:'Mehr',exact:true}).click();
  await f.page.getByRole('navigation',{name:'Hauptnavigation'}).getByRole('button',{name:'Einkaufen',exact:true}).click();
  await f.page.getByText('2 Liter',{exact:true}).waitFor();
  assert.deepEqual(f.errors,[]);
});

test('an ambiguous appointment makes the bundled app ask instead of saving the model guess',async t=>{
  const f=await fixture(t);
  await f.ask('Ich habe Freitag oder Montag um 14:30 einen Kontrolltermin.');
  await f.page.getByText(/An welchem der beiden Tage ist der Termin/).waitFor();
  assert.deepEqual(f.calendarWrites,[]);
  assert.deepEqual(f.errors,[]);
});

test('the app asks about an unresolved mail proposal and separates it from the daily agenda', async t => {
  const f=await fixture(t,false,true);
  await f.page.locator('[data-assistant]:visible').first().click();
  await f.page.getByText('Ein Mailtermin braucht deine Prüfung:').waitFor();
  await f.page.getByText(/Stimmt die vorgeschlagene Startzeit von 15:00 Uhr/).waitFor();
  const ask = async text => {
    await f.page.getByRole('textbox',{name:'Deine Nachricht'}).fill(text);
    await f.page.getByRole('button',{name:'Nachricht senden'}).click();
  };
  await ask('Was steht heute an?');
  await f.page.getByText('Noch nicht im Kalender:').waitFor();
  await f.page.getByText(/10:30 bis 17:00 · Schicht Testfiliale/).waitFor();
  await f.page.getByText(/09:00 bis 09:30 · Bestätigter Termin \(Outlook-Kalender\)/).waitFor();
  await f.page.getByText(/Mögliche Überschneidung/).waitFor();
  await ask('Zeig mir den Tag noch einmal.');
  await f.page.getByText('Noch nicht im Kalender:').waitFor();
  assert.equal(f.AI.length,2);
  assert.doesNotMatch(JSON.stringify(f.AI),/Unbestätigtes Gespräch|Schicht Testfiliale|Bestätigter Termin/);
  await f.page.getByRole('button',{name:'Vorschlag und Quelle prüfen'}).click();
  await f.page.getByText(/Beispielbeleg: Für das Gespräch/).waitFor();
  assert.deepEqual(f.calendarWrites,[]);
  assert.deepEqual(f.errors,[]);
});

test('a typed answer opens the original mail proposal with a correction but does not save it', async t => {
  const f=await fixture(t,false,true);
  await f.page.locator('[data-assistant]:visible').first().click();
  await f.page.getByText('Ein Mailtermin braucht deine Prüfung:').waitFor();
  await f.page.getByRole('textbox',{name:'Deine Nachricht'}).fill('Nein, um 14:30');
  await f.page.getByRole('button',{name:'Nachricht senden'}).click();
  await f.page.getByText(/Beispielbeleg: Für das Gespräch/).waitFor();
  assert.equal(await f.page.locator('input[name=time]').inputValue(),'14:30');
  assert.equal(await f.page.locator('input[name=endTime]').inputValue(),'');
  assert.deepEqual(f.AI,[]);
  assert.deepEqual(f.calendarWrites,[]);
});

test('short replies with multiple pending proposals ask which one and never choose silently', async t => {
  const f=await fixture(t,false,'multiple');
  await f.page.locator('[data-assistant]:visible').first().click();
  await f.page.getByText('Ein Mailtermin braucht deine Prüfung:').waitFor();
  await f.page.getByRole('textbox',{name:'Deine Nachricht'}).fill('Ja');
  await f.page.getByRole('button',{name:'Nachricht senden'}).click();
  await f.page.getByText(/Welchen Mailtermin meinst du/).waitFor();
  await f.page.getByText(/Zweiter Vorschlag/).waitFor();
  assert.deepEqual(f.AI,[]);
  assert.deepEqual(f.calendarWrites,[]);
});

async function documentScan(f,text) {
  await f.page.getByRole('button',{name:'Mehr',exact:true}).click();
  await f.page.locator('[data-view="Scannen"]:visible').first().click();
  await f.page.getByRole('button',{name:'Dokument scannen'}).click();
  await f.page.getByLabel('Text einfügen').fill(text);
  await f.page.getByRole('button',{name:'Texterkennung starten'}).click();
}

test('a letter proposes its evidenced deadline and dossier, with no write before review', async t => {
  const f=await fixture(t,false,'scan');
  await documentScan(f,'Ausbildung\nBitte Unterlagen spätestens am '+f.future+' einreichen.');
  await f.page.getByText('Vorgeschlagenes Dossier prüfen').waitFor();
  assert.equal(await f.page.locator('select[name=caseId]').inputValue(),f.caseId);
  assert.equal(await f.page.getByLabel('Fristdatum').inputValue(),f.future);
  await f.page.getByText(/Bitte Unterlagen spätestens am/).waitFor();
  assert.deepEqual(f.scanWrites,[]);
  await f.page.getByRole('button',{name:'In LifeCase speichern'}).click();
  await f.page.getByText('Ein Eintrag wurde im Kalender gespeichert.').waitFor();
  assert.equal(f.scanWrites.length,1);
  assert.deepEqual(f.scanWrites[0].fields.caseIds,[f.caseId]);
  assert.equal(f.scanWrites[0].fields.kind,'Frist');
  assert.match(f.scanWrites[0].fields.notes,/Bitte Unterlagen/);
});

test('the generic scan imports clearly recognised own shifts without entering the dossier flow', async t => {
  const f=await fixture(t,false,'scan');
  await documentScan(f,'Mein Arbeitsplan\n'+f.future+' 10:30–18:00');
  await f.page.getByText('Ein Eintrag wurde im Kalender gespeichert.').waitFor();
  assert.equal(await f.page.locator('select[name=caseId]').count(),0);
  assert.equal(f.scanWrites.length,1);
  assert.deepEqual([f.scanWrites[0].fields.kind,f.scanWrites[0].fields.time,f.scanWrites[0].fields.intakeSource],['Schicht','10:30','Arbeitsplan']);
  assert.equal(f.scanWrites[0].fields.caseIds,undefined);
});

test('a relative deadline and two possible dossiers remain unanswered until the user chooses', async t => {
  const f=await fixture(t,false,'scan');
  await documentScan(f,'Ausbildung und Wohnen\nBitte reichen Sie das Schreiben innert 10 Tagen ab Erhalt ein.');
  await f.page.getByText(/Welches Dossier passt zu diesem Dokument/).waitFor();
  await f.page.getByText(/Welches Datum gilt/).waitFor();
  assert.equal(await f.page.locator('select[name=caseId]').inputValue(),'');
  assert.equal(await f.page.getByLabel('Fristdatum').inputValue(),'');
  assert.deepEqual(f.scanWrites,[]);
});

test('the exact natural correction from an iPhone chat opens the right mail draft', async t => {
  const f=await fixture(t,false,'typo');
  await f.page.locator('[data-assistant]:visible').first().click();
  await f.page.getByText(/Startzeit von 18:00 Uhr/).waitFor();
  await f.page.getByRole('textbox',{name:'Deine Nachricht'}).fill('nein der termin ist un 15 Uhr');
  await f.page.getByRole('button',{name:'Nachricht senden'}).click();
  await f.page.getByText(/Beispielbeleg: Für das Gespräch/).waitFor();
  assert.equal(await f.page.locator('input[name=time]').inputValue(),'15:00');
  assert.deepEqual(f.AI,[]);
  assert.deepEqual(f.calendarWrites,[]);
});

test('new layout gives iPhone-sized screens direct everyday actions and a keyboard-safe More menu', async t => {
  const f = await fixture(t, false, true);
  const {page} = f;
  const mobile = page.getByRole('navigation', {name:'Mobile Navigation'});
  await page.getByText('Schicht Testfiliale', {exact:true}).waitFor();
  await page.getByRole('heading', {name:'Tagesplan', exact:true}).waitFor();
  assert.equal(await mobile.locator('[aria-current=page]').innerText(), 'Home');
  assert.equal(await mobile.locator('button').nth(2).getAttribute('data-view'), 'Übersicht');
  assert.equal(await mobile.getByRole('button',{name:'Scannen',exact:true}).count(),1);
  assert.equal(await mobile.getByRole('button',{name:/Chat mit LifeCase/}).count(),1);
  assert.equal(await page.locator('main .focus-agenda').count(), 1);
  const welcome = page.locator('.focus-heading');
  assert.equal(await welcome.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(20, 40, 78)');
  assert.ok((await welcome.boundingBox()).height < 155, 'welcome stays compact on the iPhone viewport');
  assert.equal(await page.locator('.focus-entry').count(), 2);
  assert.equal(await page.locator('.focus-entry').first().getByText('09:00',{exact:true}).count(),1);
  await page.getByRole('button',{name:'1 Terminvorschlag prüfen',exact:true}).waitFor();
  assert.equal(f.briefingCalls.length,0);
  await page.getByRole('button',{name:'Erfassen',exact:true}).click();
  const quick = page.getByRole('dialog');
  await quick.getByRole('button',{name:'Dokument scannen',exact:true}).waitFor();
  assert.equal(await quick.locator('details').evaluate(x=>x.open),false);
  await quick.getByRole('button',{name:'Aufgabe',exact:true}).click();
  assert.equal(await quick.locator('select[name=kind]').inputValue(),'Aufgabe');
  await quick.locator('[data-close]').first().click();
  await mobile.getByRole('button',{name:'Scannen',exact:true}).click();
  await page.getByRole('heading',{name:'Scannen',exact:true,level:1}).waitFor();
  await mobile.getByRole('button',{name:'Plan',exact:true}).click();
  await page.getByRole('button',{name:'Tagesbrief',exact:true}).click();
  await page.getByRole('heading',{name:'Tagesbrief',exact:true,level:1}).waitFor();
  await page.getByText('Dein Überblick.',{exact:true}).waitFor();
  assert.ok(f.briefingCalls.length >= 1);
  await mobile.getByRole('button',{name:'Mehr',exact:true}).click();
  await page.getByRole('navigation',{name:'Hauptnavigation'}).getByRole('button',{name:'Dokumente',exact:true}).click();
  await page.getByRole('heading', {name:'Dokumente',exact:true}).waitFor();
  await page.getByRole('button', {name:'Google Drive',exact:true}).click();
  await page.getByRole('heading', {name:'Google Drive',exact:true,level:1}).waitFor();
  await mobile.getByRole('button',{name:'Mehr',exact:true}).click();
  await page.getByRole('navigation',{name:'Hauptnavigation'}).getByRole('button',{name:'Dossiers',exact:true}).click();
  await page.getByRole('heading', {name:'Dossiers',exact:true,level:1}).waitFor();
  const more = mobile.getByRole('button',{name:'Mehr'});
  await more.click();
  const nav = page.getByRole('navigation', {name:'Hauptnavigation'});
  await nav.waitFor();
  assert.equal(await page.locator('.workspace').evaluate(el=>el.inert),true);
  assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('aria-label')),'Navigation schliessen');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(()=>document.activeElement.closest('#workspace-menu') !== null),true);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.workspace').evaluate(el=>el.inert),false);
  assert.equal(await more.evaluate(el=>el===document.activeElement),true);
  for (const width of [320,390,768,1024,1440]) {
    await page.setViewportSize({width,height:844});
    await page.locator('[data-view="Übersicht"]:visible').first().click();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),true, 'horizontal overflow at '+width+'px');
  }
  assert.equal(await page.locator('.menu-close').isVisible(),false);
  await page.getByRole('button',{name:/^LifeCase-Assistent/}).click();
  await page.getByRole('textbox',{name:'Deine Nachricht'}).waitFor();
  assert.deepEqual(f.errors,[]);
});

test('captures the finished light and dark interface with synthetic records', {skip:!process.env.LIFECASE_QA_DIR}, async t => {
  const {page} = await fixture(t, false, true, 'confirmed');
  await page.getByText('Schicht Testfiliale', {exact:true}).waitFor();
  await page.getByRole('heading',{name:/Schlafenszeit/}).waitFor();
  await page.screenshot({path:process.env.LIFECASE_QA_DIR+'/lifecase-iphone.png'});
  await page.setViewportSize({width:1440,height:950});
  await page.screenshot({path:process.env.LIFECASE_QA_DIR+'/lifecase-desktop.png'});
  await page.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});
  await page.locator('html[data-theme=dark]').waitFor();
  await page.screenshot({path:process.env.LIFECASE_QA_DIR+'/lifecase-desktop-dark.png',animations:'disabled'});
  const action = page.locator('.focus-agenda');
  assert.equal(await action.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(18, 29, 49)');
});


test('22:29 Zurich: confirmed bedtime and tomorrow work are visible directly on Home', async t => {
  const f = await fixture(t, false, true, 'confirmed');
  const {page} = f;
  await page.getByRole('heading',{name:'Schlafenszeit 23:30 Uhr',exact:true}).waitFor();
  await page.getByRole('heading',{name:'Deine Arbeitsschicht',exact:true}).waitFor();
  const work = page.locator('.home-tomorrow');
  await work.getByText('10:30–18:00',{exact:true}).waitFor();
  assert.match(await work.innerText(),/Filiale Morgen/);
  assert.doesNotMatch(await work.innerText(),/Über Arbeit sprechen/);
  await work.getByRole('button',{name:'Morgen im Kalender öffnen'}).click();
  await page.getByRole('heading',{name:'Kalender',exact:true,level:1}).waitFor();
  assert.equal(await page.locator('.day[aria-pressed=true]').getAttribute('data-day'),'2026-12-03');
  await page.getByText('Über Arbeit sprechen',{exact:true}).waitFor();
  await page.getByRole('navigation',{name:'Mobile Navigation'}).getByRole('button',{name:/Chat mit LifeCase/}).click();
  await page.getByRole('textbox',{name:'Deine Nachricht'}).waitFor();
  assert.deepEqual(f.calendarWrites,[]);
  assert.deepEqual(f.errors,[]);
});

test('22:29 without a confirmed wake time: real work offers an unsaved suggestion, a normal appointment does not', async t => {
  const known = await fixture(t, false, true, 'unconfirmed');
  await known.page.getByRole('heading',{name:'Vorschlag: 01:30 Uhr schlafen',exact:true}).waitFor();
  await known.page.getByText('Wenn du um 09:30 Uhr aufstehst. Noch nicht bestätigt.',{exact:true}).waitFor();
  const other = await fixture(t, false, true, 'no-shift');
  await other.page.getByText('Keine Arbeitsschicht eingetragen.',{exact:true}).waitFor();
  await other.page.getByRole('heading',{name:'Wann möchtest du aufstehen?',exact:true}).waitFor();
});

test('returning to Home coalesces stale Outlook reads and bases bedtime on the moved calendar event', async t => {
  const f=await fixture(t,true,false,'calendar-stale');
  const {page}=f;
  await page.getByRole('heading',{name:'Wann möchtest du aufstehen?'}).waitFor();
  await page.getByText('Erster Kalendereintrag um 08:00 Uhr.',{exact:true}).waitFor();
  assert.deepEqual(f.calendarReads,[{from:'2026-12-02',through:'2027-01-01',provider:'microsoft'}]);
  f.setOutlook('11:30');
  await page.clock.setFixedTime(new Date('2026-12-02T21:30:00Z'));
  const syncDone=page.waitForResponse(r=>r.url().includes('/rest/v1/lifecase_records'));
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await syncDone;
  assert.equal(f.calendarReads.length,1,'the same successful range is fresh');
  await page.evaluate(()=>{
    Object.defineProperty(document,'hidden',{configurable:true,value:true});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.clock.setFixedTime(new Date('2026-12-02T21:35:00Z'));
  await page.evaluate(()=>{
    Object.defineProperty(document,'hidden',{configurable:true,value:false});
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('online'));
  });
  await page.getByText('Wenn du um 09:30 Uhr aufstehst. Noch nicht bestätigt.',{exact:true}).waitFor();
  assert.equal(f.calendarReads.length,2,'foreground and reconnect share one calendar read');
  f.setOutlook('11:30',true);
  await page.clock.setFixedTime(new Date('2026-12-02T21:41:00Z'));
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await page.getByText(/Einige externe Termine sind vom letzten erfolgreichen Abruf/).waitFor();
  await page.getByRole('heading',{name:'Wann möchtest du aufstehen?'}).waitFor();
  assert.equal(f.calendarReads.length,3);
  assert.deepEqual(f.calendarWrites,[]);
  assert.deepEqual(f.AI,[]);
});

test('Home keeps failure visible, retries Outlook after a cooldown and never writes calendar data',async t=>{
  const f=await fixture(t,true,false,'calendar-error');
  const {page}=f;
  await page.getByText('Der externe Kalender konnte nicht geladen werden.',{exact:true}).waitFor();
  await page.getByText(/Kalenderdaten noch nicht vollständig/).waitFor();
  f.setOutlook('11:30');
  const syncDone=page.waitForResponse(r=>r.url().includes('/rest/v1/lifecase_records'));
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await syncDone;
  assert.equal(f.calendarReads.length,1,'a reconnection during cooldown does not hammer Outlook');
  await page.clock.setFixedTime(new Date('2026-12-02T21:29:31Z'));
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await page.getByText('Wenn du um 09:30 Uhr aufstehst. Noch nicht bestätigt.',{exact:true}).waitFor();
  assert.equal(f.calendarReads.length,2);
  assert.deepEqual(f.calendarWrites,[]);
  assert.deepEqual(f.errors,[]);
});

test('mobile chat opens an explicit shift as an editable unsaved Arbeitsschicht', async t => {
  const f = await fixture(t, false, true, 'confirmed');
  await f.page.getByRole('navigation',{name:'Mobile Navigation'}).getByRole('button',{name:/Chat mit LifeCase/}).click();
  await f.page.getByRole('textbox',{name:'Deine Nachricht'}).fill('Morgen arbeite ich von 10:30 bis 18:00.');
  await f.page.getByRole('button',{name:'Nachricht senden'}).click();
  const form = f.page.locator('dialog form');
  assert.equal(await form.locator('[name=kind]').inputValue(),'Schicht');
  assert.equal(await form.locator('[name=date]').inputValue(),'2026-12-03');
  assert.equal(await form.locator('[name=time]').inputValue(),'10:30');
  assert.equal(await form.locator('[name=endTime]').inputValue(),'18:00');
  assert.deepEqual(f.calendarWrites,[]);
  assert.deepEqual(f.AI,[]);
});

test('22:29: a bare end time answers the shift question and does not change an open mail proposal', async t => {
  const f=await fixture(t,false,true,'unconfirmed');
  const {page}=f;
  await page.getByRole('navigation',{name:'Mobile Navigation'}).getByRole('button',{name:/Chat mit LifeCase/}).click();
  const field=page.getByRole('textbox',{name:'Deine Nachricht'});
  const send=page.getByRole('button',{name:'Nachricht senden'});
  await page.getByText('Ein Mailtermin braucht deine Prüfung:').waitFor();
  await field.fill('Morgen arbeite ich ab 10:30'); await send.click();
  await page.getByText(/Bis wann arbeitest du/).waitFor();
  await field.fill('18:00'); await send.click();
  const form=page.locator('dialog form');
  assert.equal(await form.locator('[name=kind]').inputValue(),'Schicht');
  assert.equal(await form.locator('[name=date]').inputValue(),'2026-12-03');
  assert.equal(await form.locator('[name=time]').inputValue(),'10:30');
  assert.equal(await form.locator('[name=endTime]').inputValue(),'18:00');
  assert.deepEqual(f.calendarWrites,[]);
  assert.deepEqual(f.AI,[]);
});

test('an explicit mail correction still opens mail review after a pending shift', async t => {
  const f=await fixture(t,false,true,'unconfirmed');
  const {page}=f;
  await page.getByRole('navigation',{name:'Mobile Navigation'}).getByRole('button',{name:/Chat mit LifeCase/}).click();
  const field=page.getByRole('textbox',{name:'Deine Nachricht'});
  const send=page.getByRole('button',{name:'Nachricht senden'});
  await page.getByText('Ein Mailtermin braucht deine Prüfung:').waitFor();
  await field.fill('Morgen arbeite ich ab 10:30'); await send.click();
  await page.getByText(/Bis wann arbeitest du/).waitFor();
  await field.fill('Mailtermin: 15:30'); await send.click();
  await page.getByText(/Beispielbeleg: Für das Gespräch/).waitFor();
  assert.equal(await page.locator('input[name=time]').inputValue(),'15:30');
  assert.deepEqual(f.calendarWrites,[]);
});


test('a revised work plan compares 09:00 and 08:00, preserves links, and does not duplicate on retry', async t => {
  const f=await fixture(t,false,'shift-change');
  const text='Mein Arbeitsplan\n'+f.future+' 08:00–18:00';
  await documentScan(f,text);
  const dialog=f.page.getByRole('dialog');
  await dialog.getByText(/Im neuen Scan:.*08:00–18:00/).waitFor();
  await dialog.getByText(/Schicht Testfiliale.*09:00–18:00/).first().waitFor();
  assert.equal(await dialog.getByLabel('Was soll mit dieser Schicht passieren?').inputValue(),'');
  assert.doesNotMatch(await dialog.innerText(),/Termin am gleichen Tag/);
  assert.deepEqual(f.scanWrites,[]);
  assert.deepEqual(f.scanChanges,[]);
  await dialog.getByLabel('Was soll mit dieser Schicht passieren?').selectOption('30000000-0000-4000-8000-000000000001');
  await dialog.getByRole('button',{name:'In LifeCase speichern'}).click();
  await f.page.getByText('Bestehende Schicht aktualisiert.').waitFor();
  assert.equal(f.scanChanges.length,1);
  assert.equal(f.scanChanges[0].fields.time,'08:00');
  assert.equal(f.scanChanges[0].fields.notes,'Beibehaltene Notiz');
  assert.deepEqual(f.scanChanges[0].fields.caseIds,[f.caseId]);
  assert.deepEqual(f.scanChanges[0].fields.relatedIds,['linked-original']);
  assert.deepEqual(f.scanWrites,[]);
  await documentScan(f,text);
  await f.page.getByText('Diese Schichten stehen bereits im Kalender.').waitFor();
  assert.equal(f.scanChanges.length,1);
  assert.deepEqual(f.scanWrites,[]);
});

test('a genuine second part of a split workday can be added explicitly', async t => {
  const f=await fixture(t,false,'split-shift');
  await documentScan(f,'Mein Arbeitsplan\n'+f.future+' 13:00–18:00');
  const dialog=f.page.getByRole('dialog');
  await dialog.getByText(/Schicht Testfiliale.*09:00–12:00/).first().waitFor();
  await dialog.getByLabel('Was soll mit dieser Schicht passieren?').selectOption('keep');
  await dialog.getByRole('button',{name:'In LifeCase speichern'}).click();
  await f.page.getByText('Ein Eintrag wurde im Kalender gespeichert.').waitFor();
  assert.deepEqual(f.scanChanges,[]);
  assert.equal(f.scanWrites.length,1);
  assert.equal(f.scanWrites[0].fields.time,'13:00');
});


test('a newer calendar revision forces the scan choices to be reviewed again', async t => {
  const f=await fixture(t,false,'shift-change');
  await documentScan(f,'Mein Arbeitsplan\n'+f.future+' 08:00–18:00');
  const dialog=f.page.getByRole('dialog');
  const choice=dialog.getByLabel('Was soll mit dieser Schicht passieren?');
  await choice.selectOption('30000000-0000-4000-8000-000000000001');
  f.moveExistingShift('09:30');
  await dialog.getByRole('button',{name:'In LifeCase speichern'}).click();
  await dialog.getByText(/Der Kalender hat sich geändert/).waitFor();
  assert.equal(await choice.inputValue(),'');
  assert.match(await dialog.innerText(),/09:30–18:00/);
  assert.deepEqual(f.scanWrites,[]);
  assert.deepEqual(f.scanChanges,[]);
});


test('day and week keep free Outlook slots visible without warnings', async t => {
  const {page}=await fixture(t,false,false,'calendar-availability');
  const check=async selector => {
    for (const [title,expected] of [
      ['Frei vor der Schicht',''],['Frei während der Schicht',''],
      ['Belegter Termin','Knapp'],['Termin mit unbekanntem Status','Überschneidung'],
      ['Filiale Morgen','Überschneidung'],
    ]) {
      const row=page.locator(selector).filter({has:page.getByText(title,{exact:true})});
      await row.waitFor();
      const warnings=await row.getByText(/^(?:Knapp|Überschneidung)$/).allTextContents();
      assert.deepEqual(warnings,expected ? [expected] : [],title);
    }
  };
  await page.getByRole('button',{name:'Morgen im Kalender öffnen'}).click();
  await page.getByRole('heading',{name:'Kalender',exact:true,level:1}).waitFor();
  await check('.focus-timeline > li');
  await page.getByRole('button',{name:'Zur Wochenansicht'}).click();
  await check('.planner-entry');
});


test('Tagesbrief opens automatically and reuses A when calendar facts return A to B to A', async t=>{
  const f=await fixture(t,true,false,'briefing-cache');
  const {page}=f;
  await page.getByRole('navigation',{name:'Mobile Navigation'}).getByRole('button',{name:'Plan',exact:true}).click();
  await page.getByRole('button',{name:'Tagesbrief',exact:true}).click();
  await page.getByText('Erster Eintrag: 08:00',{exact:true}).waitFor();
  const move=async (utc, time, first)=>{
    f.setOutlook(time);
    await page.clock.setFixedTime(new Date(utc));
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await page.getByText('Erster Eintrag: '+first,{exact:true}).waitFor();
  };
  await move('2026-12-02T21:35:00Z','11:30','10:30');
  await move('2026-12-02T21:41:00Z','08:00','08:00');
  assert.deepEqual(f.briefingCalls.map(c=>c.briefing.days[1].firstTime),['08:00','10:30']);
});

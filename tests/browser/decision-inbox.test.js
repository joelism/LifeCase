import test from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {chromium,webkit} from 'playwright';

const origin='https://joelism.github.io';
const appUrl=origin+'/LifeCase/';
const mailbox='example@example.org';
const user={id:'10000000-0000-4000-8000-000000000001',email:mailbox,role:'authenticated',user_metadata:{},app_metadata:{}};
const pastDay = new Date(Date.now()-86400000).toLocaleDateString('sv-SE',{timeZone:'Europe/Zurich'});
const day = new Date(Date.now()+86400000).toLocaleDateString('sv-SE',{timeZone:'Europe/Zurich'});
const person='20000000-0000-4000-8000-000000000002';
function record(suffix, fields, section='Kalender') {
  return {id:'80000000-0000-4000-8000-00000000000'+suffix,section,revision:1,created_at:day+'T08:00:00Z',updated_at:day+'T08:00:00Z',archived_at:null,fields};
}

async function fixture(t, external=false, options={}) {
  const browser=process.env.LIFECASE_TEST_ENGINE==='webkit' ? await webkit.launch() : await chromium.launch({headless:true,executablePath:process.env.LIFECASE_TEST_BROWSER,args:['--no-sandbox']});
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:options.mobile?{width:390,height:844}:{width:1150,height:900},timezoneId:'Europe/Zurich',serviceWorkers:'block'});
  const target=record(1,{title:'Standortgespräch',kind:'Termin',date:day,time:'18:00',endTime:'',notes:'Private Notiz',personIds:[person]});
  const shift=record(2,{title:'Eigene Filialschicht',kind:'Schicht',date:day,time:'13:00',endTime:'17:00'});
  const pending=record(3,{title:'Scan zur Prüfung',kind:'Dokument',decisionState:'Fällig',pendingScan:[{kind:'Frist',title:'Antwort',date:day,evidence:'Bitte bis zum Datum antworten.'}]},'Beweismittel');
  const dossier=record(4,{title:'Berufliche Ausbildung'},'Fälle');
  const rows=external?[shift,pending,dossier]:[target,shift,pending,dossier];
  const mail={id:'40000000-0000-4000-8000-000000000001',provider:'microsoft',intake_key:'test',
    details:{title:'AW: Standortgespräch',date:day,time:'15:00',reason:'Startzeit bitte prüfen',evidence:'Neu beginnen wir um 15.00 Uhr.'}};
  let active=true;
  const more=(options.six||options.pastFour)?Array.from({length:options.pastFour?4:5},(_,i)=>({id:'41000000-0000-4000-8000-'+String(i+1).padStart(12,'0'),
    provider:'microsoft',intake_key:'demo-'+i,details:{title:'Synthetischer Vorschlag '+(i+1),
    date:options.pastFour||i===0?pastDay:day,time:'10:00',evidence:'Ein neuer Terminvorschlag.'}})):[];
  if(options.pastFour) more.push({id:'41000000-0000-4000-8000-000000000009',provider:'microsoft',intake_key:'cutoff-demo',
    details:{title:'Synthetischer Stichtag',date:day,time:'',evidence:'Bitte richten Sie Ihre Fragen und Anliegen bis zum '+day+' an unser Büro.'}});
  const writes=[],assistantCalls=[];
  const json=(route,obj,status=200)=>route.fulfill({status,headers:{'Content-Type':'application/json; charset=utf-8','Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'*'},body:JSON.stringify(obj)});
  const payload=Buffer.from(JSON.stringify({sub:user.id,aal:'aal2',exp:Math.round(Date.now()/1000)+3600})).toString('base64url');
  const session={access_token:'eyJhbGciOiJub25lIn0.'+payload+'.fixture',refresh_token:'fixture-refresh',token_type:'bearer',expires_in:3600,user};
  await context.route('**/*',async route=>{
    const request=route.request(), url=new URL(request.url()), method=request.method();
    if (method==='OPTIONS') return route.fulfill({status:204,headers:{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':request.headers()['access-control-request-headers']||'*','Access-Control-Allow-Methods':'GET, POST, PATCH, OPTIONS'}});
    if (url.origin===origin) {
      const path=url.pathname.replace(/^\/LifeCase\/?/,'') || 'index.html';
      if (!/^(index\.html|app\.js|styles\.css|manifest\.webmanifest|icon-\d+\.png|site-assets\/[\w.-]+)$/.test(path)) return route.abort();
      return route.fulfill({path:join('dist',path)});
    }
    if (url.hostname!=='gmulchykvjxkbpcfnspg.supabase.co') return route.abort();
    if (url.pathname==='/auth/v1/token') return json(route,session);
    if (url.pathname==='/auth/v1/user') return json(route,user);
    if (url.pathname.endsWith('/lifecase_records')) {
      if (method==='PATCH') {
        const data=request.postDataJSON(), id=url.searchParams.get('id').slice(3);
        assert.equal(url.searchParams.get('revision'),'eq.1');
        writes.push({method,id,...data});
        const row=rows.find(r=>r.id===id);
        assert.ok(row);
        Object.assign(row,data,{revision:2});
        return json(route,[row]);
      }
      if (method==='POST') {
        const data=request.postDataJSON();
        writes.push({method,...data});
        const row=record(5,data.fields,data.section);
        rows.push(row);
        return json(route,row);
      }
      if (url.searchParams.has('fields->>intakeKey')) return json(route,rows.filter(r=>'eq.'+r.fields?.intakeKey===url.searchParams.get('fields->>intakeKey')));
      const id=url.searchParams.get('id')?.slice(3);
      return json(route,id?rows.find(r=>r.id===id):rows);
    }
    if (url.pathname.endsWith('/lifecase_appointment_suggestions')) {
      if(method==='GET') assert.equal(url.searchParams.get('details->>date'),'gte.'+new Date().toLocaleDateString('sv-SE',{timeZone:'Europe/Zurich'}));
      if (method==='PATCH') {
        assert.equal(request.postDataJSON().status,'accepted');
        writes.push({method,id:mail.id,status:'accepted'});
        active=false;
        return json(route,[{id:mail.id}]);
      }
      return json(route,active?[mail,...more]:more);
    }
    if (url.pathname.endsWith('/rpc/lifecase_decide_appointment')) {
      const data=request.postDataJSON();
      assert.equal(data.p_suggestion,mail.id);assert.equal(data.p_decision,'update');
      assert.equal(data.p_target,target.id);assert.equal(data.p_revision,target.revision);
      assert.equal(data.p_title,null);assert.ok(active);
      active=false;
      const row=rows.find(r=>r.id===data.p_target);assert.ok(row);
      row.fields={...row.fields,date:data.p_date,time:data.p_time,endTime:data.p_end_time,
        notes:row.fields.notes+'\n'+mail.details.evidence};
      row.revision++;
      writes.push({method:'RPC',id:row.id,fields:row.fields});
      return json(route,{status:'accepted',record:row});
    }
    if (url.pathname.endsWith('/lifecase-connect')) {
      const {action}=request.postDataJSON();
      if (action==='status') return json(route,{accounts:external?{microsoft:{connected:true,available:true,email:mailbox,accountRef:'only-test'}}:{},callback:''});
      if (action==='calendar') return json(route,{events:external?[{id:'provider-event',provider:'microsoft',title:'Standortgespräch',date:day,endDate:day,time:'18:00',endTime:'18:30'}]:[]});
      if (action==='assistant-briefing') return json(route,{action:'briefing',text:'Der Testtag',help:''});
      if (action==='assistant-status') return json(route,{available:options.six===true});
      if (action==='assistant') {assistantCalls.push(action); return json(route,{action:'answer',reply:'Unpassende Modellantwort'});}
      return json(route,{});
    }
    if (url.pathname.startsWith('/rest/v1/')) return json(route,[]);
    return route.abort();
  });
  const page=await context.newPage();
  await page.goto(appUrl);
  await page.locator('#login-form [name=email]').fill(mailbox);
  await page.locator('#login-form [name=password]').fill('fixture-only-password');
  await page.locator('#login-form [type=submit]').click();
  if(options.mobile) await page.getByRole('button',{name:options.pastFour?'1 Terminvorschlag prüfen':'5 Terminvorschläge prüfen'}).click();
  else await page.getByRole('navigation',{name:'Hauptnavigation'}).getByRole('button',{name:'Entscheidungen',exact:true}).click();
  return {page,target,shift,pending,dossier,writes,assistantCalls};
}

test('decision inbox keeps original appointment and shift visible; explicit save updates one existing event',async t=>{
  const {page,target,writes}=await fixture(t);
  const entry=page.locator('.decision-card').filter({hasText:'Standortgespräch'});
  await entry.getByText('Textstelle aus der E-Mail',{exact:true}).click();
  await entry.getByText('Neu beginnen wir um 15.00 Uhr.').waitFor();
  await entry.getByText('Mögliche Überschneidung').waitFor();
  assert.match(await entry.innerText(),/18:00/);
  assert.match(await entry.innerText(),/Eigene Filialschicht/);
  await entry.getByRole('button',{name:'Vorschlag und Quelle prüfen'}).click();
  const dialog=page.locator('dialog form');
  assert.equal(await dialog.locator('[name=targetId]').inputValue(),'');
  assert.equal(writes.length,0);
  await dialog.locator('[name=targetId]').selectOption(target.id);
  await dialog.getByRole('button',{name:'Ausgewählte Entscheidung bestätigen'}).click();
  await page.getByText(/Bestehender Termin abgeglichen/).waitFor();
  assert.deepEqual(writes.map(x=>x.method),['RPC']);
  assert.equal(writes[0].id,target.id);
  assert.equal(writes[0].fields.time,'15:00');
  assert.match(writes[0].fields.notes,/Private Notiz/);
  assert.deepEqual(writes[0].fields.personIds,[person]);
});

test('provider calendar match is review-only; no duplicate local entry is available',async t=>{
  const {page,writes}=await fixture(t,true);
  const entry=page.locator('.decision-card').filter({hasText:'Standortgespräch'});
  await entry.getByText('Outlook-Kalender').waitFor();
  await entry.getByRole('button',{name:'Vorschlag und Quelle prüfen'}).click();
  await page.getByText('LifeCase erstellt keinen Ersatztermin.',{exact:false}).waitFor();
  assert.equal(await page.locator('dialog [type=submit]').count(),0);
  assert.deepEqual(writes,[]);
});

test('deferred scan displays source, needs a case decision and saves only after review',async t=>{
  const {page,pending,dossier,writes}=await fixture(t);
  await page.getByRole('button',{name:'Scan prüfen',exact:true}).click();
  const dialog=page.locator('dialog form');
  await dialog.getByText('Bitte bis zum Datum antworten.').waitFor();
  assert.equal(await dialog.locator('[name=caseId]').inputValue(),'');
  assert.deepEqual(writes,[]);
  await dialog.locator('[name=caseId]').selectOption(dossier.id);
  await dialog.getByRole('button',{name:'Auswahl speichern'}).click();
  await page.getByText('Scan geprüft; die ausgewählten Angaben wurden übernommen.').waitFor();
  assert.deepEqual(writes.map(x=>x.method),['POST','PATCH']);
  assert.deepEqual(writes[0].fields.caseIds,[dossier.id]);
  assert.deepEqual(writes[0].fields.relatedIds,[pending.id]);
  assert.equal(writes[1].fields.decisionState,'Erledigt');
});

test('mobile decision screen ignores one expired proposal from six, matches Home and assistant even if cached server returns it',async t=>{
  const {page,writes,assistantCalls}=await fixture(t,false,{mobile:true,six:true});
  await page.locator('#review-mail').getByText('5',{exact:true}).waitFor();
  assert.equal(await page.locator('.decision-card').filter({hasText:'Mailvorschlag'}).count(),5);
  await page.locator('[data-assistant]:visible').first().click();
  const dialog=page.locator('dialog');
  const ask=async text=>{await dialog.getByRole('textbox',{name:'Deine Nachricht'}).fill(text);await dialog.getByRole('button',{name:'Nachricht senden'}).click();};
  await ask('welche termine hast du orfen?');
  const reply=dialog.locator('.assistant-bubble.assistant').filter({hasText:'5 offene Terminvorschläge zur Prüfung:'}).last();
  await reply.waitFor();
  const answer=await reply.innerText();
  assert.match(answer,/Standortgespräch/);
  for(let i=2;i<=5;i++)assert.match(answer,new RegExp('Synthetischer Vorschlag '+i));
  assert.doesNotMatch(answer,/Synthetischer Vorschlag 1|Datum bereits vorbei/);
  assert.equal(await dialog.locator('[data-assistant-mail-review]').count(),5);
  assert.doesNotMatch(answer,/Im Kalender und Arbeitsplan/);
  await ask('es steht 6');
  await dialog.getByText(/Nach der Aktualisierung sehe ich 5 statt 6 offene Terminvorschläge/).waitFor();
  assert.equal(await dialog.locator('[data-assistant-mail-review]').count(),5);
  assert.equal(writes.length,0);
  assert.equal(assistantCalls.length,0);
  await ask('Welche Termine habe ich morgen?');
  await dialog.getByText(/Im Kalender und Arbeitsplan/).waitFor();
  assert.equal(writes.length,0);
  assert.equal(assistantCalls.length,0);
});

test('four expired suggestions, a future administrative cutoff and one live proposal: mobile Home, Entscheidungen and Terminprüfung show only the live proposal',async t=>{
  const {page,writes}=await fixture(t,false,{mobile:true,pastFour:true});
  await page.locator('#review-mail').getByText('1',{exact:true}).waitFor();
  assert.equal(await page.locator('.decision-card').filter({hasText:'Mailvorschlag'}).count(),1);
  assert.equal(await page.getByText(/Synthetischer Vorschlag|Synthetischer Stichtag/).count(),0);
  await page.getByRole('button',{name:'Mehr',exact:true}).click();
  await page.locator('[data-view="Terminprüfung"]:visible').first().click();
  await page.locator('[data-suggestion]').first().waitFor();
  assert.equal(await page.locator('[data-suggestion]').count(),1);
  assert.match(await page.locator('[data-suggestion]').innerText(),/Standortgespräch/);
  assert.deepEqual(writes,[]);
});

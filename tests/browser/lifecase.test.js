// Test the actual Pages bundle and UI. All network requests are intercepted;
// the fixture cannot access a real identity, mailbox or LifeCase record.
import { after,before,test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve,extname } from 'node:path';
import { chromium,webkit } from 'playwright';
import { jsPDF } from 'jspdf';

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
  let recoveryRow, recoveryFile, lostLookup=true, reservationFails=true; const recoveryIds=[], recoveryFileIds=[];
  const assistantWrites=[],writes=[],errors=[],calendarWrites=[],AI=[],briefingCalls=[],scanWrites=[],decisionWrites=[],calendarRequests=[],mailActionWrites=[],mailActionTaskRows=[],planPatches=[];
  const workplanFixture=typeof agendaFixture==='string' && agendaFixture.startsWith('workplan');
  const conflict = typeof agendaFixture === "string" && agendaFixture.startsWith("conflict");
  let proposalPending=true;
  const actionFixture=typeof agendaFixture==='string' && agendaFixture.startsWith('mail-actions');
  let actionPending=true;
  const actionId='90000000-0000-4000-8000-000000000001';
  const day = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Zurich',dateStyle:'short'}).format(homeFixture ? new Date('2026-12-02T21:29:00Z') : new Date());
  const shift={...baseRecord,id:'30000000-0000-4000-8000-000000000001',section:'Kalender',
    fields:{ title:'Schicht Testfiliale', date:day, time:'10:30', endTime:'17:00', kind:'Schicht', status:'Offen' }};
  let doctor={...baseRecord,id:'30000000-0000-4000-8000-000000000010',section:'Kalender',revision:4,
    fields:{title:'Arzttermin',kind:'Termin',status:'Offen',date:day,time:'16:00',endTime:'16:30',location:'Praxis Nord',caseIds:['case-test'],personIds:['person-test'],notes:'Eigene Notiz'}};
  const shiftConflicts=agendaFixture==='shift-conflicts' ? [
    {...shift,fields:{...shift.fields,title:'Schicht Vormittag',endTime:'12:00'}},
    {...shift,id:'30000000-0000-4000-8000-000000000010',fields:{...shift.fields,title:'Schicht Nachmittag',time:'13:00'}},
    {...shift,id:'30000000-0000-4000-8000-000000000011',fields:{...shift.fields,title:'Gleichzeitiger Termin',kind:'Termin',time:'15:00',endTime:'15:30'}},
  ] : [];
  const tomorrowRows=homeFixture ? [
    {...shift,id:'30000000-0000-4000-8000-000000000002',fields:{...shift.fields,title:'Filiale Morgen',date:'2026-12-03',time:'10:30',endTime:'18:00'}},
    {...shift,id:'30000000-0000-4000-8000-000000000003',fields:{...shift.fields,title:'Über Arbeit sprechen',date:'2026-12-03',time:'15:00',endTime:'15:30',kind:'Termin'}},
  ].filter((_,i)=>i || homeFixture!=='no-shift') : [];
  const caseId='50000000-0000-4000-8000-000000000001';
  const cases=[
    {...baseRecord,id:caseId,section:'Fälle',fields:{title:'Ausbildung'}},
    {...baseRecord,id:'50000000-0000-4000-8000-000000000002',section:'Fälle',fields:{title:'Wohnen'}},
  ];
  const contextRows=agendaFixture==='context-queries' ? [
    {...baseRecord,id:'31000000-0000-4000-8000-000000000001',section:'Kalender',
      fields:{title:'Standortgespräch',kind:'Termin',status:'Offen',date:'2026-12-03',time:'14:00',endTime:'14:30',caseIds:[caseId]}},
    {...baseRecord,id:'31000000-0000-4000-8000-000000000002',section:'Beweismittel',fields:{title:'Verknüpfte Unterlage DEMO',caseIds:[caseId]}},
    {...baseRecord,id:'31000000-0000-4000-8000-000000000003',section:'Beweismittel',fields:{title:'Andere Unterlage DEMO',caseIds:[cases[1].id]}},
    {...baseRecord,id:'31000000-0000-4000-8000-000000000004',section:'Kalender',fields:{title:'Aufgabe ohne Datum DEMO',kind:'Aufgabe',status:'Offen',date:'',caseIds:[caseId]}},
    {...baseRecord,id:'31000000-0000-4000-8000-000000000005',section:'Kalender',
      fields:{title:'Arzttermin DEMO',kind:'Termin',status:'Offen',date:'2026-12-07',time:'09:00',endTime:'09:30'}},
    {...baseRecord,id:'31000000-0000-4000-8000-000000000006',section:'Kalender',
      fields:{title:'Arbeit kommende Woche',kind:'Schicht',status:'Offen',date:'2026-12-07',time:'08:00',endTime:'12:00'}},
    {...baseRecord,id:'31000000-0000-4000-8000-000000000007',section:'Kalender',
      fields:{title:'Nicht in dieser Kalenderwoche',kind:'Termin',status:'Offen',date:'2026-12-14',time:'09:00',endTime:'10:00'}},
  ] : [];
  const farFuture=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Zurich',dateStyle:'short'}).format(new Date(Date.now()+120*86400000));
  const future = new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Zurich',dateStyle:'short'})
    .format(new Date(Date.now()+3*86400000));
  const secondFuture=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Zurich',dateStyle:'short'}).format(new Date(Date.now()+4*86400000));
  const existingRows=agendaFixture==='existing-actions' ? [
    {...doctor,fields:{...doctor.fields,date:future}},
    {...doctor,id:'30000000-0000-4000-8000-000000000011',fields:{...doctor.fields,date:future,time:'18:00',endTime:'18:30'}},
    {...baseRecord,id:'30000000-0000-4000-8000-000000000012',section:'Kalender',fields:{title:'Rechnung bezahlen',kind:'Aufgabe',status:'Offen'}},
    {...baseRecord,id:'30000000-0000-4000-8000-000000000013',section:'Kalender',fields:{title:'Rechnung prüfen',kind:'Aufgabe',status:'Offen'}},
    {...cases[0],fields:{...cases[0].fields,notes:'Bisherige Notiz'}},
  ] : [];
  const planOldId='30000000-0000-4000-8000-000000000091';
  let planRows=workplanFixture && agendaFixture!=='workplan-mixed' && agendaFixture!=='workplan-split' && agendaFixture!=='workplan-pdf' ? [
    {...baseRecord,id:planOldId,section:'Kalender',revision:9,fields:{title:'Filiale Demo',kind:'Schicht',status:'Offen',date:future,time:'09:00',endTime:'17:00',location:'Ort Demo',notes:'Bestehende Notiz',...(agendaFixture==='workplan-inactive'?{status:'Abgesagt'}:{}),caseIds:[caseId],personIds:['person-demo'],intakeKey:'old-plan-source'}},
    {...baseRecord,id:'30000000-0000-4000-8000-000000000092',section:'Kalender',revision:2,fields:{title:'Alter Plan',kind:'Schicht',status:'Offen',date:secondFuture,time:'10:30',endTime:'18:00',intakeKey:'other-plan-source'}},
  ] : [];
  const actionRow={id:actionId,provider:'microsoft',action_kind:agendaFixture==='mail-actions-undated'?'reply':'submit',
    action_label:agendaFixture==='mail-actions-undated'?'Antwort senden':'Formular einreichen',
    sender_label:'Amt Beispiel',subject:'Lehrvertrag Verlängerung',
    evidence:'Bitte reichen Sie das Formular spätestens am 10.01.2027 ein. <img src=x onerror=alert(1)>',
    received_at:'2026-12-24T01:10:00Z',due_on:agendaFixture==='mail-actions-undated'?null:'2027-01-10',status:'open'};
  const fixtureFollowup={id:'91000000-0000-4000-8000-000000000001',provider:'microsoft',document_label:'Bestätigung DEMO',
    sender_label:'Test Kontakt',subject:'Zusage',evidence:'Wir senden Ihnen die Bestätigung bis 10.01.2027.',due_on:agendaFixture==='mail-actions-due'?day:'2027-01-10',
    received_at:'2026-12-24T01:10:00Z',status:'open'};
  const suggested={id:'40000000-0000-4000-8000-000000000001',provider:'microsoft',intake_key:'fixture',
    details:{title:'Unbestätigtes Gespräch',date:day,time:agendaFixture==='typo'?'18:00':'15:00',endTime:'',reason:'Startzeit bitte prüfen',evidence:'Beispielbeleg: Für das Gespräch wäre 15 Uhr möglich.'}};
  if (agendaFixture==='location-mail') suggested.details={title:'Standortgespräch Beispiel',date:future,time:'14:00',endTime:'',location:'',
    evidence:'Ich lade Sie zum Gespräch am '+future+' um 14:00 Uhr an die Beispielstrasse 1, in 5000 Aarau ein. Bitte den hinteren Eingang im 5. Stock benutzen.'};
  if (conflict) suggested.details={title:'Arzttermin',date:day,time:'17:00',endTime:'',location:'Praxis Nord',
    reason:agendaFixture==='conflict-cancel' ? 'Absage oder Verschiebung' : 'Mögliche Terminänderung',
    evidence:agendaFixture==='conflict-cancel' ? 'Ihr Termin wurde abgesagt.' : 'Ihr Arzttermin findet neu um 17:00 Uhr statt.',
    conflicts:[{id:doctor.id,reason:'Mögliche Terminänderung',date:day,time:'16:00',revision:4}]};
  if (agendaFixture==='conflict-future') suggested.details={...suggested.details,date:farFuture,conflicts:[]};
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
      const contentType={'.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.html':'text/html','.png':'image/png','.webmanifest':'application/manifest+json'}[extname(name)];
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
      if (agendaFixture==='reliability') {
        if(req.method()==='POST') {
          const data=req.postDataJSON(); recoveryIds.push(data.id);
          if(recoveryRow) return json(route,{code:'23505',message:'Fixture Duplicate'},409);
          recoveryRow={...baseRecord,...data};
          return json(route,{message:'Antwort verloren'},400);
        }
        if(single && lostLookup){lostLookup=false;return json(route,{message:'Vorübergehend offline'},400);}
        return json(route,single?(recoveryRow?[recoveryRow]:[]):[row,...(recoveryRow?[recoveryRow]:[])]);
      }

      if (url.searchParams.has('fields->>intakeKey')) return json(route,scanWrites.filter(item=>'eq.'+item.fields?.intakeKey===url.searchParams.get('fields->>intakeKey')));
      if (['ai-safety','context-queries'].includes(agendaFixture) && ['POST','PATCH'].includes(req.method())) {assistantWrites.push(req.postDataJSON());return json(route,{message:'Unexpected write'},400);}
      if(agendaFixture==='existing-actions'){
        if(['POST','PATCH'].includes(req.method())){assistantWrites.push(req.postDataJSON());return json(route,{message:'Unexpected write'},400);}
        const all=[row,...existingRows];
        return json(route,single?all.find(x=>'eq.'+x.id===url.searchParams.get('id')):all);
      }
      if(workplanFixture){
        if(req.method()==='POST'){
          const incoming=req.postDataJSON();
          const created={...baseRecord,...incoming,id:'60000000-0000-4000-8000-'+String(scanWrites.length+1).padStart(12,'0')};
          scanWrites.push(created);planRows.push(created);return json(route,created);
        }
        if(req.method()==='PATCH'){
          const patch=req.postDataJSON();planPatches.push({id:url.searchParams.get('id'),revision:url.searchParams.get('revision'),patch});
          if(agendaFixture==='workplan-stale')return json(route,[]);
          const found=planRows.find(x=>'eq.'+x.id===url.searchParams.get('id')&&'eq.'+x.revision===url.searchParams.get('revision'));
          if(!found)return json(route,[]);
          const next={...found,...patch,revision:found.revision+1};planRows=planRows.map(x=>x.id===next.id?next:x);
          return json(route,[next]);
        }
        const all=[row,...cases,...planRows];
        return json(route,single?all.find(x=>'eq.'+x.id===url.searchParams.get('id')):all);
      }
      if (['scan','stale-intake'].includes(agendaFixture) && req.method()==='POST') {
        const incoming=req.postDataJSON();
        const created={...baseRecord,...incoming,id:'60000000-0000-4000-8000-'+String(scanWrites.length+1).padStart(12,'0')};
        if(agendaFixture==='stale-intake') {
          scanWrites.push({...created,fields:{...created.fields,time:'17:00'}});
          return json(route,{code:'23505',message:'Fixture intake conflict'},409);
        }
        scanWrites.push(created);
        return json(route,created);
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
      if(actionFixture){
        const all=[row,...cases,...mailActionTaskRows];
        return json(route,single?all.find(item=>'eq.'+item.id===url.searchParams.get('id')):all);
      }
      if(agendaFixture==='context-queries'){
        const all=[row,shift,...tomorrowRows,...cases,...contextRows];
        return json(route,single?all.find(item=>'eq.'+item.id===url.searchParams.get('id')):all);
      }
      return json(route,single?row:agendaFixture==='scan'?[row,...cases,...scanWrites]:agendaFixture==='shift-conflicts'?[row,...shiftConflicts]:agendaFixture?[row,shift,...(conflict?[doctor]:[]),...tomorrowRows]:[row,...tomorrowRows]);
    }
    if(agendaFixture==='reliability' && url.pathname.endsWith('/lifecase_files')) {
      if(req.method()==='POST') {
        const d=req.postDataJSON(); recoveryFileIds.push(d.id);
        if(reservationFails){reservationFails=false;return json(route,{message:'Vorübergehend offline'},400);}
        recoveryFile={...d,path:userId+'/'+d.id,uploaded_at:null,reserved_at:new Date().toISOString()};
        return json(route,recoveryFile);
      }
      if(req.method()==='PATCH'){
        recoveryFile={...recoveryFile,...req.postDataJSON()};
        return json(route,[recoveryFile]);
      }
      return json(route,recoveryFile?[recoveryFile]:[]);
    }
    if(agendaFixture==='reliability' && url.pathname.startsWith('/storage/v1/object/')) return json(route,{Key:'lifecase-private/'+recoveryFile.path});
    if (url.pathname.endsWith('/lifecase_mail_actions') && actionFixture) {
      if (agendaFixture==='mail-actions-auth') return json(route,{code:'42501',message:'insufficient privilege'},403);
      return json(route,actionPending?[actionRow]:[]);
    }
    if (url.pathname.endsWith('/lifecase_followups') && actionFixture) return json(route,[fixtureFollowup]);
    if (url.pathname.endsWith('/rpc/lifecase_decide_mail_action') && actionFixture) {
      const payload=req.postDataJSON();mailActionWrites.push(payload);
      assert.equal(payload.p_action_id,actionId);
      if (agendaFixture==='mail-actions-duplicate') return json(route,{code:'P0001',message:'Diese Aufgabe oder Frist ist bereits vorhanden. Bitte bestehenden Eintrag prüfen.'},400);
      if (agendaFixture==='mail-actions-stale' || !actionPending) return json(route,{code:'P0001',message:'Dieser Hinweis wurde bereits bearbeitet. Bitte neu laden.'},400);
      actionPending=false;
      if(payload.p_decision!=='accept') return json(route,{status:payload.p_decision==='dismiss'?'dismissed':'done',record:null});
      const record={...baseRecord,id:'92000000-0000-4000-8000-000000000001',section:'Kalender',fields:{...payload.p_fields,
        status:'Offen',notes:actionRow.evidence,intakeKey:'mail-action:'+actionId}};
      mailActionTaskRows.push(record);return json(route,{status:'done',record});
    }
    if (url.pathname.endsWith('/lifecase_appointment_suggestions') && agendaFixture) return json(route,!proposalPending?[]:agendaFixture==='multiple'?[suggested,{...suggested,id:'40000000-0000-4000-8000-000000000002',details:{...suggested.details,title:'Zweiter Vorschlag',time:'16:00'}}]:[suggested]);
    if (url.pathname.endsWith('/rpc/lifecase_decide_appointment') && agendaFixture==='location-mail') {
      const p=req.postDataJSON();decisionWrites.push(p);
      assert.equal(p.p_suggestion,suggested.id);assert.equal(p.p_decision,'create');
      proposalPending=false;
      return json(route,{status:'accepted',record:{...baseRecord,id:'41000000-0000-4000-8000-000000000001',section:'Kalender',fields:{title:p.p_title,date:p.p_date,time:p.p_time,location:p.p_location,kind:'Termin',status:'Offen',notes:suggested.details.evidence}}});
    }
    if (url.pathname.endsWith('/rpc/lifecase_decide_appointment') && conflict) {
      const p=req.postDataJSON();decisionWrites.push(p);
      if (!proposalPending) return json(route,{message:'Vorschlag nicht mehr offen'},409);
      if (p.p_decision==='dismiss') { proposalPending=false;return json(route,{status:'dismissed',record:null}); }
      assert.equal(p.p_suggestion,suggested.id);
      assert.equal(p.p_decision,'update');
      assert.equal(p.p_target,doctor.id);
      assert.equal(p.p_revision,doctor.revision);
      assert.equal(p.p_title,null);
      doctor={...doctor,revision:doctor.revision+1,fields:{...doctor.fields,date:p.p_date,time:p.p_time,endTime:p.p_end_time,location:p.p_location}};
      proposalPending=false;return json(route,{status:'accepted',record:doctor});
    }
    if (url.pathname.includes('/rpc/') && req.method()==='POST') calendarWrites.push(req.postDataJSON());
    if (url.pathname.startsWith('/rest/v1/')) return json(route,[]);
    if (url.pathname.endsWith('/lifecase-connect')){
      const p=req.postDataJSON();
      switch(p.action){
        case 'status': return json(route,{accounts:{microsoft:{connected:true,available:true,email:account,accountRef:'account',mailDrafts:allowed}},callback:''});
        case 'calendar': { calendarRequests.push(p);
          if (agendaFixture==='conflict-partial') return json(route,{problem:'Kalender nicht erreichbar'},503);
          if (agendaFixture==='conflict-future' && p.from<=farFuture && p.through>=farFuture) return json(route,{events:[{id:'future-doctor',provider:'microsoft',date:farFuture,endDate:farFuture,time:'16:00',endTime:'16:30',title:'Arzttermin'}]});
          if (agendaFixture==='shift-conflicts') return json(route,{events:[
            {id:'free',provider:'microsoft',date:day,endDate:day,time:'11:00',endTime:'11:30',timeEndDate:day,busy:false,title:'Unverbindliche Notiz'},
            {id:'pause',provider:'microsoft',date:day,endDate:day,time:'12:00',endTime:'13:00',timeEndDate:day,title:'Mittagspause',lifeCasePause:true,busy:true},
          ]});
          return json(route,{events:agendaFixture?[{id:'outlook-appointment',provider:'microsoft',date:day,endDate:day,time:'09:00',endTime:'09:30',title:'Bestätigter Termin'},
          ...(homeFixture?[{id:'outlook-holiday',provider:'microsoft',date:day,endDate:day,time:'',endTime:'',allDay:true,title:'Feiertag'}]:[])]:[]}); }
        case 'assistant-status': return json(route,{available:true});
        case 'assistant-briefing': briefingCalls.push(p); return json(route,{action:'briefing',text:'Dein Überblick.',help:''});
        case 'mail': return json(route,{rows:[],next:''});
        case 'assistant': {
          AI.push(p.messages);
          if(agendaFixture==='existing-actions') return json(route,{action:'workspace',operation:'shopping_check',section:'',query:'',position:0,pairs:[{key:'Milch',value:''}]});
          if (agendaFixture==='ai-safety') {
            if (p.messages.at(-1).content.includes('Rechnung')) return json(route,{action:'task',fields:{title:'Rechnung bezahlen',kind:'Aufgabe',date:day}});
            return json(route,{action:'appointment',fields:{title:'Besprechung',date:'2027-01-13',time:'16:00',location:'Erfundener Ort'}});
          }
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
  return {page,context,recoveryIds,recoveryFileIds,get recoveryRow(){return recoveryRow;},get recoveryFile(){return recoveryFile;},assistantWrites,writes,errors,calendarWrites,planPatches,planOldId,secondFuture,decisionWrites,calendarRequests,mailActionWrites,mailActionTaskRows,farFuture,get doctor(){return doctor;},AI,briefingCalls,scanWrites,caseId,future,ask,get row(){return row;},get logins(){return logins;},get refreshes(){return refreshes;},get patches(){return patches;},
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
  await f.ask('Setze 2 Liter Milch und Brot auf meine Einkaufsliste.');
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
  assert.equal(f.AI.length,0);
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
  await page.locator('.focus-agenda').getByText('Schicht Testfiliale', {exact:true}).waitFor();
  await page.getByRole('heading', {name:'Tagesplan', exact:true}).waitFor();
  assert.equal(await mobile.locator('[aria-current=page]').innerText(), 'Home');
  assert.equal(await mobile.locator('button').nth(2).getAttribute('data-view'), 'Übersicht');
  assert.equal(await mobile.getByRole('button',{name:'Scannen',exact:true}).count(),1);
  assert.equal(await mobile.getByRole('button',{name:/Chat mit LifeCase/}).count(),1);
  assert.equal(await page.locator('main .focus-agenda').count(), 1);
  assert.ok((await page.locator('.home-head').boundingBox()).height < 340, 'the stage leaves room for the day on an iPhone');
  assert.equal(await page.locator('.home-week button').count(), 7);
  const capture = await page.getByRole('button',{name:'Erfassen',exact:true}).boundingBox();
  assert.ok(capture.width >= 44 && capture.height >= 44 && capture.y < 400, 'capture is visible without scrolling');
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
  assert.equal(await action.evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)');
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

test('quick capture previews and saves one appointment without the language model; uncertain input creates nothing', async t => {
  const f = await fixture(t, false, 'scan');
  const page = f.page;
  await page.getByRole('button',{name:'Erfassen',exact:true}).click();
  await page.locator('[data-capture-kind="Termin"]').click();
  const field = page.getByRole('textbox',{name:'Termin in einem Satz'});
  const save = page.getByRole('button',{name:'Termin speichern',exact:true});
  await field.fill('Morgen oder Samstag um 15:30 Kontrolltermin');
  assert.equal(await save.isDisabled(),true);
  assert.equal(f.scanWrites.length,0);
  await field.fill('Morgen um 15:30 Kontrolltermin');
  await page.getByText(/Kontrolltermin · .*15:30 Uhr/).waitFor();
  assert.equal(await save.isEnabled(),true);
  await save.click();
  await page.getByText(/«Kontrolltermin» eingetragen/).waitFor();
  assert.equal(f.scanWrites.length,1);
  assert.equal(f.scanWrites[0].fields.title,'Kontrolltermin');
  assert.equal(f.scanWrites[0].fields.time,'15:30');
  assert.equal(f.scanWrites[0].fields.kind,'Termin');
  assert.equal(f.AI.length,0);
  await page.getByRole('button',{name:'Weiterer Termin'}).click();
  await field.fill('Morgen um 15:30 Kontrolltermin');
  await save.click();
  await page.getByText(/bereits im Kalender/).waitFor();
  assert.equal(f.scanWrites.length,1);
  assert.equal(f.AI.length,0);
  assert.deepEqual(f.errors,[]);
});

test('home automatically shows today’s local briefing without an AI call and opens full details', async t => {
  const f = await fixture(t, false, true);
  const page = f.page;
  await page.getByRole('heading',{name:'Dein Tagesbrief',exact:true}).waitFor();
  await page.getByRole('button',{name:'Tagesbrief öffnen',exact:true}).waitFor();
  assert.equal(f.briefingCalls.length,0);
  await page.getByRole('button',{name:'Tagesbrief öffnen',exact:true}).click();
  await page.getByRole('heading',{name:'Tagesbrief',exact:true,level:1}).waitFor();
  await page.getByText('Dein Überblick.',{exact:true}).waitFor();
  assert.ok(f.briefingCalls.length>=1);
  assert.deepEqual(f.errors,[]);
});

test('home lists tomorrow’s appointments beside the shift, and the whole menu fits one iPhone screen', async t => {
  const f = await fixture(t, false, true, 'confirmed');
  const {page} = f;
  const tomorrow = page.locator('.home-next');
  await tomorrow.getByRole('heading',{name:'Morgen',exact:true}).waitFor();
  await tomorrow.locator('.home-tomorrow').getByText('10:30–18:00',{exact:true}).waitFor();
  await tomorrow.getByRole('button',{name:/15:00.*Über Arbeit sprechen/}).click();
  await page.getByRole('dialog').getByText('Über Arbeit sprechen',{exact:true}).first().waitFor();
  await page.locator('dialog [data-close]').first().click();
  const mobile = page.getByRole('navigation',{name:'Mobile Navigation'});
  for (const target of await mobile.locator('button').all()) {
    const box = await target.boundingBox();
    assert.ok(box.height >= 44 && box.width >= 44, 'navigation keeps full-size touch targets');
  }
  await mobile.getByRole('button',{name:'Mehr',exact:true}).click();
  const menu = page.getByRole('navigation',{name:'Hauptnavigation'});
  assert.equal(await menu.locator('button').count(), 22);
  assert.equal(await menu.evaluate(el => el.scrollHeight <= el.clientHeight), true);
  await menu.getByRole('button',{name:'Verbindungen',exact:true}).click();
  await page.getByRole('heading',{name:'Verbindungen',exact:true,level:1}).waitFor();
  await page.getByRole('button',{name:'Neu erfassen',exact:true}).click();
  await page.locator('[data-capture-kind="Termin"]').click();
  await page.getByRole('textbox',{name:'Termin in einem Satz'}).waitFor();
  assert.deepEqual(f.calendarWrites,[]);
  assert.deepEqual(f.errors,[]);
});

test('home keeps the longest date and an all-day label on one line at iPhone widths', async t => {
  const f = await fixture(t, false, true, 'confirmed');
  const {page} = f;
  const label = page.locator('.focus-agenda .focus-time strong').filter({hasText:'Ganztägig'});
  await label.waitFor();
  await page.locator('.mobile-title time').evaluate(el => { el.textContent = 'Donnerstag, 24. Dezember'; });
  for (const width of [375,390,393,430]) {
    await page.setViewportSize({width,height:852});
    for (const target of [label, page.locator('.mobile-title time')]) {
      const fit = await target.evaluate(el => {
        const range = document.createRange(); range.selectNodeContents(el);
        return range.getClientRects().length === 1 && range.getBoundingClientRect().right <= el.closest('.focus-time, .mobile-brand').getBoundingClientRect().right + 0.5;
      });
      assert.equal(fit, true, 'label stays on one line at ' + width + 'px');
    }
  }
  assert.deepEqual(f.errors,[]);
});

test('page titles stay clear of the header tools and never widen a small screen', async t => {
  const f = await fixture(t);
  const {page} = f;
  for (const width of [320,390]) {
    await page.setViewportSize({width,height:740});
    for (const view of ['Gesundheitsdaten','Entscheidungen','Verbindungen','Terminprüfung','Arztzeugnisse']) {
      await page.getByRole('button',{name:'Mehr',exact:true}).click();
      await page.locator('[data-view="' + view + '"]:visible').first().click();
      const fit = await page.locator('.mobile-title').evaluate(el => {
        const range = document.createRange(); range.selectNodeContents(el);
        return range.getBoundingClientRect().right <= document.querySelector('.top-actions .find').getBoundingClientRect().left + 14 &&
          document.documentElement.scrollWidth <= innerWidth;
      });
      assert.equal(fit, true, view + ' at ' + width + 'px');
    }
  }
  assert.deepEqual(f.errors,[]);
});


async function openMailConflict(f) {
  await f.page.getByRole('button',{name:'Mehr',exact:true}).click();
  await f.page.locator('[data-view="Entscheidungen"]:visible').first().click();
  await f.page.getByRole('button',{name:'Vorschlag und Quelle prüfen'}).waitFor();
  await f.page.getByRole('button',{name:'Vorschlag und Quelle prüfen'}).click();
  await f.page.getByRole('heading',{name:'Terminvorschlag prüfen'}).waitFor();
}
test('new 17:00 doctor email versus existing 16:00 shows both times with source, then changes only explicitly chosen entry',async t=>{
  const f=await fixture(t,false,'conflict');
  await openMailConflict(f);
  const dialog=f.page.locator('dialog');
  await dialog.getByText(/Mögliche Terminänderung. Bis zu deiner Bestätigung/).waitFor();
  await dialog.getByText(/Vorhanden: Arzttermin.*16:00/).waitFor();
  await dialog.getByText(/Neu laut E-Mail \(Outlook\)/).waitFor();
  await dialog.getByText(/Arzttermin.*17:00/).first().waitFor();
  assert.deepEqual(f.decisionWrites,[]);
  assert.deepEqual(f.calendarWrites,[]);
  const select=dialog.locator('select[name=targetId]');
  assert.equal(await select.inputValue(),'');
  const confirm = dialog.getByRole('button',{name:'Ausgewählte Entscheidung bestätigen'});
  assert.equal(await confirm.isDisabled(),true);
  const selectorVisible = await select.evaluate(el=>{
    const box=el.getBoundingClientRect(), foot=el.closest('dialog').querySelector('.dialog-foot').getBoundingClientRect();
    return box.bottom<=foot.top && document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)===el;
  });
  assert.equal(selectorVisible,true);
  await select.focus(); await select.press('Enter');
  assert.deepEqual(f.decisionWrites,[]);
  await select.selectOption(f.doctor.id);
  assert.equal(await confirm.isDisabled(),false);
  await dialog.getByRole('button',{name:'Ausgewählte Entscheidung bestätigen'}).click();
  await f.page.getByText(/Bestehender Termin abgeglichen/).waitFor();
  assert.equal(f.decisionWrites.length,1);
  assert.equal(f.doctor.fields.time,'17:00');assert.equal(f.doctor.fields.title,'Arzttermin');
  assert.deepEqual(f.doctor.fields.caseIds,['case-test']);assert.deepEqual(f.doctor.fields.personIds,['person-test']);
  assert.equal(f.doctor.fields.notes,'Eigene Notiz');
  await f.page.getByRole('button',{name:'Vorschlag und Quelle prüfen'}).waitFor({state:'detached'});
  assert.deepEqual(f.calendarWrites,[]);
  await f.page.getByRole('button',{name:'Aktualisieren',exact:true}).click();
  await f.page.getByRole('button',{name:'Vorschlag und Quelle prüfen'}).waitFor({state:'detached'});
  assert.equal(f.decisionWrites.length,1);assert.deepEqual(f.errors,[]);
});

test('declining a changed mail leaves the 16:00 record untouched and the proposal closed',async t=>{
  const f=await fixture(t,false,'conflict');
  await openMailConflict(f);
  await f.page.locator('dialog').getByRole('button',{name:'Vorschlag verwerfen'}).click();
  await f.page.getByRole('button',{name:'Vorschlag und Quelle prüfen'}).waitFor({state:'detached'});
  assert.equal(f.decisionWrites.length,1);assert.equal(f.decisionWrites[0].p_decision,'dismiss');
  assert.equal(f.doctor.fields.time,'16:00');assert.equal(f.doctor.revision,4);
  assert.deepEqual(f.calendarWrites,[]);assert.deepEqual(f.errors,[]);
});

test('explicit cancellation is shown for review but never writes or deletes a calendar entry',async t=>{
  const f=await fixture(t,false,'conflict-cancel');
  await openMailConflict(f);
  const dialog=f.page.locator('dialog');
  await dialog.getByText(/LifeCase ändert oder löscht keinen Termin/).waitFor();
  assert.equal(await dialog.locator('[type=submit]').count(),0);
  assert.deepEqual(f.decisionWrites,[]);assert.equal(f.doctor.fields.time,'16:00');
  assert.deepEqual(f.errors,[]);
});


test('a failed connected calendar review is visibly incomplete and does not allow confirming a potential duplicate',async t=>{
  const f=await fixture(t,false,'conflict-partial');
  await openMailConflict(f);
  const dialog=f.page.locator('dialog');
  await dialog.getByText(/Mindestens ein verbundener Kalender konnte nicht abgeglichen/).waitFor();
  assert.equal(await dialog.locator('[type=submit]').count(),0);
  assert.deepEqual(f.decisionWrites,[]);assert.equal(f.doctor.fields.time,'16:00');
});

test('reviewing a mail beyond the home calendar cache fetches the proposal week and blocks a duplicate external appointment',async t=>{
  const f=await fixture(t,false,'conflict-future');
  await openMailConflict(f);
  const dialog=f.page.locator('dialog');
  await dialog.getByText(/Vorhanden: Arzttermin.*16:00.*Outlook-Kalender/).waitFor();
  assert.ok(f.calendarRequests.some(request=>request.from<=f.farFuture && request.through>=f.farFuture));
  assert.equal(await dialog.locator('[type=submit]').count(),0);
  assert.deepEqual(f.decisionWrites,[]);
});

test('an explicit document deadline offers a meaningful editable title and does not save on recognition',async t=>{
  const f=await fixture(t,false,'scan');
  await documentScan(f,'Bitte reichen Sie das Formular spätestens am '+f.future+' ein.');
  await f.page.getByLabel('Fristdatum').waitFor();
  assert.equal(await f.page.locator('#scan-rows input[name=title]').inputValue(),'Das Formular einreichen');
  assert.equal(await f.page.getByLabel('Fristdatum').inputValue(),f.future);
  assert.deepEqual(f.scanWrites,[]);
  assert.deepEqual(f.errors,[]);
});

test('EML import offers a dated, source-linked task draft, never saves that task without review',async t=>{
  const f=await fixture(t,false,'scan');
  await f.page.getByRole('button',{name:'Mehr',exact:true}).click();
  await f.page.locator('[data-view="Posteingang"]:visible').first().click();
  await f.page.getByRole('button',{name:'.eml importieren'}).click();
  const body='Bitte reichen Sie das Formular spätestens am '+f.future+' ein.';
  const eml='From: Example <sender@example.org>\r\nTo: Demo <demo@example.org>\r\nSubject: Testdossier\r\nDate: Wed, 23 Dec 2026 12:00:00 +0100\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\n'+body+'\r\n';
  await f.page.locator('[name=mailFile]').setInputFiles({name:'fixture.eml',mimeType:'message/rfc822',buffer:Buffer.from(eml)});
  await f.page.getByRole('button',{name:'Nachricht öffnen'}).click();
  await f.page.locator('select[name=caseId]').selectOption(f.caseId);
  await f.page.locator('[name=original]').uncheck();
  await f.page.locator('[name=task]').check();
  await f.page.getByRole('button',{name:'Im Dossier speichern'}).click();
  await f.page.locator('dialog form [name=kind]').waitFor();
  assert.equal(await f.page.locator('dialog form [name=title]').inputValue(),'Das Formular einreichen');
  assert.equal(await f.page.locator('dialog form [name=date]').inputValue(),f.future);
  assert.match(await f.page.locator('dialog form [name=notes]').inputValue(),/Bitte reichen Sie das Formular/);
  assert.equal(f.scanWrites.length,1);
  assert.equal(f.scanWrites[0].section,'Beweismittel');
  assert.deepEqual(f.scanWrites[0].fields.caseIds,[f.caseId]);
  assert.deepEqual(f.calendarWrites,[]);
  assert.deepEqual(f.errors,[]);
});

test('mobile weekly calendar separates shifts and real lunch, keeps free notes visible and warns only about true conflicts', async t => {
  const f=await fixture(t,false,'shift-conflicts');
  const nav=f.page.getByRole('navigation',{name:'Mobile Navigation'});
  await nav.locator('[data-view="Meine Woche"]').click();
  const rows=f.page.locator('.planner-entry');
  const entry=name=>rows.filter({hasText:name});
  await entry('Schicht Vormittag').waitFor();
  await entry('Mittagspause').waitFor();
  assert.doesNotMatch(await entry('Schicht Vormittag').innerText(),/Knapp|Überschneidung/);
  assert.doesNotMatch(await entry('Mittagspause').innerText(),/Knapp|Überschneidung/);
  assert.doesNotMatch(await entry('Unverbindliche Notiz').innerText(),/Knapp|Überschneidung/);
  assert.match(await entry('Schicht Nachmittag').innerText(),/Überschneidung/);
  assert.match(await entry('Gleichzeitiger Termin').innerText(),/Überschneidung/);
  assert.equal(await entry('Mittagspause').getAttribute('data-week-lane'),'work');
  assert.deepEqual(f.calendarWrites,[]); assert.deepEqual(f.errors,[]);
});


test('assistant model cannot turn a read-only question into a task write', async t => {
  const f=await fixture(t,false,'ai-safety');
  await f.ask('Muss ich morgen die Rechnung bezahlen?');
  await f.page.getByText(/Ich habe nichts geändert/).waitFor();
  assert.deepEqual(f.assistantWrites,[]);
  assert.deepEqual(f.calendarWrites,[]);
  assert.equal(f.AI.length,1);
  assert.deepEqual(f.errors,[]);
});

test('contradictory generated appointment remains an unsaved corrected review', async t => {
  const f=await fixture(t,false,'ai-safety');
  await f.ask('Trage die Besprechung am 12.01.2027 um 16 Uhr ein');
  await f.page.locator('input[name=date]').waitFor();
  assert.equal(await f.page.locator('input[name=date]').inputValue(),'2027-01-12');
  assert.equal(await f.page.locator('input[name=time]').inputValue(),'16:00');
  assert.equal(await f.page.locator('input[name=location]').inputValue(),'');
  assert.deepEqual(f.assistantWrites,[]);
  assert.deepEqual(f.calendarWrites,[]);
  assert.deepEqual(f.errors,[]);
});


test('natural indirect question and decision check use existing records; 16 Uhr stays distinct from mail 17 Uhr',async t=>{
  const f=await fixture(t,false,'conflict');
  await f.ask('Habe ich heute um 16 Uhr einen Arzttermin?');
  const page=f.page;
  const answer=page.getByText(/Um 16:00 Uhr passende Kalendereinträge/).first();
  await answer.waitFor();
  const text=await answer.innerText();
  assert.match(text,/16:00 bis 16:30.*Arzttermin/);
  assert.doesNotMatch(text,/Bestätigter Termin|Schicht Testfiliale/);
  await page.getByRole('textbox',{name:'Deine Nachricht'}).fill('Gibt es etwas, das ich noch entscheiden muss?');
  await page.getByRole('button',{name:'Nachricht senden'}).click();
  await page.getByText(/Vorhanden: .*16:00.*Neu: .*17:00/).waitFor();
  assert.deepEqual(f.AI,[]);
  assert.deepEqual(f.decisionWrites,[]);
  assert.deepEqual(f.calendarWrites,[]);
  assert.equal(f.doctor.fields.time,'16:00');
  assert.deepEqual(f.errors,[]);
});

test('remaining-day and future-next question handle Swiss midnight and do not invent results',async t=>{
  const f=await fixture(t,false,'context-queries','confirmed');
  const page=f.page;
  await f.ask('Was steht heute noch an?');
  const bubble=page.getByText(/Heute noch geplant oder offen/).first();
  await bubble.waitFor();
  const first=await bubble.innerText();
  assert.doesNotMatch(first,/Schicht Testfiliale|Bestätigter Termin/);
  await page.getByRole('textbox',{name:'Deine Nachricht'}).fill('Wann ist mein nächster Termin?');
  await page.getByRole('button',{name:'Nachricht senden'}).click();
  const next=page.getByText(/Nächster bekannter Termin bis/).first();
  await next.waitFor();
  assert.match(await next.innerText(),/14:00.*Standortgespräch/);
  await page.getByRole('textbox',{name:'Deine Nachricht'}).fill('Wann arbeite ich morgen?');
  await page.getByRole('button',{name:'Nachricht senden'}).click();
  const work=page.getByText(/Deine eingetragenen Arbeitsschichten/).first();
  await work.waitFor();
  assert.match(await work.innerText(),/10:30 bis 18:00.*Filiale Morgen/);
  assert.doesNotMatch(await work.innerText(),/Über Arbeit sprechen|Standortgespräch/);
  assert.equal(f.AI.length,0);
  assert.deepEqual(f.assistantWrites,[]);
  assert.deepEqual(f.calendarWrites,[]);
  assert.deepEqual(f.errors,[]);
});

test('Swiss weekly scope, next doctor and concrete overlap answers in mobile chat use only local calendar sources',async t=>{
  const f=await fixture(t,false,'context-queries','confirmed');
  const page=f.page;
  await f.ask('Wann ist mein nächster Arzttermin?');
  const doctor=page.getByText(/Nächster bekannter Arzttermin bis/).first();
  await doctor.waitFor();
  assert.match(await doctor.innerText(),/07.12.2026.*09:00.*Arzttermin DEMO/);
  assert.doesNotMatch(await doctor.innerText(),/Standortgespräch|Arbeit kommende Woche/);
  const ask=async text=>{await page.getByRole('textbox',{name:'Deine Nachricht'}).fill(text);await page.getByRole('button',{name:'Nachricht senden'}).click();};
  await ask('Wann arbeite ich nächste Woche?');
  const work=page.getByText(/07.12.2026 bis 13.12.2026.*Deine eingetragenen Arbeitsschichten/s).first();
  await work.waitFor();
  assert.match(await work.innerText(),/08:00 bis 12:00.*Arbeit kommende Woche/);
  assert.doesNotMatch(await work.innerText(),/Filiale Morgen|Arzttermin DEMO/);
  await ask('Welche Termine überschneiden sich nächste Woche?');
  const overlap=page.getByText(/Überschneidung: .*Arbeit kommende Woche.*Arzttermin DEMO/).first();
  await overlap.waitFor();
  assert.match(await overlap.innerText(),/1 bekannte Zeitkonflikte/);
  assert.doesNotMatch(await overlap.innerText(),/Nicht in dieser Kalenderwoche/);
  assert.equal(f.AI.length,0);
  assert.deepEqual(f.assistantWrites,[]);
  assert.deepEqual(f.calendarWrites,[]);
  assert.deepEqual(f.decisionWrites,[]);
  assert.deepEqual(f.errors,[]);
});

test('preparation and dossier questions show only documented scope and require a separate open action',async t=>{
  const f=await fixture(t,false,'context-queries','confirmed');
  const page=f.page;
  await f.ask('Gibt es offene Aufgaben für Dossier Ausbildung?');
  await page.getByText(/Aufgabe ohne Datum DEMO · Ohne Datum/).waitFor();
  await page.getByRole('textbox',{name:'Deine Nachricht'}).fill('Was muss ich für Dossier Ausbildung vorbereiten?');
  await page.getByRole('button',{name:'Nachricht senden'}).click();
  const prep=page.getByText(/Mögliche Terminvorbereitung/).first();
  await prep.waitFor();
  assert.match(await prep.innerText(),/Standortgespräch/);
  assert.match(await prep.innerText(),/Verknüpfte Unterlage DEMO/);
  assert.doesNotMatch(await prep.innerText(),/Andere Unterlage DEMO|Über Arbeit sprechen/);
  assert.deepEqual(f.assistantWrites,[]);
  await page.getByRole('button',{name:/Vorbereiten · .*Standortgespräch/}).click();
  await page.getByRole('heading',{name:'Vorbereitung',exact:true}).waitFor();
  assert.deepEqual(f.AI,[]);
  assert.deepEqual(f.assistantWrites,[]);
  assert.deepEqual(f.calendarWrites,[]);
  assert.deepEqual(f.errors,[]);
});

test('indirect dictated information requests are answered locally and not turned into a model write',async t=>{
  const f=await fixture(t,false,'ai-safety');
  await f.ask('Kannst du bitte kontrollieren, ob ich morgen um 16 Uhr eine Besprechung eintragen muss?');
  await f.page.getByText(/Um 16:00 Uhr keinen passenden Termin/).waitFor();
  assert.deepEqual(f.AI,[]);
  assert.deepEqual(f.assistantWrites,[]);
  assert.deepEqual(f.calendarWrites,[]);
  assert.deepEqual(f.errors,[]);
});

async function mailActionReview(f) {
  await f.page.getByRole('button',{name:'Mehr',exact:true}).click();
  await f.page.locator('[data-view="Entscheidungen"]:visible').first().click();
  await f.page.getByRole('heading',{name:'Handlungsbedarf aus E-Mails'}).waitFor();
  await f.page.getByRole('heading',{name:'Offene Zusagen'}).waitFor();
}
test('incoming mail action is reviewed with exact date, source, and selected dossier before atomic task creation',async t=>{
  const f=await fixture(t,false,'mail-actions');
  await f.page.getByText(/1 E-Mail-Aufgabe prüfen/).waitFor();
  await mailActionReview(f);
  const card=f.page.locator('.mail-action-card');
  await card.getByRole('heading',{name:'Formular einreichen'}).waitFor();
  await f.page.getByText('Bestätigung DEMO').waitFor();
  await card.locator('summary').click();
  assert.match(await card.locator('blockquote').textContent(),/<img src=x onerror=alert\(1\)>/);
  assert.equal(await card.locator('blockquote img').count(),0);
  assert.deepEqual(f.mailActionWrites,[]);
  await card.getByRole('button',{name:'Aufgabe prüfen'}).click();
  const form=f.page.locator('dialog form');
  assert.equal(await form.locator('[name=actionTitle]').inputValue(),'Formular einreichen');
  assert.equal(await form.locator('[name=actionDate]').inputValue(),'2027-01-10');
  await form.locator('[name=actionTitle]').fill('Geprüftes Formular einreichen');
  await form.locator('[name=actionDate]').fill('2027-01-11');
  await form.locator('[name=actionKind]').selectOption('Frist');
  await form.locator('[name=actionCaseId]').selectOption(f.caseId);
  assert.deepEqual(f.mailActionWrites,[]);
  await form.getByRole('button',{name:'Aufgabe speichern'}).click();
  await f.page.getByText('Aufgabe übernommen.').waitFor();
  assert.equal(f.mailActionWrites.length,1);
  assert.deepEqual(f.mailActionWrites[0].p_fields,{title:'Geprüftes Formular einreichen',date:'2027-01-11',kind:'Frist',caseIds:[f.caseId]});
  assert.equal(f.mailActionTaskRows.length,1);
  assert.equal(await card.count(),0);
  await f.page.getByText('Bestätigung DEMO').waitFor();
  assert.deepEqual(f.writes,[]);
  assert.deepEqual(f.errors,[]);
});
test('an undated mail action never invents a deadline and dismissing does not create a task',async t=>{
  const f=await fixture(t,false,'mail-actions-undated');
  await mailActionReview(f);
  const card=f.page.locator('.mail-action-card');
  await card.getByText('Kein eindeutiges Datum').waitFor();
  await card.getByRole('button',{name:'Aufgabe prüfen'}).click();
  const form=f.page.locator('dialog form');
  assert.equal(await form.locator('[name=actionDate]').inputValue(),'');
  await form.locator('[name=actionKind]').selectOption('Frist');
  await form.getByRole('button',{name:'Aufgabe speichern'}).click();
  assert.deepEqual(f.mailActionWrites,[]);
  await form.getByRole('button',{name:'Abbrechen'}).click();
  await card.getByRole('button',{name:'Ignorieren'}).click();
  await f.page.getByText('Vorschlag wird nicht weiter verfolgt.').waitFor();
  assert.equal(f.mailActionWrites.length,1);
  assert.equal(f.mailActionWrites[0].p_decision,'dismiss');
  assert.deepEqual(f.mailActionTaskRows,[]);
  assert.deepEqual(f.writes,[]);
});
test('accepting an undated mail action creates only an undated task',async t=>{
  const f=await fixture(t,false,'mail-actions-undated');
  await mailActionReview(f);
  await f.page.locator('.mail-action-card').getByRole('button',{name:'Aufgabe prüfen'}).click();
  await f.page.locator('dialog form').getByRole('button',{name:'Aufgabe speichern'}).click();
  await f.page.getByText('Aufgabe übernommen.').waitFor();
  assert.equal(f.mailActionWrites[0].p_fields.date,'');
  assert.equal(f.mailActionWrites[0].p_fields.kind,'Aufgabe');
  assert.equal(f.mailActionTaskRows[0].fields.date,'');
});
test('stale or duplicate mail action acceptance fails safely; no direct writes and proposal remains visible',async t=>{
  for (const mode of ['mail-actions-duplicate','mail-actions-stale']) {
    const f=await fixture(t,false,mode);
    await mailActionReview(f);
    const card=f.page.locator('.mail-action-card');
    await card.getByRole('button',{name:'Aufgabe prüfen'}).click();
    const form=f.page.locator('dialog form');
    await form.getByRole('button',{name:'Aufgabe speichern'}).click();
    await form.locator('.form-error:not([hidden])').waitFor();
    assert.equal(f.mailActionWrites.length,1);
    assert.deepEqual(f.mailActionTaskRows,[]);
    assert.deepEqual(f.writes,[]);
    await form.getByRole('button',{name:'Abbrechen'}).click();
    await card.waitFor();
  }
});
test('failed mail actions authorization does not expose source or allow a task; old follow-ups stay available',async t=>{
  const f=await fixture(t,false,'mail-actions-auth');
  await mailActionReview(f);
  await f.page.getByText('Der Zugriff wurde verweigert. Prüfe deine Anmeldung.').waitFor();
  assert.equal(await f.page.locator('.mail-action-card').count(),0);
  await f.page.getByText('Bestätigung DEMO').waitFor();
  assert.deepEqual(f.mailActionWrites,[]);
  assert.deepEqual(f.mailActionTaskRows,[]);
});

test('marking the requested action as already completed consumes only the suggestion and preserves existing promises',async t=>{
  const f=await fixture(t,false,'mail-actions');
  await mailActionReview(f);
  await f.page.locator('.mail-action-card').getByRole('button',{name:'Bereits erledigt'}).click();
  await f.page.getByText('Handlungsbedarf als erledigt markiert.').waitFor();
  assert.equal(f.mailActionWrites[0].p_decision,'complete');
  assert.deepEqual(f.mailActionTaskRows,[]);
  await f.page.getByText('Bestätigung DEMO').waitFor();
  assert.deepEqual(f.writes,[]);
});

test('mobile editor recovers uncertain creation without duplicate, retains selected original on failed reservation',async t=>{
  const f=await fixture(t,false,'reliability');
  const page=f.page;
  await page.getByRole('button',{name:'Erfassen',exact:true}).click();
  await page.getByRole('dialog').getByRole('button',{name:'Aufgabe',exact:true}).click();
  const form=page.locator('dialog form');
  await form.locator('[name=title]').fill('Testaufgabe mit Original');
  await form.locator('[name=originals]').setInputFiles({name:'fixture.txt',mimeType:'text/plain',buffer:Buffer.from('Synthetic evidence')});
  await form.getByRole('button',{name:'Speichern',exact:true}).click();
  await form.locator('.form-error:visible').waitFor();
  assert.equal(await form.locator('[name=title]').inputValue(),'Testaufgabe mit Original');
  await form.getByRole('button',{name:'Speichern',exact:true}).click();
  await page.getByRole('heading',{name:'Originaldateien noch nicht vollständig gespeichert'}).waitFor();
  await page.getByText('fixture.txt',{exact:true}).waitFor();
  assert.equal(f.recoveryIds.length,2);
  assert.equal(f.recoveryIds[0],f.recoveryIds[1]);
  await page.getByRole('button',{name:'Offene Dateien erneut versuchen'}).click();
  await page.getByText('Eintrag gespeichert.',{exact:true}).waitFor();
  assert.equal(f.recoveryIds.length,2);
  assert.equal(f.recoveryFileIds.length,2);
  assert.equal(f.recoveryFileIds[0],f.recoveryFileIds[1]);
  assert.ok(f.recoveryFile.uploaded_at);
  assert.deepEqual(f.errors,[]);
});

test('stale quick-capture intake reports the actual moved appointment, never claims it was saved at the old time',async t=>{
  const f=await fixture(t,false,'stale-intake');
  const page=f.page;
  await page.getByRole('button',{name:'Erfassen',exact:true}).click();
  await page.locator('[data-capture-kind="Termin"]').click();
  await page.getByRole('textbox',{name:'Termin in einem Satz'}).fill('Morgen um 15:30 Kontrolltermin');
  await page.getByRole('button',{name:'Termin speichern',exact:true}).click();
  await page.getByRole('heading',{name:'Vorhandenen Termin prüfen'}).waitFor();
  await page.getByText(/17:00.*nichts wurde überschrieben/).waitFor();
  assert.equal(await page.getByRole('heading',{name:'Termin erfasst'}).count(),0);
  await page.getByRole('button',{name:'Termin öffnen'}).waitFor();
  assert.equal(f.scanWrites.length,1);
  assert.equal(f.scanWrites[0].fields.time,'17:00');
  assert.deepEqual(f.errors,[]);
});

async function planInput(f,text) {
  await f.page.getByRole('button',{name:'Mehr',exact:true}).click();
  await f.page.locator('[data-view="Scannen"]:visible').first().click();
  await f.page.getByRole('button',{name:'Arbeitsplan hochladen',exact:true}).click();
  if(text)await f.page.getByLabel('Text einfügen').fill(text);
}
test('workplan replacement explicitly selects one exact local shift revision and skips identical old-source shift',async t=>{
  const f=await fixture(t,false,'workplan-update');
  await planInput(f,'Mein Arbeitsplan\n'+f.future+' 10:00–18:00\n'+f.secondFuture+' 10:30–18:00');
  await f.page.getByRole('button',{name:'Schichten erkennen und übernehmen'}).click();
  await f.page.getByRole('heading',{name:'Schichten prüfen'}).waitFor();
  assert.equal(await f.page.locator('[name=planAction]').inputValue(),'');
  await f.page.getByText(/Wird nicht erneut angelegt/).waitFor();
  assert.deepEqual(f.scanWrites,[]);assert.deepEqual(f.planPatches,[]);
  await f.page.locator('[name=planAction]').selectOption('replace:'+f.planOldId);
  await f.page.getByRole('button',{name:'In LifeCase speichern'}).click();
  await f.page.getByText(/1 aktualisierte Schicht · 1 bereits vorhanden/).waitFor();
  assert.deepEqual(f.scanWrites,[]);assert.equal(f.planPatches.length,1);
  const {id,revision,patch}=f.planPatches[0];assert.equal(id,'eq.'+f.planOldId);assert.equal(revision,'eq.9');
  assert.equal(patch.fields.time,'10:00');assert.equal(patch.fields.endTime,'18:00');
  assert.equal(patch.fields.title,'Filiale Demo');assert.equal(patch.fields.location,'Ort Demo');assert.match(patch.fields.notes,/Bestehende Notiz/);
  assert.deepEqual(patch.fields.caseIds,[f.caseId]);assert.deepEqual(patch.fields.personIds,['person-demo']);
});
test('workplan explicit separate shift creates one stable slot, and stale replacement never falls back to insert',async t=>{
  const f=await fixture(t,false,'workplan-separate');
  await planInput(f,'Mein Arbeitsplan\n'+f.future+' 18:00–20:00');
  await f.page.getByRole('button',{name:'Schichten erkennen und übernehmen'}).click();
  await f.page.getByRole('heading',{name:'Schichten prüfen'}).waitFor();
  await f.page.locator('[name=planAction]').selectOption('separate');
  await f.page.getByRole('button',{name:'In LifeCase speichern'}).click();
  await f.page.getByText('Ein Eintrag wurde im Kalender gespeichert.').waitFor();
  assert.equal(f.scanWrites.length,1);assert.match(f.scanWrites[0].fields.intakeKey,/^plan-v2:/);assert.deepEqual(f.planPatches,[]);
  const stale=await fixture(t,false,'workplan-stale');
  await planInput(stale,'Mein Arbeitsplan\n'+stale.future+' 10:00–18:00');
  await stale.page.getByRole('button',{name:'Schichten erkennen und übernehmen'}).click();
  await stale.page.getByRole('heading',{name:'Schichten prüfen'}).waitFor();
  await stale.page.locator('[name=planAction]').selectOption('replace:'+stale.planOldId);
  await stale.page.getByRole('button',{name:'In LifeCase speichern'}).click();
  await stale.page.getByText(/anderen Gerät geändert/).waitFor();
  assert.deepEqual(stale.scanWrites,[]);assert.equal(stale.planPatches.length,1);
});
test('workplan review separates meeting and pause and omits cancelled/free rows before any calendar writes',async t=>{
  const f=await fixture(t,false,'workplan-mixed');
  await planInput(f,'Mein Arbeitsplan\n'+f.future+' 10:30–18:00 Pause 12:00–13:00\n'+f.secondFuture+' Gespräch 15:00–16:00\n'+f.farFuture+' frei (09:00–18:00)');
  await f.page.getByRole('button',{name:'Schichten erkennen und übernehmen'}).click();
  await f.page.getByRole('heading',{name:'Schichten prüfen'}).waitFor();
  assert.deepEqual(f.scanWrites,[]);await f.page.getByText(/Freier, abgesagter/).waitFor();
  assert.deepEqual(await f.page.locator('#scan-rows > fieldset').evaluateAll(nodes=>nodes.map(node=>node.dataset.scanKind)),['Schicht','Pause','Termin']);
  await f.page.getByLabel('Filiale / Ort der Schichten').fill('Filiale DEMO');
  const meeting=f.page.locator('#scan-rows > fieldset').nth(2);
  await meeting.getByLabel('Ort des Termins (optional)').fill('Besprechungsraum DEMO');
  await meeting.getByLabel('Art des Eintrags').selectOption('Pause');
  await meeting.getByLabel('Art des Eintrags').selectOption('Termin');
  await f.page.getByRole('button',{name:'In LifeCase speichern'}).click();
  await f.page.getByText(/3 neue Einträge/).waitFor();
  assert.deepEqual(f.scanWrites.map(row=>row.fields.kind),['Schicht','Pause','Termin']);
  assert.deepEqual(f.scanWrites.map(row=>row.fields.location),['Filiale DEMO','Filiale DEMO','Besprechungsraum DEMO']);
});
test('reviewed split workplan shows correct lunch and different-source replay does not duplicate either segment',async t=>{
  const f=await fixture(t,false,'workplan-split');
  await planInput(f,'Mein Arbeitsplan\n'+f.future+' 10:30–12:00 / 13:00–18:00');
  await f.page.getByRole('button',{name:'Schichten erkennen und übernehmen'}).click();
  await f.page.getByRole('heading',{name:'Schichten prüfen'}).waitFor();
  await f.page.getByText(/Mittagspause 12:00–13:00/).waitFor();
  assert.deepEqual(f.scanWrites,[]);
  await f.page.getByRole('button',{name:'In LifeCase speichern'}).click();
  await f.page.getByText(/2 neue Einträge/).waitFor();
  assert.equal(f.scanWrites.length,2);
  await planInput(f,'Mein Arbeitsplan\n'+f.future+' 10:30–12:00 und 13:00–18:00');
  await f.page.getByRole('button',{name:'Schichten erkennen und übernehmen'}).click();
  await f.page.getByRole('heading',{name:'Schichten prüfen'}).waitFor();
  assert.equal(await f.page.getByText(/Wird nicht erneut angelegt/).count(),2);
  await f.page.getByRole('button',{name:'In LifeCase speichern'}).click();
  await f.page.getByText(/2 bereits vorhanden/).waitFor();
  assert.equal(f.scanWrites.length,2);
});
test('text PDF workplan is read locally and always reviewed before saving',async t=>{
  const f=await fixture(t,false,'workplan-pdf');
  await planInput(f,'');
  const pdf=new jsPDF();pdf.text('Mein Arbeitsplan',20,20);pdf.text(f.future+' 10:30-18:00',20,35);
  await f.page.locator('dialog [name=image]').setInputFiles({name:'Arbeitsplan.pdf',mimeType:'application/pdf',buffer:Buffer.from(pdf.output('arraybuffer'))});
  await f.page.getByRole('button',{name:'Schichten erkennen und übernehmen'}).click();
  await f.page.getByRole('heading',{name:'Schichten prüfen'}).waitFor();
  await f.page.getByText(/PDF-Text kann bei Tabellen Spalten verschieben/).waitFor();
  assert.deepEqual(f.scanWrites,[]);
  assert.equal(await f.page.locator('#scan-rows [name=time]').inputValue(),'10:30');
  await f.page.locator('[name=keepOriginal]').uncheck();
  await f.page.getByRole('button',{name:'In LifeCase speichern'}).click();
  await f.page.getByText('Ein Eintrag wurde im Kalender gespeichert.').waitFor();
  assert.equal(f.scanWrites.length,1);assert.equal(f.scanWrites[0].fields.kind,'Schicht');
});

test('an exact cancelled old-source plan slot remains unchanged after review',async t=>{
  const f=await fixture(t,false,'workplan-inactive');
  await planInput(f,'Mein Arbeitsplan\n'+f.future+' 09:00–17:00');
  await f.page.getByRole('button',{name:'Schichten erkennen und übernehmen'}).click();
  await f.page.getByRole('heading',{name:'Schichten prüfen'}).waitFor();
  await f.page.getByText(/archiviert, abgesagt oder nicht mehr offen/).waitFor();
  assert.deepEqual(f.scanWrites,[]);assert.deepEqual(f.planPatches,[]);
  await f.page.getByRole('button',{name:'In LifeCase speichern'}).click();
  await f.page.getByText(/1 nicht offener Eintrag unverändert/).waitFor();
  assert.deepEqual(f.scanWrites,[]);assert.deepEqual(f.planPatches,[]);
});

test('home shortcuts lead to the selected action or due promise lane without writes',async t=>{
  const f=await fixture(t,false,'mail-actions-due');
  const p=f.page;
  const mail=p.getByRole('button',{name:'1 E-Mail-Aufgabe prüfen'});
  await mail.waitFor();
  await p.getByRole('button',{name:'1 fällige Zusage prüfen'}).waitFor();
  await mail.click();
  await p.locator('.mail-action-card').waitFor();
  assert.ok(await p.locator('.mail-action-card').evaluate(e=>e.getBoundingClientRect().top < document.querySelector('.decision-card').getBoundingClientRect().top));
  await p.getByRole('navigation',{name:'Mobile Navigation'}).getByRole('button',{name:'Home',exact:true}).click();
  await p.getByRole('button',{name:'1 fällige Zusage prüfen'}).click();
  await p.locator('.followup-card').waitFor();
  assert.ok(await p.locator('.followup-card').evaluate(e=>e.getBoundingClientRect().top < document.querySelector('.decision-card').getBoundingClientRect().top));
  assert.deepEqual(f.mailActionWrites,[]);assert.deepEqual(f.calendarWrites,[]);assert.deepEqual(f.writes,[]);
});
test('preparation answers do not append unrelated appointment prompts and linked context precedes manual writing',async t=>{
  const f=await fixture(t,false,'context-queries','confirmed');const p=f.page;
  await f.ask('Was muss ich für Dossier Ausbildung vorbereiten?');
  await p.getByText(/Mögliche Terminvorbereitung/).first().waitFor();
  assert.equal(await p.getByText('Ein Mailtermin braucht deine Prüfung:').count(),0);
  await p.getByRole('button',{name:/Vorbereiten · .*Standortgespräch/}).click();
  const d=p.locator('dialog');
  await d.getByRole('heading',{name:'Vorbereitung',exact:true}).waitFor();
  const doc=d.getByRole('button',{name:'Verknüpfte Unterlage DEMO'});
  const task=d.getByRole('button',{name:'Aufgabe ohne Datum DEMO'});
  for(const link of [doc,task]){
    assert.equal(await link.evaluate(el=>{
      const r=el.getBoundingClientRect(), foot=el.closest('dialog').querySelector('.dialog-foot').getBoundingClientRect();
      return r.bottom<=foot.top && r.top<el.closest('dialog').querySelector('textarea[name=notes]').getBoundingClientRect().top;
    }),true);
  }
  assert.deepEqual(f.AI,[]);assert.deepEqual(f.assistantWrites,[]);assert.deepEqual(f.calendarWrites,[]);
});

test('existing administrative changes prompt for exact local record and review, not duplicate or unrelated writes',async t=>{
  const f=await fixture(t,false,'existing-actions');
  await f.ask('Verschiebe meinen Arzttermin am '+f.future+' von 16 auf 17');
  await f.page.getByText(/Bitte prüfe die Änderung:/).waitFor();
  await f.page.getByText(/16:00 → .*17:00/).waitFor();
  assert.equal(f.AI.length,0);assert.deepEqual(f.assistantWrites,[]);
  await f.page.getByRole('button',{name:'Änderung prüfen'}).click();
  // Opening the review form is not a write; new start and preserved duration.
  await f.page.locator('dialog [name=time]').waitFor();
  assert.equal(await f.page.locator('dialog [name=time]').inputValue(),'17:00');
  assert.equal(await f.page.locator('dialog [name=endTime]').inputValue(),'17:30');
  assert.deepEqual(f.assistantWrites,[]);
  assert.deepEqual(f.errors,[]);
});
test('existing task completion and misclassified unrelated shopping stay unsaved in real mobile UI',async t=>{
  const f=await fixture(t,false,'existing-actions');
  await f.ask('Die Rechnung habe ich bezahlt');
  await f.page.getByText(/Rechnung bezahlen.*Offen → Erledigt/).waitFor();
  assert.equal(f.AI.length,0);assert.deepEqual(f.assistantWrites,[]);
  await f.page.getByRole('textbox',{name:'Deine Nachricht'}).fill('Das war ein langer Tag.');
  await f.page.getByRole('button',{name:'Nachricht senden'}).click();
  await f.page.getByText(/Meinst du eine Änderung an deiner Einkaufsliste/).waitFor();
  assert.deepEqual(f.assistantWrites,[]);assert.deepEqual(f.errors,[]);
});

test('ambiguous appointment and existing case note expose a local choice or preserved literal note',async t=>{
  const f=await fixture(t,false,'existing-actions');
  await f.ask('Verschiebe meinen Arzttermin am '+f.future+' auf 17 Uhr');
  await f.page.getByText(/Welchen dieser bestehenden Einträge meinst du/).waitFor();
  await f.page.getByRole('button',{name:/Prüfen · Arzttermin.*16:00/}).waitFor();
  await f.page.getByRole('button',{name:/Prüfen · Arzttermin.*18:00/}).waitFor();
  assert.deepEqual(f.assistantWrites,[]);
  await f.page.getByRole('textbox',{name:'Deine Nachricht'}).fill('Schreib beim Fall Ausbildung dazu, dass ich Unterlagen morgen sende');
  await f.page.getByRole('button',{name:'Nachricht senden'}).click();
  await f.page.getByText(/Notiz ergänzen: dass ich Unterlagen morgen sende/).waitFor();
  await f.page.getByRole('button',{name:'Änderung prüfen'}).click();
  assert.equal(await f.page.locator('dialog [name=notes]').inputValue(),'Bisherige Notiz\n\ndass ich Unterlagen morgen sende');
  assert.deepEqual(f.assistantWrites,[]);assert.equal(f.AI.length,0);assert.deepEqual(f.errors,[]);
});

test('home leads with the next entry and its week strip opens the chosen calendar day', async t => {
  const f = await fixture(t, false, true, 'confirmed');
  const {page} = f;
  const week = page.getByRole('navigation',{name:'Diese Woche'});
  await week.locator('[aria-current=date]').waitFor();
  assert.equal(await week.locator('[aria-current=date]').getAttribute('data-calendar-date'), '2026-12-02');
  assert.ok((await page.locator('.home-head h1').innerText()).length > 3);
  await week.getByRole('button',{name:/3\. Dezember/}).click();
  await page.getByRole('heading',{name:'Kalender',exact:true,level:1}).waitFor();
  assert.equal(await page.locator('.day[aria-pressed=true]').getAttribute('data-day'),'2026-12-03');
  assert.deepEqual(f.calendarWrites,[]);
  assert.deepEqual(f.errors,[]);
});

test('mail appointment review prefills old blank location from its evidence and fits mobile native date/time fields', async t=>{
  const f=await fixture(t,false,'location-mail');
  await openMailConflict(f);
  const dialog=f.page.locator('dialog');
  const location=dialog.locator('[name=location]');
  assert.equal(await location.inputValue(),'Beispielstrasse 1, 5000 Aarau');
  assert.equal(await dialog.locator('[name=time]').inputValue(),'14:00');
  await dialog.getByText('Adresse aus der E-Mail übernommen.').waitFor();
  assert.deepEqual(f.decisionWrites,[]);
  for(const width of [320,390,430]){
    await f.page.setViewportSize({width,height:844});
    const fits=await dialog.locator('.appointment-mail-editor').evaluate(grid=>{
      const limit=grid.getBoundingClientRect();
      return [...grid.querySelectorAll('input,textarea')].every(el=>{
        const box=el.getBoundingClientRect();
        return box.left>=limit.left-1 && box.right<=limit.right+1 && box.right<=innerWidth;
      }) && grid.querySelector('textarea').getBoundingClientRect().width>=limit.width-2;
    });
    assert.equal(fits,true,'every date, time and address field fits at '+width+'px');
  }
  await dialog.getByRole('button',{name:'Im Kalender speichern'}).click();
  await f.page.getByText('Termin im Kalender gespeichert.').waitFor();
  assert.equal(f.decisionWrites.length,1);
  assert.equal(f.decisionWrites[0].p_location,'Beispielstrasse 1, 5000 Aarau');
  assert.equal(f.decisionWrites[0].p_time,'14:00');
  assert.deepEqual(f.errors,[]);
});

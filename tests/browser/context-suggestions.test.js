// Test actual mobile mail detail and save route with an isolated mocked browser, never a real mailbox or account.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
import { chromium, webkit } from 'playwright';

test('mobile mail dossier suggestion shows rationale, is editable, and never saves until review', async t => {
  const browser = await (process.env.LIFECASE_TEST_ENGINE==='webkit' ? webkit.launch() : chromium.launch({
    executablePath:process.env.LIFECASE_TEST_BROWSER || undefined
  }));
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:390,height:844},timezoneId:'Europe/Zurich',serviceWorkers:'block'});
  const origin='https://joelism.github.io';
  const app=origin+'/LifeCase/';
  const owner='10000000-0000-4000-8000-000000000001';
  const account='demo@example.invalid';
  const user={id:owner,email:account,role:'authenticated',app_metadata:{},user_metadata:{}};
  const payload=Buffer.from(JSON.stringify({sub:owner,aal:'aal2',exp:Math.round(Date.now()/1000)+3600})).toString('base64url');
  const session={access_token:'eyJhbGciOiJub25lIn0.'+payload+'.fixture',refresh_token:'fixture-refresh',token_type:'bearer',expires_in:3600,user};
  const trainingId='20000000-0000-4000-8000-000000000001';
  const otherId='20000000-0000-4000-8000-000000000002';
  const record=(id,section,fields)=>({id,section,fields,revision:1,archived_at:null,created_at:'2026-12-24T07:00:00Z',updated_at:'2026-12-24T07:00:00Z'});
  const rows=[
    record(trainingId,'Fälle',{title:'Berufliche Ausbildung'}),
    record(otherId,'Fälle',{title:'Mietvertrag Wohnung'}),
    record('20000000-0000-4000-8000-000000000003','Personen',{title:'Testperson',email:'person@example.invalid',caseIds:[trainingId]})
  ];
  const fixtureMail={id:'mail-test',provider:'microsoft',key:'mail-test',subject:'Neue Unterlagen',sender:'Testperson · person@example.invalid',
    date:'2026-12-24T07:00:00Z',day:'2026-12-24',text:'Dies ist ein Test.',attachments:[]};
  const conflicting={...fixtureMail,id:'mail-conflict',key:'mail-conflict',subject:'Mietvertrag Wohnung'};
  const writes=[], unexpected=[];
  const headers={'Content-Type':'application/json','Access-Control-Allow-Origin':origin,
    'Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET, POST, PATCH, OPTIONS'};
  const json=(route,data)=>route.fulfill({status:200,headers,body:JSON.stringify(data)});
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(req.method()==='OPTIONS') return route.fulfill({status:204,headers});
    if(url.origin===origin) {
      const file=url.pathname.replace(/^\/LifeCase\/?/,'')||'index.html';
      if(!/^(index\.html|app\.js|styles\.css|icon-\d+\.png|manifest\.webmanifest|site-assets\/[\w.-]+)$/.test(file)) return route.abort();
      return route.fulfill({body:await readFile(resolve('dist',file)),contentType:{'.js':'text/javascript','.css':'text/css','.html':'text/html','.png':'image/png','.webmanifest':'application/manifest+json'}[extname(file)]});
    }
    if(url.hostname!=='gmulchykvjxkbpcfnspg.supabase.co') return route.abort();
    if(url.pathname==='/auth/v1/token') return json(route,session);
    if(url.pathname==='/auth/v1/user') return json(route,user);
    if(url.pathname.endsWith('/lifecase_records')) {
      if(req.method()==='POST') {
        const data=req.postDataJSON();
        const existing=rows.find(r=>r.section==='Beweismittel' && r.fields.externalKey===data.fields.externalKey);
        if(existing) return route.fulfill({status:409,headers,body:JSON.stringify({code:'23505',message:'duplicate'})});
        writes.push(data);
        const saved=record('20000000-0000-4000-8000-000000000099',data.section,data.fields);
        rows.push(saved); return json(route,saved);
      }
      const id=url.searchParams.get('id')?.slice(3);
      const key=url.searchParams.get('fields->>externalKey')?.slice(3);
      return json(route,key?rows.find(r=>r.fields.externalKey===key):id?rows.find(r=>r.id===id):rows);
    }
    if(url.pathname.endsWith('/lifecase-connect')) {
      const request=req.postDataJSON();
      if(request.action==='status') return json(route,{accounts:{microsoft:{connected:true,available:true,email:account,accountRef:'fixture'}},callback:''});
      if(request.action==='calendar') return json(route,{events:[]});
      if(request.action==='mail') return json(route,{rows:[fixtureMail,conflicting],next:''});
      if(request.action==='detail') return json(route,request.id==='mail-conflict'?conflicting:fixtureMail);
      if(['assistant-status'].includes(request.action)) return json(route,{available:false});
      unexpected.push(request.action);
      return json(route,{});
    }
    if(url.pathname.startsWith('/rest/v1/')) return json(route,[]);
    return route.abort();
  });
  const page=await context.newPage();
  await page.goto(app);
  await page.locator('#login-form [name=email]').fill(account);
  await page.locator('#login-form [name=password]').fill('fixture-only-password');
  await page.locator('#login-form [type=submit]').click();
  await page.getByRole('button',{name:'Mehr',exact:true}).click();
  await page.locator('[data-view="Posteingang"]:visible').first().click();
  await page.locator('[data-mail-open="mail-conflict"]').click();
  const dialog=page.getByRole('dialog');
  await dialog.getByText('Mehrere Dossiers kommen infrage.',{exact:false}).waitFor();
  assert.equal(await dialog.locator('[name=caseId]').inputValue(),'');
  assert.deepEqual(writes,[]);
  await dialog.getByRole('button',{name:'Schliessen',exact:true}).last().click();
  await page.locator('[data-mail-open="mail-test"]').click();
  await dialog.getByText('Vorschlag: Der Absender',{exact:false}).waitFor();
  assert.equal(await dialog.locator('[name=caseId]').inputValue(),trainingId);
  assert.deepEqual(writes,[]);
  // Override wrong suggestion; stored record reflects explicit user decision.
  await dialog.locator('[name=caseId]').selectOption(otherId);
  await dialog.locator('[name=original]').uncheck();
  await dialog.getByRole('button',{name:'Im Dossier speichern'}).click();
  await page.getByText('E-Mail im Dossier «Mietvertrag Wohnung» gespeichert.',{exact:true}).waitFor();
  assert.equal(writes.length,1);
  assert.deepEqual(writes[0].fields.caseIds,[otherId]);
  const importAgain=async({attachments=false,task=false}={})=>{
    await page.locator('dialog [data-close]').first().click();
    await page.locator('[data-mail-open="mail-test"]').click();
    await dialog.getByRole('button',{name:'Im Dossier speichern'}).waitFor();
    await dialog.locator('[name=caseId]').selectOption(otherId);
    await dialog.locator('[name=original]').setChecked(attachments);
    await dialog.locator('[name=task]').setChecked(task);
    await dialog.getByRole('button',{name:'Im Dossier speichern'}).click();
  };
  await importAgain();
  await page.getByText('E-Mail war bereits im Dossier «Mietvertrag Wohnung» vorhanden.',{exact:true}).waitFor();
  assert.equal(writes.length,1);
  const saved=rows.find(r=>r.section==='Beweismittel');
  // Even with original and follow-up task selected, an archive must stop before either action.
  saved.archived_at='2026-12-24T07:20:00Z';
  await importAgain({attachments:true,task:true});
  await page.getByText('Diese E-Mail ist bereits archiviert. Es wurde nichts wiederhergestellt oder ergänzt.',{exact:true}).waitFor();
  assert.equal(saved.archived_at,'2026-12-24T07:20:00Z');
  await dialog.getByRole('button',{name:'Wiederherstellen'}).waitFor();
  assert.equal(writes.length,1);
  saved.archived_at=null;
  saved.fields.title='Bearbeitete E-Mail';
  await importAgain({attachments:true,task:true});
  await page.getByText('Diese E-Mail ist bereits vorhanden, aber der Eintrag wurde verändert. Es wurde nichts überschrieben oder ergänzt.',{exact:true}).waitFor();
  await dialog.getByText('Bearbeitete E-Mail',{exact:true}).first().waitFor();
  assert.equal(writes.length,1);
  assert.equal(saved.fields.title,'Bearbeitete E-Mail');
  assert.deepEqual(unexpected,[]);
});

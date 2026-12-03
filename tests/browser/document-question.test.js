// Isolated synthetic browser fixture: no real LifeCase, mail, Drive, or model requests.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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

async function fixture(t,drive=false,stored=[],driveList=null,legacy=[]) {
  const context=await browser.newContext({viewport:{width:390,height:844},timezoneId:'Europe/Zurich',serviceWorkers:'block'});
  t.after(()=>context.close());
  const calls=[];
  let reserved;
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
    if(u.pathname==='/rest/v1/lifecase_records' && req.method()==='POST') {
      const {section,fields}=req.postDataJSON();
      calls.push({action:'record-write',section,fields});
      return json(route,row('20000000-0000-4000-8000-000000000010',section,fields.title,fields));
    }
    if(u.pathname==='/rest/v1/lifecase_files' && req.method()==='POST') {
      reserved={id:'30000000-0000-4000-8000-000000000010',path:'fixture-expiry',...req.postDataJSON()};
      return json(route,reserved);
    }
    if(u.pathname==='/rest/v1/lifecase_files' && req.method()==='PATCH' && reserved) {
      return json(route,[{...reserved,...req.postDataJSON()}]);
    }
    if(u.pathname==='/rest/v1/lifecase_records') return json(route,[...rows,...legacy.map(f=>f.row)]);
    if(u.pathname==='/rest/v1/lifecase_files') return json(route,stored.map(({bytes,...file})=>file));
    if(u.pathname.startsWith('/storage/v1/') && req.method()==='POST' && reserved && u.pathname.endsWith('/fixture-expiry')) {
      calls.push({action:'original-write',file:reserved.original_name,sha:reserved.sha256,record:reserved.record_id});
      return json(route,{Key:reserved.path});
    }
    if(u.pathname.startsWith('/storage/v1/')) {
      const file=[...stored,...legacy].find(f=>u.pathname.endsWith('/'+f.path));
      if (!file) return route.abort();
      calls.push({action:'private-file',path:file.path});
      return route.fulfill({headers,contentType:'application/pdf',body:file.bytes});
    }
    if(u.pathname.startsWith('/rest/v1/')) return json(route,[]);
    if(!u.pathname.endsWith('/lifecase-connect')) return route.abort();
    const request=req.postDataJSON(); calls.push(request);
    switch(request.action) {
      case 'status': return json(route,{accounts:{drive:{connected:drive,available:drive}}});
      case 'assistant-status': return json(route,{available:false});
      case 'assistant-briefing': return json(route,{action:'briefing',text:'Fixture',help:''});
      case 'drive-list': return json(route,driveList ? driveList(request) : {rows:[{id:'synthetic_pdf_id',name:'Testbrief.pdf',mime:'application/pdf',size:pdfBytes.length,date:'2026-12-02',folder:false,canDownload:true}],next:''});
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

test('document questions reject another topic, show a withdrawal, and download the exact cited attachment',async t=>{
  const makeFile=(id,name,lines)=>{
    const doc=new jsPDF();
    lines.forEach((line,index)=>{if(index) doc.addPage(); doc.text(line,20,20);});
    return {id,record_id:caseId,original_name:name,path:id+'.pdf',uploaded_at:'2026-12-02',
      mime_type:'application/pdf',bytes:Buffer.from(doc.output('arraybuffer'))};
  };
  const original=makeFile('original','Original.pdf',['Erste Seite.','Bitte reichen Sie das Formular bis 10.12.2026 ein.']);
  const correction=makeFile('correction','Korrektur.pdf',['Die Frist vom 10.12.2026 ist aufgehoben.']);
  const f=await fixture(t,false,[original,correction]);
  await f.go('Fälle');
  await f.page.getByText('Ausbildung',{exact:true}).click();
  await f.page.getByRole('button',{name:'Frage zu Unterlagen'}).click();
  await f.page.getByRole('checkbox',{name:'Original.pdf'}).check();
  await f.page.getByRole('checkbox',{name:'Korrektur.pdf'}).check();
  await f.question('Bis wann muss ich die Reisekostenabrechnung einreichen?');
  await f.page.getByText(/keine passende Belegstelle/).waitFor();
  await f.question('Bis wann muss ich das Formular einreichen?');
  await f.page.getByText(/Eine Quelle nennt eine mögliche Aufhebung/).waitFor();
  await f.page.getByText('Original.pdf · Seite 2',{exact:true}).waitFor();
  await f.page.getByText('Korrektur.pdf · Seite 1',{exact:true}).waitFor();
  const before=f.calls.length;
  const [download]=await Promise.all([f.page.waitForEvent('download'),
    f.page.locator('article').filter({hasText:'Korrektur.pdf · Seite 1'}).getByRole('button',{name:'Originaldatei laden'}).click()]);
  assert.equal(download.suggestedFilename(),'Korrektur.pdf');
  assert.deepEqual(f.calls.slice(before).filter(call=>call.action==='private-file').map(call=>call.path),['correction.pdf']);
});

test('folder search finds a date-first filename without widening scope or reading files',async t=>{
  const entry=(id,name,folder=false)=>({id,name,mime:folder?'application/vnd.google-apps.folder':'application/pdf',
    size:200,date:'2026-12-03',folder,canDownload:true});
  const f=await fixture(t,true,[],request=>{
    if (request.query) return {rows:[entry('else','Arztzeugnis aus anderem Ordner.pdf')],next:''};
    if (!request.folder) return {rows:[entry('scans','Meine Scans',true)],next:''};
    if (!request.cursor) return {rows:[entry('first','2026-12-01_Umschlag.pdf')],next:'second-page'};
    return {rows:[entry('second','2026-12-03_Arztzeugnis.pdf')],next:''};
  });
  const {page}=f;
  await page.setViewportSize({width:320,height:740});
  await f.go('Google Drive');
  await page.getByRole('button',{name:/Meine Scans/}).click();
  await page.getByText('2026-12-01_Umschlag.pdf',{exact:true}).waitFor();
  const search=async text=>{
    await page.getByLabel('Dateiname suchen').fill(text);
    await page.getByRole('button',{name:'Suchen',exact:true}).click();
  };
  await search('arztzeugnis');
  await page.getByText('Noch kein Treffer unter den geladenen Dateien',{exact:true}).waitFor();
  assert.equal(f.calls.filter(c=>c.action==='drive-list').length,2);
  await page.getByRole('button',{name:'Weitere Dateien im Ordner prüfen'}).click();
  await page.getByText('2026-12-03_Arztzeugnis.pdf',{exact:true}).waitFor();
  assert.equal(await page.getByText('2026-12-01_Umschlag.pdf',{exact:true}).count(),0);
  assert.deepEqual(f.calls.filter(c=>c.action==='drive-list').slice(1).map(c=>[c.folder,c.query,c.cursor]),
    [['scans','',''],['scans','','second-page']]);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.getByLabel('Suchbereich').selectOption('drive');
  await search('Arztzeugnis');
  await page.getByText('Arztzeugnis aus anderem Ordner.pdf',{exact:true}).waitFor();
  assert.deepEqual(f.calls.filter(c=>c.action==='drive-list').map(c=>[c.folder,c.query,c.cursor]).at(-1),['','Arztzeugnis','']);
  await page.getByRole('button',{name:'Zurück',exact:true}).click();
  await page.getByText('2026-12-01_Umschlag.pdf',{exact:true}).waitFor();
  assert.deepEqual(f.calls.filter(c=>c.action==='drive-list').map(c=>[c.folder,c.query,c.cursor]).at(-1),['scans','','']);
  assert.ok(f.calls.every(c=>c.action!=='drive-file'&&c.action!=='assistant-reading'));
});

test('a dossier can cite the exact selected legacy PDF without reading other files or bypassing checksums',async t=>{
  const make=(n,section,title,suffix,lines,{name,bad=false,linked=true,pdf=true}={})=>{
    const doc=new jsPDF();
    lines.forEach((line,index)=>{if(index) doc.addPage(); doc.text(line,20,20);});
    const bytes=pdf ? Buffer.from(doc.output('arraybuffer')) : Buffer.from(lines.join(' '));
    const path='legacy-'+suffix;
    return {bytes,path,row:row('30000000-0000-4000-8000-00000000000'+n,section,title,
      {...(linked ? {caseIds:[caseId]} : {}),Dateipfad:path,Dateiname:name,
        SHA256:bad ? 'b'.repeat(64) : createHash('sha256').update(bytes).digest('hex')})};
  };
  const a=make(1,'Dokumente','Alte Vereinbarung A','a',['Bitte reichen Sie den Parkausweis bis 09.12.2026 ein.'],{name:'AlteVereinbarungA.pdf'});
  const b=make(2,'Beweismittel','Alte Vereinbarung B','b',['Erste Seite.','Bitte reichen Sie den Fahrtkostenbeleg bis 17.12.2026 ein.'],{name:'AlteVereinbarungB.pdf'});
  const other=make(3,'Dokumente','Unbeteiligt','x',['Andere Notiz.'],{name:'Unbeteiligt.pdf',linked:false});
  const bad=make(4,'Dokumente','Ungültig','f',['Bitte reichen Sie den Fahrtkostenbeleg bis 18.12.2026 ein.'],{name:'UnpassendePrüfsumme.pdf',bad:true});
  const missing=make(5,'Dokumente','Ohne Dateiname','u',['Bitte reichen Sie den Mitgliedsausweis bis 21.12.2026 ein.']);
  const unknown=make(6,'Dokumente','Unbekanntes Format','m',['Bitte reichen Sie den Mitgliedsausweis bis 22.12.2026 ein.'],{pdf:false});
  const modern={id:'modern-id',record_id:caseId,original_name:'NeueDatei.pdf',path:'modern.pdf',
    uploaded_at:'2026-12-03',mime_type:'application/pdf',bytes:pdfBytes};
  const f=await fixture(t,false,[modern],null,[a,b,other,bad,missing,unknown]);
  await f.go('Fälle');
  await f.page.getByText('Ausbildung',{exact:true}).click();
  await f.page.getByRole('button',{name:'Frage zu Unterlagen'}).click();
  const aBox=f.page.getByRole('checkbox',{name:'AlteVereinbarungA.pdf'});
  const bBox=f.page.getByRole('checkbox',{name:'AlteVereinbarungB.pdf'});
  const badBox=f.page.getByRole('checkbox',{name:'UnpassendePrüfsumme.pdf'});
  const noName=f.page.getByRole('checkbox',{name:'Ohne Dateiname (Originaldatei)'});
  const noPdf=f.page.getByRole('checkbox',{name:'Unbekanntes Format (Originaldatei)'});
  const reads=()=>f.calls.filter(call=>call.action==='private-file').map(call=>call.path);
  await aBox.waitFor();
  assert.notEqual(await aBox.inputValue(),await bBox.inputValue());
  await f.page.getByRole('checkbox',{name:'NeueDatei.pdf'}).waitFor();
  assert.equal(await f.page.getByRole('checkbox',{name:'Unbeteiligt.pdf'}).count(),0);
  assert.deepEqual(reads(),[]);
  await bBox.check();
  await badBox.check();
  await f.question('Bis wann muss ich den Fahrtkostenbeleg einreichen?');
  await f.page.getByText('AlteVereinbarungB.pdf · Seite 2',{exact:true}).waitFor();
  await f.page.getByText(/Nicht lesbar: UnpassendePrüfsumme.pdf/).waitFor();
  assert.equal(await f.page.getByText(/18\.12\.2026/).count(),0);
  assert.deepEqual(reads().sort(),[b.path,bad.path].sort());
  const before=reads().length;
  const [download]=await Promise.all([f.page.waitForEvent('download'),
    f.page.getByRole('button',{name:'Originaldatei laden'}).click()]);
  assert.equal(download.suggestedFilename(),'AlteVereinbarungB.pdf');
  assert.deepEqual(reads().slice(before),[b.path]);
  await bBox.uncheck();
  await badBox.uncheck();
  await noName.check();
  await noPdf.check();
  await f.question('Bis wann muss ich den Mitgliedsausweis einreichen?');
  await f.page.getByText('Ohne Dateiname (Originaldatei) · Seite 1',{exact:true}).waitFor();
  await f.page.getByText(/Nicht lesbar: Unbekanntes Format/).waitFor();
  assert.equal(await f.page.getByText(/22\.12\.2026/).count(),0);
  assert.ok(reads().every(path=>![a.path,other.path,modern.path].includes(path)));
});

async function openSelectedPdf(f,name,doc) {
  await f.page.locator('#drive-local input[type=file]').setInputFiles({
    name,mimeType:'application/pdf',buffer:Buffer.from(doc.output('arraybuffer')),
  });
  await f.page.getByRole('button',{name:'Datei öffnen',exact:true}).click();
  await f.page.getByRole('button',{name:'Frage zum Dokument'}).click();
}

async function photographedPage(page) {
  return page.evaluate(()=>{
    const canvas=document.createElement('canvas');
    canvas.width=900; canvas.height=120;
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='white'; ctx.fillRect(0,0,900,120);
    ctx.fillStyle='black'; ctx.font='30px sans-serif';
    ctx.fillText('Bitte den Mitgliedsausweis bis 26.12.2026 einreichen.',10,60);
    return canvas.toDataURL('image/png');
  });
}

test('PDF questions report a scanned page inside an otherwise readable file without renumbering citations',async t=>{
  const f=await fixture(t);
  await f.go('Google Drive');
  const image=await photographedPage(f.page);
  const doc=new jsPDF();
  doc.text('Deckblatt zu Unterlagen',20,20);
  doc.addPage().addImage(image,'PNG',20,20,160,22);
  doc.addPage().text('Bitte reichen Sie den Fahrtkostenbeleg bis 17.12.2026 ein.',20,20);
  await openSelectedPdf(f,'Gemischter Scan.pdf',doc);
  await f.question('Bis wann muss ich den Mitgliedsausweis einreichen?');
  await f.page.getByText(/keine passende Belegstelle/).waitFor();
  await f.page.getByText(/Ohne auslesbaren Text: Seite 2\./).waitFor();
  await f.page.getByText(/betreffende Seite einzeln als Bild scannen/).waitFor();
  assert.equal(await f.page.getByText(/26\.12\.2026/).count(),0);
  await f.question('Bis wann muss ich den Fahrtkostenbeleg einreichen?');
  await f.page.getByText('Gemischter Scan.pdf · Seite 3',{exact:true}).waitFor();
  await f.page.getByText(/Ohne auslesbaren Text: Seite 2\./).waitFor();
  assert.ok(f.calls.every(c=>c.action!=='assistant-reading'&&c.action!=='drive-file'));
});

test('an image-only PDF is distinguished from a text search that found no match',async t=>{
  const f=await fixture(t);
  await f.go('Google Drive');
  const doc=new jsPDF();
  const image=await photographedPage(f.page);
  doc.addImage(image,'PNG',20,20,160,22);
  doc.addPage().addImage(image,'PNG',20,20,160,22);
  await openSelectedPdf(f,'Fotos.pdf',doc);
  await f.question('Bis wann muss ich den Mitgliedsausweis einreichen?');
  await f.page.getByText('Aus den ausgewählten Quellen konnte ich keinen Text für deine Frage lesen.',{exact:true}).waitFor();
  await f.page.getByText(/Ohne auslesbaren Text: Seiten 1, 2\./).waitFor();
  assert.equal(await f.page.getByText(/keine passende Belegstelle/).count(),0);
});

test('PDF questions label both truncated text and pages past the search limit',async t=>{
  const f=await fixture(t);
  await f.go('Google Drive');
  const doc=new jsPDF();
  doc.setFontSize(2);
  for(let i=0;i<190;i++) {
    doc.text('Text zur Ablage ohne Bezug. '.repeat(4),12,12+i*1.3);
  }
  doc.setFontSize(11);
  doc.text('Bitte reichen Sie den Mitgliedsausweis bis 26.12.2026 ein.',14,274);
  for(let i=2;i<=26;i++) doc.addPage().text(i===26?
    'Bitte reichen Sie den Mitgliedsausweis bis 28.12.2026 ein.' : 'Ablage ohne Bezug.',20,20);
  await openSelectedPdf(f,'Langes Dokument.pdf',doc);
  await f.question('Bis wann muss ich den Mitgliedsausweis einreichen?');
  await f.page.getByText(/keine passende Belegstelle/).waitFor();
  await f.page.getByText(/Text nur teilweise durchsucht: Seite 1\. Nur die ersten 25 von 26 Seiten geprüft\./).waitFor();
  assert.equal(await f.page.getByText(/26\.12\.2026|28\.12\.2026/).count(),0);
});

test('selected PDF expiry uses date evidence, requires review and saves the original to the prescription',async t=>{
  const f=await fixture(t,false);
  const doc=new jsPDF();
  doc.text('Rezept',20,20);
  doc.text('Ausgestellt am 01.12.2026',20,32);
  doc.text('Gültig bis 31.01.2027',20,44);
  const buffer=Buffer.from(doc.output('arraybuffer'));
  await f.go('Google Drive');
  await f.page.locator('#drive-local input').setInputFiles({name:'Rezept.pdf',mimeType:'application/pdf',buffer});
  await f.page.getByRole('button',{name:'Datei öffnen',exact:true}).click();
  await f.page.getByRole('button',{name:'Ablaufdatum prüfen'}).click();
  await f.page.getByText(/Seite 1: Gültig bis 31.01.2027/).waitFor();
  await f.page.getByText(/Erinnerung beginnt am 31.12.2026/).waitFor();
  assert.equal(f.calls.some(e=>e.action.endsWith('-write')),false);
  await f.page.getByRole('button',{name:'Rezept prüfen'}).click();
  assert.equal(await f.page.locator('[name=validFrom]').inputValue(),'');
  assert.equal(await f.page.locator('[name=validUntil]').inputValue(),'2027-01-31');
  await f.page.getByRole('button',{name:'Speichern',exact:true}).click();
  await f.page.getByText('Rezept.pdf',{exact:true}).waitFor();
  const [record,original]=f.calls.filter(e=>e.action.endsWith('-write'));
  assert.equal(record.section,'Rezepte');
  assert.equal(record.fields.expiryReminder,'month');
  assert.equal(original.record,'20000000-0000-4000-8000-000000000010');
  assert.equal(original.sha,createHash('sha256').update(buffer).digest('hex'));
  assert.equal(f.calls.some(e=>e.action==='drive-file'||e.action==='assistant-reading'),false);
});

test('generic expiry pasted into scan does not become a meeting or force a document type',async t=>{
  const f=await fixture(t,false);
  await f.go('Scannen');
  await f.page.getByRole('button',{name:'Dokument scannen',exact:true}).click();
  await f.page.getByLabel('Text einfügen').fill('Die Bescheinigung ist gültig bis 31.01.2027.');
  await f.page.getByRole('button',{name:'Texterkennung starten'}).click();
  await f.page.getByRole('button',{name:'Als Arztzeugnis erfassen'}).waitFor();
  await f.page.getByRole('button',{name:'Als Rezept erfassen'}).waitFor();
  await f.page.getByRole('button',{name:'Dokument anders ablegen'}).click();
  await f.page.getByRole('heading',{name:'Dokument und Angaben prüfen'}).waitFor();
  assert.equal(await f.page.locator('[data-scan-kind="Termin"]').count(),0);
  assert.equal(f.calls.some(e=>e.action==='record-write'),false);
});

test('a mixed PDF scan offers separate appointment and deadline after saving expiry with the original',async t=>{
  const f=await fixture(t,false);
  const doc=new jsPDF();
  const line='Gültig bis 31.01.2027; Kontrolle Termin am 15.01.2027 um 15:00 Uhr; Bericht bitte bis 20.01.2027 einreichen';
  doc.text('Rezept',10,20);
  doc.setFontSize(8);
  doc.text(line,10,32);
  const buffer=Buffer.from(doc.output('arraybuffer'));
  await f.go('Scannen');
  await f.page.getByRole('button',{name:'Dokument scannen',exact:true}).click();
  await f.page.locator('input[name=pdf]').setInputFiles({name:'Rezept mit Terminen.pdf',mimeType:'application/pdf',buffer});
  await f.page.getByRole('button',{name:'Texterkennung starten'}).click();
  await f.page.getByText('Seite 1: '+line,{exact:true}).waitFor();
  await f.page.getByRole('button',{name:'Termine und Fristen prüfen'}).waitFor();
  assert.equal(f.calls.some(e=>e.action.endsWith('-write')),false);
  await f.page.getByRole('button',{name:'Rezept prüfen'}).click();
  assert.equal(await f.page.locator('[name=validUntil]').inputValue(),'2027-01-31');
  await f.page.getByRole('button',{name:'Speichern',exact:true}).click();
  await f.page.getByText(/Das Ablaufdatum ist gespeichert/).waitFor();
  const meeting=f.page.locator('[data-scan-kind="Termin"]');
  const deadline=f.page.locator('[data-scan-kind="Frist"]');
  assert.equal(await meeting.count(),1);
  assert.equal(await meeting.locator('input[name=date]').inputValue(),'2027-01-15');
  assert.equal(await meeting.locator('input[name=time]').inputValue(),'15:00');
  assert.equal(await deadline.count(),1);
  assert.equal(await deadline.locator('input[name=date]').inputValue(),'2027-01-20');
  await deadline.getByText('Seite 1: '+line,{exact:true}).waitFor();
  assert.deepEqual(f.calls.filter(e=>e.action==='record-write').map(e=>e.section),['Rezepte']);
  await f.page.locator('select[name=caseId]').selectOption('none');
  await f.page.getByRole('button',{name:'In LifeCase speichern'}).click();
  await f.page.getByRole('heading',{name:'Kalender',exact:true}).waitFor();
  assert.equal(f.calls.filter(e=>e.action==='original-write').length,1);
  const writes=f.calls.filter(e=>e.action==='record-write' && e.section==='Kalender').map(e=>e.fields);
  assert.deepEqual(writes.map(e=>[e.kind,e.date]),[['Frist','2027-01-20'],['Termin','2027-01-15']]);
  assert.ok(writes.every(e=>e.relatedIds?.[0]==='20000000-0000-4000-8000-000000000010'));
});

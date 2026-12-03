import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeEvidence, canReadEvidence, matchEvidence, sourceForDossier } from '../src/document-evidence.js';

const row=(id,section,title,fields={})=>({id,section,fields:{title,...fields},archived_at:null});
const case1=row('case1','Fälle','Ausbildung');
const case2=row('case2','Fälle','Wohnen');
const related=row('note','Gespräche','Standortgespräch',{caseIds:[case1.id],notes:'Reiche das unterschriebene Formular bis 14.12.2026 ein.',documentIds:['doc']});
const doc=row('doc','Beweismittel','Bestätigung');
const unrelated=row('else','Gespräche','Artikel',{caseIds:[case2.id],notes:'Zahle CHF 299.00.'});
const file={id:'p',record_id:doc.id,mime_type:'application/pdf',original_name:'Bestätigung.pdf',uploaded_at:'2026-12-02'};

test('only records linked to the chosen dossier and ready supported attachments appear',()=>{
  const result=sourceForDossier([case1,case2,related,doc,unrelated],[file,{...file,id:'pending',uploaded_at:null}],case1);
  assert.deepEqual(result.map(r=>r.id),['note:note','file:p']);
  assert.equal(canReadEvidence('application/pdf','brief.pdf'),true);
  assert.equal(canReadEvidence('text/html','brief.html'),false);
});

test('exact excerpts keep the source and page, and unsupported facts are not supplied',()=>{
  const sources=[
    {id:'file:p',label:'Bestätigung.pdf',pages:[{page:2,text:'Senden Sie das Formular bis 14.12.2026.\n\nDer Schalter ist geschlossen.'}]},
    {id:'note:n',label:'Notiz',text:'Die Filiale ist am Bahnhof.'}
  ];
  const result=matchEvidence(sources,'Was muss ich einreichen und bis wann?');
  assert.deepEqual(result.map(x=>[x.source.id,x.page,x.quote]),[['file:p',2,'Senden Sie das Formular bis 14.12.2026.']]);
  assert.deepEqual(matchEvidence(sources,'Wie viel kostet das?'),[]);
});

test('a deadline for another subject is no evidence for a named request',()=>{
  const selected=[{id:'parking',pages:[{page:2,text:'Bitte reichen Sie den Antrag für den Parkausweis bis 10.12.2026 ein.'}]}];
  assert.deepEqual(matchEvidence(selected,'Bis wann muss ich die Reisekostenabrechnung einreichen?'),[]);
  assert.equal(matchEvidence(selected,'Bis wann muss ich den Parkausweis einreichen?')[0]?.page,2);
});

test('a withdrawal is shown with the original deadline instead of selecting the top hit',()=>{
  const original={id:'original',text:'Bitte reichen Sie das Formular bis 10.12.2026 ein.'};
  const correction={id:'correction',text:'Die Frist vom 10.12.2026 ist aufgehoben.'};
  const {matches,notice}=analyzeEvidence([original,correction],'Bis wann muss ich das Formular einreichen?');
  assert.equal(notice,'withdrawal');
  assert.deepEqual(matches.map(item=>item.source.id),['correction','original']);
});

test('different deadlines for the same named item are flagged, unrelated documents are excluded',()=>{
  const original={id:'original',text:'Bitte reichen Sie die Reisekostenabrechnung bis 10.12.2026 ein.'};
  const replacement={id:'replacement',text:'Die Frist für die Reisekostenabrechnung läuft bis 18.12.2026.'};
  const unrelated={id:'parking',text:'Die Frist für den Parkausweis läuft bis 22.12.2026.'};
  const {matches,notice}=analyzeEvidence([original,replacement,unrelated],'Bis wann muss ich die Reisekostenabrechnung einreichen?');
  assert.equal(notice,'conflict');
  assert.deepEqual(matches.map(item=>item.source.id),['replacement','original']);
});

test('legacy files use the existing attachment mapping and record-qualified evidence IDs',()=>{
  const a={...row('old-a','Dokumente','Alte A',{caseIds:[case1.id],Dateiname:'A.pdf',Dateipfad:'private/a',SHA256:'abc'}),
    created_at:'2026-11-11'};
  const b={...row('old-b','Beweismittel','Alte B',{caseIds:[case1.id],Dateipfad:'private/b'}),created_at:'2026-11-11'};
  const ignored={...row('else','Dokumente','Fremd',{caseIds:[case2.id],Dateiname:'Unbeteiligt.pdf',Dateipfad:'private/c'}),
    created_at:'2026-11-11'};
  const results=sourceForDossier([case1,a,b,ignored],[],case1);
  assert.deepEqual(results.map(x=>[x.id,x.label,x.sniffPdf]),[
    ['legacy:old-a','A.pdf',false],['legacy:old-b','Alte B (Originaldatei)',true]]);
  assert.equal(results[0].file.sha256,'abc');
});

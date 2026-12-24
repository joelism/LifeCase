import test from 'node:test';
import assert from 'node:assert/strict';
import { canReadEvidence, matchEvidence, sourceForDossier } from '../src/document-evidence.js';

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

test('explicit indirect links include medical certificate and prescription attachments, not unrelated documents',()=>{
  const note=row('note','Gespräche','Besprechung',{caseIds:[case1.id],documentIds:['cert','prescription','archived']});
  const cert=row('cert','Arztzeugnisse','Bescheinigung');
  const prescription=row('prescription','Rezepte','Rezept');
  const archived={...row('archived','Arztzeugnisse','Alt'),archived_at:'2026-11-12'};
  const notLinked=row('wrong','Rezepte','Fremd');
  const files=[cert,prescription,archived,notLinked].map(r=>({id:r.id,record_id:r.id,mime_type:'application/pdf',original_name:r.id+'.pdf',uploaded_at:'2026-12-02'}));
  assert.deepEqual(sourceForDossier([case1,note,cert,prescription,archived,notLinked],files,case1).map(r=>r.id),['file:cert','file:prescription']);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { contextSuggestions } from '../src/context-suggestions.js';
import { mailDetail } from '../src/connected-views.js';
import { scanDossiers } from '../src/scan-intake.js';

const entry = (id,section,fields,archived_at=null) => ({id,section,fields,archived_at});
const apprenticeship=entry('training','Fälle',{title:'Berufliche Ausbildung'});
const contract=entry('contract','Fälle',{title:'Mietvertrag Wohnung'});
const person=entry('person','Personen',{title:'Testperson',email:'person@example.invalid',caseIds:['training']});
const data=[apprenticeship,contract,person];
const mail = fields => ({provider:'microsoft',subject:'Info',sender:'Test',date:'2026-12-24T07:00:00Z',attachments:[],...fields});

test('mail suggests a uniquely evidenced case from exact sender address or whole title', () => {
  const fromSender = contextSuggestions(data,{sender:'Testperson · PERSON@EXAMPLE.INVALID'});
  assert.equal(fromSender.suggested,'training');
  assert.match(fromSender.reason,/Absender/);
  const fromSubject = contextSuggestions(data,{subject:'Re: Mietvertrag Wohnung – Unterlagen'});
  assert.equal(fromSubject.suggested,'contract');
  assert.match(fromSubject.reason,/Betreff/);
  const both=contextSuggestions(data,{sender:'Testperson <person@example.invalid>',subject:'Berufliche Ausbildung'});
  assert.equal(both.suggested,'training');
  assert.match(both.reason,/Betreff und verknüpfter Absender/);
  const byCasePerson = {...apprenticeship,fields:{...apprenticeship.fields,personIds:['person']}};
  assert.equal(contextSuggestions([byCasePerson,{...person,fields:{...person.fields,caseIds:[]}}],{sender:'person@example.invalid'}).suggested,'training');
});

test('conflicting case evidence, ambiguous titles or multiple links never select a default', () => {
  assert.equal(contextSuggestions(data,{subject:'Mietvertrag Wohnung',sender:'person@example.invalid'}).suggested,'');
  assert.equal(contextSuggestions(data,{subject:'Mietvertrag Wohnung',sender:'person@example.invalid'}).ambiguous,true);
  assert.equal(contextSuggestions([...data,{...contract,id:'second'}],{subject:'Mietvertrag Wohnung'}).suggested,'');
  assert.equal(contextSuggestions([...data,{...person,id:'second-person',fields:{...person.fields,caseIds:['contract']}}],{sender:'person@example.invalid'}).suggested,'');
  assert.equal(contextSuggestions([apprenticeship,contract,{...person,fields:{...person.fields,caseIds:['training','contract']}}],{sender:'person@example.invalid'}).suggested,'');
});

test('archived, closed, quoted, forwarded or partial evidence cannot cause an automatic selection', () => {
  const closed={...apprenticeship,fields:{...apprenticeship.fields,status:'Abgeschlossen'}};
  const archived={...contract,archived_at:'2026-12-01'};
  const r=contextSuggestions([closed,archived,person],{sender:'person@example.invalid'});
  assert.equal(r.suggested,''); assert.equal(r.closedOnly,true);
  assert.deepEqual(r.pool.map(x=>x.id),['training']);
  assert.equal(contextSuggestions(data,{subject:'Re: FW: Mietvertrag Wohnung'}).suggested,'');
  assert.equal(contextSuggestions(data,{text:'Historisch: Mietvertrag Wohnung'}).suggested,'');
  assert.equal(contextSuggestions(data,{subject:'Mietvertrag Wohnungsnummer'}).suggested,'');
  assert.equal(contextSuggestions(data,{sender:'otherperson@example.invalid'}).suggested,'');
  assert.equal(contextSuggestions(data,{sender:'Testperson'}).suggested,'');
  assert.equal(contextSuggestions(data,{sender:'person@example.invalid, other@example.invalid'}).suggested,'');
  assert.equal(contextSuggestions([entry('generic','Fälle',{title:'Wohnen'})],{subject:'Wohnen und Kontakt'}).suggested,'');
});

test('mail detail presents a reversible explicit select and the reason, not a write or fixed choice', () => {
  const html=mailDetail(mail({sender:'Testperson · person@example.invalid'}),data);
  assert.match(html,/name="caseId" required/); assert.match(html,/value="training" selected/);
  assert.match(html,/value="contract"/); assert.match(html,/Vorschlag: Der Absender/);
  const conflict=mailDetail(mail({subject:'Mietvertrag Wohnung',sender:'person@example.invalid'}),data);
  assert.match(conflict,/value="" selected/);
  assert.match(conflict,/Mehrere Dossiers kommen infrage/);
});

test('scan matches a case name in document or filename but does not reuse closed dossiers silently', () => {
  assert.equal(scanDossiers(data,'Brief für Berufliche Ausbildung').suggested,'training');
  const byName = scanDossiers(data,'', 'Mietvertrag_Wohnung.pdf');
  assert.equal(byName.suggested,'contract');
  assert.match(byName.reason,/Dokument oder Dateinamen/);
  assert.equal(scanDossiers(data,'Berufliche Ausbildung', 'Mietvertrag Wohnung.pdf').suggested,'');
  const closed={...contract,fields:{...contract.fields,status:'Abgeschlossen'}};
  assert.equal(scanDossiers([closed],'Mietvertrag Wohnung').suggested,'');
});

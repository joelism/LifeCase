import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDecisionInbox, exactMailEvent, possibleDecisionConflict } from '../src/decision-inbox-model.js';

const date = '2027-01-13';
const shift = { id: 'shift', section: 'Kalender', fields: {kind:'Schicht',title:'Eigene Schicht',date,time:'13:00',endTime:'17:00'} };
const original = { id: 'original', section: 'Kalender', fields: {kind:'Termin',title:'Standortgespräch',date,time:'18:00'} };
const proposal = { id:'mail', provider:'microsoft', details:{title:'AW: Verschiebung: Standortgespräch',date,time:'15:00',evidence:'Neu beginnen wir um 15.00 Uhr.'} };

test('a changed mail appointment compares the exact existing calendar entry and shift without making a write', () => {
  const result = buildDecisionInbox({rows:[shift,original],suggestions:[proposal],today:date});
  const [entry] = result.mail;
  assert.equal(entry.source,'Outlook');
  assert.equal(entry.matches.length,1);
  assert.equal(entry.matches[0].row.id,'original');
  assert.equal(entry.matches[0].time,'18:00');
  assert.equal(entry.proposal.time,'15:00');
  assert.deepEqual(entry.collisions.map(item=>item.key),['record:shift']);
  assert.equal(entry.details.evidence,'Neu beginnen wir um 15.00 Uhr.');
  assert.equal(exactMailEvent(entry.matches[0],entry.proposal),false);
});

test('multiple same-name entries remain separate options and generic titles do not guess', () => {
  const external = {id:'external',provider:'microsoft',title:'Standortgespräch',date,time:'15:00',endTime:'16:30'};
  const sameName = {...original,id:'other',fields:{...original.fields,time:'16:00'}};
  const [{ matches }] = buildDecisionInbox({rows:[original,sameName],external:[external],suggestions:[proposal]}).mail;
  assert.equal(matches.length,3);
  assert.ok(matches.find(x=>x.external && exactMailEvent(x,proposal.details)));
  const generic = {...proposal,details:{...proposal.details,title:'Gespräch'}};
  const matchingGeneric = {...original,fields:{...original.fields,title:'Gespräch'}};
  assert.deepEqual(buildDecisionInbox({rows:[matchingGeneric],suggestions:[generic]}).mail[0].matches,[]);
});

test('deferral requires an explicit marker; optional dossier-free documents are not reopened', () => {
  const draft={id:'draft',section:'Beweismittel',fields:{title:'Scan',caseIds:[],decisionState:'Fällig'}};
  const done={...draft,id:'done',fields:{title:'Schon geprüft',caseIds:[],decisionState:'Erledigt'}};
  const ordinary={...draft,id:'ordinary',fields:{title:'Absichtlich ohne Dossier',caseIds:[]}};
  assert.deepEqual(buildDecisionInbox({rows:[draft,done,ordinary]}).deferred.map(r=>r.id),['draft']);
});

test('clock conflicts use intervals, including overnight, but not touching endpoints', () => {
  const opening = {date,time:'22:00',endDate:'2027-01-14',endTime:'04:00'};
  assert.ok(possibleDecisionConflict(opening,{date:'2027-01-14',time:'03:00'}));
  assert.equal(possibleDecisionConflict(opening,{date:'2027-01-14',time:'04:00'}),false);
  assert.equal(possibleDecisionConflict(opening,{date:'2027-01-14',time:''}),false);
});

test('a free calendar slot can still be matched by title but never creates an overlap decision', () => {
  const external = {id:'free',provider:'google',title:'Standortgespräch',date,time:'15:15',endTime:'16:00',busy:false};
  const result=buildDecisionInbox({rows:[shift],external:[external],suggestions:[proposal],today:date});
  assert.equal(result.mail[0].matches[0].external.id,'free');
  assert.deepEqual(result.collisions,[]);
  const separate={...external,title:'Nicht blockierender Eintrag',time:'15:00'};
  for (const busy of [false,true,undefined]) {
    const result=buildDecisionInbox({rows:[shift],external:[{...separate,busy}],suggestions:[proposal],today:date});
    assert.equal(result.collisions.length,busy === false ? 0 : 1);
    assert.equal(result.mail[0].collisions.length,busy === false ? 1 : 2);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { activeMailSuggestions, buildDecisionInbox, exactMailEvent, possibleDecisionConflict, mailAppointmentIntent } from '../src/decision-inbox-model.js';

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


test('Joel example: existing doctor appointment at 16:00 and new mail at 17:00 are shown as a possible change, with evidence and no mutation',()=>{
  const doctor={id:'doctor',section:'Kalender',revision:4,fields:{kind:'Termin',title:'Arzttermin',date,time:'16:00',location:'Praxis Nord',caseIds:['case'],personIds:['doctor-person']}};
  const mail={id:'doctor-mail',provider:'microsoft',details:{title:'Terminbestätigung: Arzttermin am 13.01.2027 um 17:00 Uhr',date,time:'17:00',location:'Praxis Nord',evidence:'Ihr Termin findet um 17:00 Uhr statt.'}};
  const prior=structuredClone(doctor);
  const [result]=buildDecisionInbox({rows:[doctor],suggestions:[mail]}).mail;
  assert.equal(result.changed,true);
  assert.equal(result.matches.length,1);
  assert.equal(result.matches[0].time,'16:00');
  assert.equal(result.proposal.time,'17:00');
  assert.equal(result.source,'Outlook');
  assert.equal(result.details.evidence,mail.details.evidence);
  assert.deepEqual(doctor,prior);
});

test('similar appointments on the same day stay distinct; an explicitly different doctor is not silently matched',()=>{
  const row=(id,title,location,time='16:00')=>({id,section:'Kalender',fields:{kind:'Termin',title,date,time,location}});
  const rows=[row('north','Arzttermin','Praxis Nord'),row('south','Arztbesuch','Praxis Süd','13:00'),row('muster','Arzttermin Dr. Muster','Praxis Nord')];
  const [same]=buildDecisionInbox({rows,suggestions:[{id:'m',details:{title:'Arzttermin',date,time:'17:00',location:'Praxis Nord'}}]}).mail;
  assert.deepEqual(same.matches.map(x=>x.row.id).sort(),['north','south']);
  assert.equal(same.matches.find(x=>x.row.id==='south').matchReason,'Ähnlicher Titel, anderer Ort');
  assert.ok(same.matches.every(x=>!x.linked));
  const [other]=buildDecisionInbox({rows,suggestions:[{id:'m2',details:{title:'Arzttermin Dr. Beispiel',date,time:'17:00',location:'Praxis Süd'}}]}).mail;
  assert.deepEqual(other.matches,[]);
});

test('reschedule evidence can show a changed date; plain repeated appointment stays independent',()=>{
  const row={...original,fields:{...original.fields,date:'2027-01-12'}};
  const change={...proposal,details:{...proposal.details,title:'Standortgespräch',reason:'Absage oder Verschiebung',evidence:'Ihr Termin wurde auf den 13.01. verschoben.'}};
  const [result]=buildDecisionInbox({rows:[row],suggestions:[change]}).mail;
  assert.equal(result.intent,'reschedule');assert.equal(result.matches[0].date,'2027-01-12');assert.equal(result.changed,true);
  const [recurring]=buildDecisionInbox({rows:[row],suggestions:[{...change,details:{...change.details,reason:'',evidence:'Ihr Termin ist am 13.01.'}}]}).mail;
  assert.equal(recurring.matches.length,0);
  assert.equal(mailAppointmentIntent({reason:'Absage oder Verschiebung',evidence:'Bitte melden.'}),'ambiguous');
  assert.equal(mailAppointmentIntent({reason:'Absage oder Verschiebung',evidence:'Der Termin wurde abgesagt.'}),'cancel');
  assert.equal(mailAppointmentIntent({reason:'Absage oder Verschiebung',evidence:'Der Termin wurde verschoben.'}),'reschedule');
});

test('an idempotent source link remains recognizable even after an edited title or day',()=>{
  const row={...original,fields:{...original.fields,title:'Eigenes Etikett',date:'2027-01-02',time:'16:00',intakeKey:'mail-key'}};
  const [result]=buildDecisionInbox({rows:[row],suggestions:[{...proposal,intake_key:'mail-key',details:{...proposal.details,title:'Neuer Name'}}]}).mail;
  assert.equal(result.matches[0].linked,true);assert.equal(result.matches[0].matchReason,'Gleiche Mailquelle');
  assert.equal(result.changed,true);
});

test('server hint is a candidate only if active in the current calendar and is not an overlap-only hint',()=>{
  const row={...original,fields:{...original.fields,title:'Manuell anderer Name'}};
  const [result]=buildDecisionInbox({rows:[row],suggestions:[{...proposal,details:{...proposal.details,conflicts:[{id:'original',reason:'Mögliche Terminänderung'},{id:'missing',reason:'Mögliche Terminänderung'}]}}]}).mail;
  assert.equal(result.matches.length,1);assert.equal(result.matches[0].linked,false);
  const [overlap]=buildDecisionInbox({rows:[row],suggestions:[{...proposal,details:{...proposal.details,conflicts:[{id:'original',reason:'Mögliche Überschneidung'}]}}]}).mail;
  assert.equal(overlap.matches.length,0);
});

test('Swiss local clock comparisons stay stable on the daylight saving change date',()=>{
  const dst='2027-03-28';
  const row={...original,fields:{...original.fields,title:'Arzttermin',date:dst,time:'16:00'}};
  const [result]=buildDecisionInbox({rows:[row],suggestions:[{...proposal,details:{...proposal.details,title:'Arzttermin',date:dst,time:'17:00'}}]}).mail;
  assert.equal(result.matches[0].date,dst);assert.equal(result.matches[0].time,'16:00');
  assert.equal(result.proposal.time,'17:00');assert.equal(result.changed,true);
});

test('expired mail proposals are excluded on the Swiss local day without modifying historical calendar records or source suggestions',()=>{
  const old={...proposal,id:'expired',details:{...proposal.details,date:'2027-01-12'}};
  const same={...proposal,id:'today',details:{...proposal.details,date:'2027-01-13',time:''}};
  const future={...proposal,id:'future',details:{...proposal.details,date:'2027-01-14'}};
  const all=[old,same,future];
  const snapshot=structuredClone(all);
  assert.deepEqual(activeMailSuggestions(all,'2027-01-13').map(row=>row.id),['today','future']);
  const originalOld={...original,fields:{...original.fields,date:'2027-01-12'}};
  assert.deepEqual(buildDecisionInbox({rows:[originalOld],suggestions:all,today:'2027-01-13'}).mail.map(row=>row.id),['today','future']);
  assert.deepEqual(activeMailSuggestions(all,'2027-01-14').map(row=>row.id),['future']);
  assert.deepEqual(all,snapshot);
  assert.equal(originalOld.fields.date,'2027-01-12');
});

test('legacy administrative cutoff is not an open appointment even though its date is in the future',()=>{
  const real={...proposal,details:{...proposal.details,date:'2027-02-25',time:'14:00'}};
  const cutoff={id:'cutoff',details:{title:'Termin Gespräch',date:'2027-01-10',time:'',evidence:'Bitte richten Sie Fragen und Anliegen bis zum 10.01.2027 an unser Büro.'}};
  assert.deepEqual(activeMailSuggestions([real,cutoff],'2026-12-24').map(r=>r.id),[real.id]);
  assert.equal(cutoff.details.date,'2027-01-10');
});

test('period-scoped decision overview includes overlap with a previous overnight shift but excludes later weeks',()=>{
  const earlier={...shift,fields:{...shift.fields,date:'2027-01-10',time:'22:00',endTime:'04:00',endDate:'2027-01-11'}};
  const first={...original,fields:{...original.fields,date:'2027-01-11',time:'02:00',endTime:'02:30'}};
  const futureShift={...shift,id:'future-shift',fields:{...shift.fields,date:'2027-01-20'}};
  const futureEvent={...original,id:'future-event',fields:{...original.fields,date:'2027-01-20',time:'14:00',endTime:'14:30'}};
  const later={...proposal,id:'later-mail',details:{...proposal.details,date:'2027-01-20'}};
  const result=buildDecisionInbox({rows:[earlier,first,futureShift,futureEvent],suggestions:[proposal,later],today:'2027-01-11',through:'2027-01-17'});
  assert.deepEqual(result.mail.map(x=>x.id),['mail']);
  assert.deepEqual(result.collisions.map(x=>[x.first.row.id,x.other.row.id]),[['shift','original']]);
});

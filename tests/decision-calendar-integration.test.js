import test from 'node:test';
import assert from 'node:assert/strict';
import { expandEvents } from '../src/connected-model.js';
import { buildDecisionInbox } from '../src/decision-inbox-model.js';
const row=(id,fields)=>({id,section:'Kalender',fields});
const day='2027-01-13';

test('the decision inbox honors free remote notes and overnight work with actual source intervals',()=>{
  const rows=[row('shift',{kind:'Schicht',title:'Nachtschicht',date:day,time:'22:00',endDate:'2027-01-14',endTime:'04:00'}),
    row('appointment',{kind:'Termin',title:'Kontrolle',date:'2027-01-14',time:'03:00'})];
  const free={id:'free',provider:'microsoft',title:'Unverbindliche Erinnerung',date:'2027-01-14',time:'03:00',endTime:'03:30',busy:false};
  const suggestion={id:'mail',provider:'microsoft',details:{title:'Andere Aufgabe',date:'2027-01-14',time:'03:30'}};
  const result=buildDecisionInbox({rows,external:[free],suggestions:[suggestion],today:day});
  assert.deepEqual(result.collisions.map(c=>[c.first.row?.id,c.other.row?.id]),[['shift','appointment']]);
  assert.deepEqual(result.mail[0].collisions.map(c=>c.row?.id),['shift']);
});

test('multi-day expanded remote calendar occurrence is a single matching option and never self-collides',()=>{
  const external=expandEvents([{provider:'microsoft',id:'event',title:'Standortgespräch',date:day,endDate:'2027-01-14',time:'22:00',endTime:'04:00',timeEndDate:'2027-01-14'}],day,'2027-01-14');
  const result=buildDecisionInbox({external,suggestions:[{id:'proposal',provider:'microsoft',details:{title:'Standortgespräch',date:day,time:'23:00'}}],today:day});
  assert.equal(result.mail[0].matches.length,1);
  assert.equal(result.mail[0].matches[0].time,'22:00');
  assert.equal(result.mail[0].matches[0].date,day);
  assert.deepEqual(result.collisions,[]);
});

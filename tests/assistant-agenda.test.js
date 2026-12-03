import test from 'node:test';
import assert from 'node:assert/strict';
import { agendaOverlap, mailProposalReply, pendingAgenda, proposalQuestion } from '../src/assistant-agenda.js';

test('mail proposals stay separate from the agenda and retain their source', () => {
  const rows = [
    {id:'other',details:{date:'2026-12-02',title:'Früher'}},
    {id:'first',provider:'microsoft',details:{date:'2026-12-03',title:'Start offen',time:'18:99'}},
    {id:'later',provider:'google',details:{date:'2026-12-03',title:'Termin',time:'15:00',endTime:'16:00'}},
    {id:'bad',details:{date:'2026-12-04',title:'Später'}},
  ];
  const items = pendingAgenda(rows,'2026-12-03');
  assert.deepEqual(items.map(x=>[x.id,x.source,x.time]),[['first','Outlook',''],['later','Gmail','15:00']]);
  assert.match(proposalQuestion(items[0]),/Um welche Uhrzeit/);
  assert.match(proposalQuestion(items[1]),/15:00/);
  assert.match(proposalQuestion({...items[1],reason:'Absage oder Verschiebung'}),/geändert/);
  assert.equal(agendaOverlap(items[1],[{kind:'Schicht',state:'Offen',date:'2026-12-03',time:'10:30',endTime:'17:30'}]),true);
  assert.equal(agendaOverlap(items[0],[{kind:'Schicht',state:'Offen',date:'2026-12-03',time:'10:30',endTime:'17:30'}]),false);
});

test('only a short, unambiguous local mail reply is understood as a time correction', () => {
  assert.deepEqual(mailProposalReply('Ja'),{action:'review'});
  assert.deepEqual(mailProposalReply('Nein, um 14:30'),{action:'review',time:'14:30',explicitMail:false});
  assert.deepEqual(mailProposalReply('nein der termin ist un 15 Uhr'),{action:'review',time:'15:00',explicitMail:true});
  assert.deepEqual(mailProposalReply('Das Gespräch findet um 15.30 Uhr statt.'),{action:'review',time:'15:30',explicitMail:true});
  assert.equal(mailProposalReply('Mein neuer Termin ist um 15 Uhr'),null);
  assert.deepEqual(mailProposalReply('Mailtermin: 9 Uhr'),{action:'review',time:'09:00',explicitMail:true});
  assert.deepEqual(mailProposalReply('Nein'),{action:'leave'});
  assert.equal(mailProposalReply('Kannst du um 14:30 einen neuen Termin eintragen?'),null);
  assert.equal(mailProposalReply('24:00'),null);
});

test('mail chat ignores explicit free slots for conflicts but does not assume a missing status is free', () => {
  const proposal={date:'2026-12-04',time:'11:00'};
  const slot={date:proposal.date,time:'10:30',endTime:'18:00',state:'Offen',kind:'Termin'};
  for (const busy of [false,true,undefined]) {
    assert.equal(agendaOverlap(proposal,[{...slot,external:{busy}}]),busy !== false);
  }
});

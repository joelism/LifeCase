import test from 'node:test';
import assert from 'node:assert/strict';
import { meetingContext, meetingDraft, validMeetingDate } from '../src/meeting-review.js';

test('separates material, explicit commitments and own tasks without inventing dates', () => {
  const draft = meetingDraft('Notizen: Heute erste Rückmeldung\nVereinbarung: Weiter wie besprochen\nAufgabe: Unterlagen schicken bis 10.12.2026\n- Mail prüfen bis Freitag\n- Rückruf bis 13.12.2026 oder 14.12.2026\n- Abgabe evtl. bis 10.12.2026\n- Nie am 31.02.2027\nNotizen: Team war anwesend\nIch rufe noch beim Büro an','2026-12-02');
  assert.match(draft.notes,/Heute erste Rückmeldung/);
  assert.match(draft.notes,/Unterlagen schicken bis 10.12.2026/);
  assert.match(draft.notes,/Team war anwesend/);
  assert.equal(draft.agreements,'Weiter wie besprochen');
  assert.deepEqual(draft.tasks.map(x=>x.due),['2026-12-10','','','','','']);
  assert.deepEqual(draft.tasks.map(x=>x.dateQuestion),[false,true,true,true,false,false]);
  assert.equal(draft.tasks[0].dueEvidence,'bis 10.12.2026');
  assert.equal(validMeetingDate('2027-02-31'),false);
});

test('dossier context omits unrelated, archived and future items', () => {
  const record = (id,section,fields={},archive=null)=>({id,section,fields,archived_at:archive});
  const dossier = record('case','Fälle',{title:'Dossier',documentIds:['doc'], relatedIds:['reverse']});
  const source = { date:'2026-12-03',row:record('current','Gespräche',{caseIds:['case']}) };
  const previous = record('past','Gespräche',{title:'Altes Gespräch',date:'2026-11-21',status:'Durchgeführt',notes:'Stand A',nextSteps:'Nachfragen',caseIds:['case']});
  const future = record('future','Chronik',{date:'2026-12-04',notes:'Noch nicht relevant',caseIds:['case']});
  const archived = record('archived','Chronik',{date:'2026-11-21',caseIds:['case']},'2026-12-01');
  const done = record('done','Kalender',{kind:'Aufgabe',status:'Erledigt',caseIds:['case']});
  const open = record('task','Kalender',{kind:'Aufgabe',status:'Offen',caseIds:['case']});
  const wrong = record('wrong','Kalender',{kind:'Aufgabe',status:'Offen',caseIds:['other']});
  const reversed = record('reverse','Chronik',{date:'2026-11-20',notes:'Von Dossier verknüpft'});
  const summary = meetingContext([dossier,source.row,previous,future,archived,done,open,wrong,reversed],source);
  assert.deepEqual(summary.evidence.map(row=>row.id),['past','reverse']);
  assert.equal(summary.evidence[0].open,'Nachfragen');
  assert.deepEqual(summary.open,[open]);
});

test('dictated sentences with inserted punctuation keep separate own tasks', () => {
  const draft = meetingDraft('Notizen: Rückmeldung war positiv. Ich sende die Formulare bis 16.12.2026. Ich frage das Büro an.', '2026-12-02');
  assert.match(draft.notes,/^Rückmeldung war positiv\./);
  assert.match(draft.notes,/Ich sende die Formulare/);
  assert.deepEqual(draft.tasks.map(x=>x.due),['2026-12-16','']);
});


test('third-party and uncertain commitments remain in the protocol; closed work produces no draft task', () => {
  const draft=meetingDraft('Aufgaben\nNora bestätigt den Termin bis 10.12.2026\nLuca fragt die Ausbildungsleitung bis 11.12.2026\nIch schicke meinen Entwurf bis 12.12.2026\nIch muss die Liste nicht mehr schicken\nIch habe die Mail bereits geschickt\n- [x] Versand prüfen bis 13.12.2026\nIch kläre den Termin vielleicht bis 13.12.2026','2026-12-03');
  assert.deepEqual(draft.tasks.map(x=>[x.due,x.mine]),[['2026-12-10',false],['2026-12-11',false],['2026-12-12',true],['',false]]);
  for (const evidence of ['Nora bestätigt den Termin bis 10.12.2026','Luca fragt die Ausbildungsleitung bis 11.12.2026','nicht mehr schicken','bereits geschickt']) assert.ok(draft.notes.includes(evidence));
  assert.equal(meetingDraft('Notizen: Rückmeldung gut. Ich kläre morgen, wer die Freigabe erteilt.','2026-12-03').tasks[0].mine,true);
});

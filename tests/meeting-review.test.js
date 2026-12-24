import test from 'node:test';
import assert from 'node:assert/strict';
import { linkedMeetingTasks, matchingMeetingTasks, meetingContext, meetingDraft, meetingTaskIdentity, validMeetingDate } from '../src/meeting-review.js';

test('separates material, explicit commitments and own tasks without inventing dates', () => {
  const draft = meetingDraft('Notizen: Heute erste Rückmeldung\nVereinbarung: Weiter wie besprochen\nAufgabe: Unterlagen schicken bis 10.12.2026\n- Mail prüfen bis Freitag\n- Rückruf bis 13.12.2026 oder 14.12.2026\n- Abgabe evtl. bis 10.12.2026\n- Nie am 31.02.2027\nNotizen: Team war anwesend\nIch rufe noch beim Büro an','2026-12-02');
  assert.equal(draft.notes,'Heute erste Rückmeldung\nTeam war anwesend');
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
  assert.equal(draft.notes,'Rückmeldung war positiv.');
  assert.deepEqual(draft.tasks.map(x=>x.due),['2026-12-16','']);
});

test('only clear own tasks are preselected; negative/completed lines stay as notes and third-party or uncertain tasks require explicit approval', () => {
  const draft = meetingDraft('Ich muss das Formular nicht mehr schicken bis 05.01.2027.\nAufgaben: Herr Beispiel sendet mir die Unterlagen bis 05.01.2027.\n- Max Beispiel soll die Praxis anrufen\n- Formular ist bereits eingereicht.\n- Ich soll die Rechnung vielleicht bis 05.01.2027 bezahlen.\n- Unterlagen schicken bis 05.01.2027\nNotizen: Team informiert','2026-12-24');
  assert.deepEqual(draft.tasks.map(task=>task.selected),[false,false,false,true]);
  assert.equal(draft.tasks[2].due,'');
  assert.equal(draft.tasks[3].due,'2027-01-05');
  assert.match(draft.notes,/nicht mehr schicken/);
  assert.match(draft.notes,/bereits eingereicht/);
  assert.ok(draft.tasks.slice(0,3).every(task=>task.reviewReason));
});

test('reverse-only dossier links retain scope and an explicit no-dossier choice overrides them', () => {
  const record=(id,section,fields={})=>({id,section,fields});
  const dossier=record('case','Fälle',{title:'Ausbildung',relatedIds:['visit','old']});
  const visit=record('visit','Kalender',{title:'Feedback',date:'2027-01-05'});
  const task=record('task','Kalender',{title:'Fragen',kind:'Aufgabe',status:'Offen',caseIds:['case']});
  const old=record('old','Gespräche',{title:'Vorheriges Gespräch',date:'2026-12-21',status:'Durchgeführt',notes:'Rückmeldung'});
  const wrong=record('wrong','Kalender',{kind:'Aufgabe',caseIds:['else']});
  const rows=[dossier,visit,task,old,wrong], source={row:visit,date:'2027-01-05'};
  assert.deepEqual(meetingContext(rows,source).cases,[dossier]);
  assert.deepEqual(meetingContext(rows,source).open,[task]);
  assert.deepEqual(meetingContext(rows,source).evidence.map(x=>x.id),['old']);
  assert.deepEqual(meetingContext(rows,source,{fields:{caseIds:[]}}).cases,[]);
});

test('meeting task review flags the same action with a modified deadline without equating unrelated or archived tasks', () => {
  const rows=[
    {id:'one',section:'Kalender',fields:{title:'Unterlagen schicken bis 05.01.2027',kind:'Aufgabe',date:'2027-01-05',relatedIds:['protocol']}},
    {id:'two',section:'Kalender',fields:{title:'Unterlagen schicken bis 07.01.2027',kind:'Aufgabe',date:'2027-01-07',relatedIds:['other']}},
    {id:'three',section:'Kalender',archived_at:'2026-12-20',fields:{title:'Unterlagen schicken',kind:'Aufgabe',relatedIds:['protocol']}}
  ];
  assert.deepEqual(linkedMeetingTasks(rows,'protocol').map(row=>row.id),['one']);
  assert.deepEqual(matchingMeetingTasks(rows,'protocol','Unterlagen schicken bis 07.01.2027','2027-01-07'),[{row:rows[0],sameDate:false}]);
  assert.deepEqual(matchingMeetingTasks(rows,'protocol','Unterlagen schicken','2027-01-05'),[{row:rows[0],sameDate:true}]);
  assert.deepEqual(matchingMeetingTasks(rows,'protocol','Rechnung bezahlen','2027-01-05'),[]);
  assert.equal(meetingTaskIdentity('Unterlagen schicken bis 7. Januar 2027'),meetingTaskIdentity('Unterlagen schicken bis 05.01.2027'));
});


test('passive notification and an explicitly named third-party task are neither assumed own actions nor preselected',()=>{
  const draft=meetingDraft('Ich werde angerufen.\nAufgaben: Max: Unterlagen schicken bis 05.01.2027\n- Max sendet mir das Formular\n- Ich werde das Formular schicken','2026-12-24');
  assert.deepEqual(draft.tasks.map(task=>task.selected),[false,false,false,true]);
});

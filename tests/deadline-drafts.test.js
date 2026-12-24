import test from 'node:test';
import assert from 'node:assert/strict';
import { documentDeadlineDrafts, isDeadlineLine, isDeadlineOnlyLine, mailTaskDraft } from '../src/deadline-drafts.js';
import { documentDeadlines } from '../src/scan-intake.js';

const reference = new Date('2026-12-24T05:00:00Z');
const fromDocument = text => documentDeadlineDrafts(text, reference);

test('document scan offers the explicit action, date and supporting original line for review', () => {
  const sentence = 'Bitte reichen Sie das Formular spätestens am 10.01.2027 ein.';
  const [draft] = documentDeadlines('Brief vom 02.12.2026\n' + sentence, reference);
  assert.deepEqual(draft, { kind:'Frist', title:'Das Formular einreichen', date:'2027-01-10', time:'', endTime:'', evidence:sentence });
  assert.equal(fromDocument('Bitte Unterlagen bis 2027-02-11 einreichen.')[0].title, 'Unterlagen einreichen');
  assert.equal(fromDocument('Bitte bezahlen Sie die Rechnung bis 10. Januar 2027.')[0].title,'Die Rechnung bezahlen');
  assert.equal(fromDocument('Reichen Sie das Formular bis am 10.01.2027 ein.')[0].date,'2027-01-10');
  assert.equal(fromDocument('Bitte reichen Sie das Formular bis zum 10.01.2027 ein.')[0].title,'Das Formular einreichen');
});

test('an exact deadline marker, including a payment deadline, is distinct from an issue date', () => {
  assert.equal(fromDocument('Brief vom 01.01.2027: Frist: 10.01.2027')[0].date,'2027-01-10');
  assert.equal(fromDocument('Zahlungsfrist: 10.01.2027')[0].date,'2027-01-10');
  assert.equal(fromDocument('Die Frist ist der 10.01.2027')[0].date,'2027-01-10');
  assert.deepEqual(fromDocument('Brief vom 01.01.2027'),[]);
});

test('ambiguous, inferred, invalid or relative dates stay empty', () => {
  for (const input of [
    'Bitte reichen Sie das Formular bis 10.01. ein.',
    'Bitte reichen Sie das Formular innert 10 Tagen ab Erhalt ein.',
    'Bitte reichen Sie das Formular innerhalb von zwei Wochen ein.',
    'Einsendeschluss: 10.12.2026 oder 11.12.2026',
    'Frist: 10.12.2026, 11.12.2026',
    'Frist: 10. oder 11.12.2026',
    'Frist: 31.02.2027',
    'Fristverlängerung bis voraussichtlich 10.01.2027',
    'Frist: 10.01.2027 und sonst 10.02.2027',
  ]) {
    assert.equal(fromDocument(input)[0]?.date, '',input);
  }
  assert.equal(fromDocument('Senden Sie eine Kopie innert 10 Tagen ab Erhalt.')[0].title,'Eine Kopie senden');
});

test('negative and already satisfied instructions do not generate deadlines; scanner can also exclude them from its appointment fallback', () => {
  for (const sentence of [
    'Bitte reichen Sie das Formular spätestens am 10.01.2027 nicht ein.',
    'Es muss keine Rechnung bis 10.01.2027 bezahlt werden.',
    'Das Formular wurde bereits eingereicht. Frist: 10.01.2027',
    'Die Frist entfällt: 10.01.2027',
  ]) {
    // Generic negative text can be detected by the separate deadline signal.
    assert.equal(isDeadlineLine(sentence),true,sentence);
    assert.deepEqual(fromDocument(sentence),[],sentence);
  }
});

test('a source excerpt never silently disappears behind a truncated line', () => {
  const line = 'Bitte reichen Sie das Formular spätestens am 10.01.2027 ein. ' + 'Hinweis '.repeat(80);
  const [draft] = fromDocument(line);
  assert.equal(draft.date,'');
  assert.equal(draft.title,'Frist aus Schreiben');
  assert.ok(draft.evidence.length <= 400);
});

test('mail follow-up opens an editable task seeded only from the current message', () => {
  const line='Bitte reichen Sie das Formular spätestens am 10.01.2027 ein.';
  const draft = mailTaskDraft({subject:'Dossier Test',text:line+'\n--- Ursprüngliche Nachricht ---\nBitte bezahlen Sie die Rechnung bis 02.02.2027.'},reference);
  assert.equal(draft.kind,'Aufgabe');
  assert.equal(draft.title,'Das Formular einreichen');
  assert.equal(draft.date,'2027-01-10');
  assert.match(draft.notes,/Formular/);
  assert.doesNotMatch(draft.notes,/Rechnung/);
});

test('mail follow-up never picks a due date from multiple tasks, an old quoted message or an absent deadline', () => {
  const multiple = mailTaskDraft({subject:'Zwei Aufträge',text:'Bitte reichen Sie das Formular spätestens am 10.01.2027 ein.\nBitte bezahlen Sie die Rechnung bis 02.02.2027.'},reference);
  assert.equal(multiple.title,'Nachfassen · Zwei Aufträge');
  assert.equal(multiple.date,'');
  assert.match(multiple.notes,/Formular/);
  assert.match(multiple.notes,/Rechnung/);
  const old = mailTaskDraft({subject:'Re: Rückfrage',text:'Vielen Dank.\n> Bitte reichen Sie das Formular spätestens am 10.01.2027 ein.'},reference);
  assert.equal(old.date,'');
  assert.equal(old.notes,'');
  const absent = mailTaskDraft({subject:'Status',text:'Danke, wir melden uns.'},reference);
  assert.equal(absent.date,'');
});

test('a clear request without a due date offers its actionable task title but never invents a deadline', () => {
  const draft=mailTaskDraft({subject:'Dokument',text:'Bitte senden Sie den Nachweis zu.'},reference);
  assert.equal(draft.title,'Den Nachweis zusenden');
  assert.equal(draft.date,'');
  assert.match(draft.notes,/Nachweis/);
  const descriptive=mailTaskDraft({subject:'Dokument',text:'Die Unterlagen einreichen.'},reference);
  assert.equal(descriptive.title,'Nachfassen · Dokument');
  assert.equal(descriptive.date,'');
});

test('scanner retains genuine appointment evidence instead of filtering all deadline-marked lines', () => {
  const arrival = 'Arzttermin am 10.01.2027 um 15:00 Uhr; bitte spätestens um 14:45 eintreffen.';
  const mixed = 'Arzttermin am 10.01.2027 um 15:00 Uhr; bitte Formular spätestens am 08.01.2027 einreichen.';
  const negative = 'Bitte reichen Sie das Formular spätestens am 10.01.2027 nicht ein.';
  assert.deepEqual(fromDocument(arrival),[]);
  assert.equal(isDeadlineOnlyLine(arrival), false);
  assert.equal(isDeadlineOnlyLine(mixed), false);
  assert.equal(fromDocument(mixed)[0]?.date, '2027-01-08');
  assert.equal(isDeadlineOnlyLine(negative), true);
});

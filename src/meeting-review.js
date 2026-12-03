import { readDates } from '../supabase/functions/lifecase-connect/appointment-intake.js';
import { dateOf, isActive, linksOf, nameOf, sectionOf, value } from './model.js';

const clean = (s, size) => String(s ?? '').trim().slice(0, size);
const normalized = s => clean(s, 240).toLocaleLowerCase('de-CH').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export const validMeetingDate = date => /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date + 'T12:00:00Z').toISOString().startsWith(date);
const array = v => Array.isArray(v) ? v : [];

/** Only explicitly linked, active dossier context. Do not infer dossier from a similar title. */
export function meetingContext(rows, source, preparation) {
  const ids = new Set([...array(source?.row?.fields?.caseIds), ...array(preparation?.fields?.caseIds)]);
  const cases = rows.filter(row => isActive(row) && sectionOf(row) === 'Fälle' && ids.has(row.id));
  const allowed = new Set(cases.map(row => row.id));
  const reverse = new Set(cases.flatMap(linksOf));
  const scoped = rows.filter(row => isActive(row) && row.id !== source?.row?.id &&
    (reverse.has(row.id) || array(row.fields?.caseIds).some(id => allowed.has(id))));
  const evidence = scoped.filter(row => ['Chronik', 'Gespräche'].includes(sectionOf(row)) &&
    (sectionOf(row) !== 'Gespräche' || value(row, 'status') === 'Durchgeführt') &&
    (!source?.date || dateOf(row) <= source.date))
    .sort((a,b) => dateOf(b).localeCompare(dateOf(a)) || String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')))
    .slice(0,3)
    .map(row => ({ id:row.id, title:nameOf(row), date:dateOf(row),
      text:clean(value(row,'agreements') || value(row,'notes') || value(row,'nextSteps'),320),
      open:clean(value(row,'nextSteps'),240) }));
  const open = scoped.filter(row => sectionOf(row) === 'Kalender' && ['Aufgabe','Frist','Wiedervorlage'].includes(value(row,'kind')) &&
    !['Erledigt','Abgesagt'].includes(value(row,'status'))).sort((a,b)=>
      (value(a,'date') || '9999').localeCompare(value(b,'date') || '9999')).slice(0,6);
  return {cases, evidence, open};
}

const taskHeader = /^(?:(?:meine )?aufgaben?|to[- ]?dos?|nächste schritte|mein(?:e)? nächst(?:e|en) schritt(?:e)?|ich erledige)\s*(?::\s*(.*))?$/iu;
const agreementHeader = /^(?:vereinbarung(?:en)?|beschluss|beschlüsse|abgemacht|entschieden)\s*:\s*(.*)$/iu;
const notesHeader = /^(?:notizen|gesprächsnotizen|besprochen|protokoll)\s*:\s*(.*)$/iu;
const ownedAction = /^ich (?:werde|muss|soll|schicke|sende|reiche|frage|rufe|prüfe|kläre|erledige|vereinbare|organisiere|bringe|kümmere|bestätige)\b/iu;
const closedAction = /^(?:\[(?:x|✓)\]\s*|(?:erledigt|abgesagt|storniert|entfällt|abgeschlossen)\s*:)|\b(?:abgesagt|storniert|entfällt|erledigt|abgeschlossen)\s*[.!]?$|\b(?:muss|soll)\b[^.!?]*\bnicht mehr\s+(?!(?:als|so|kosten|dauern)\b)|^ich (?:habe|hab|bin)\b.*\b(?:geschickt|gesendet|eingereicht|erledigt|abgegeben|informiert|angerufen|bestätigt|abgesagt|abgeschlossen)\s*[.!]?$/iu;
const uncertainOwnership = /\b(?:wir|vielleicht|möglicherweise|falls|wenn|voraussichtlich|eventuell|könnte|müsste|sollte|stattdessen)\b|\?/iu;
const dueMarker = /\b(?:bis(?:\s+(?:zum|am|spätestens))?|spätestens(?:\s+(?:am|bis))?|fällig(?:lichkeit)?\s*(?:am|:)|terminfrist\s*:)\s*/giu;
const ambiguous = /\b(?:oder|alternativ|voraussichtlich|möglicherweise|eventuell|evtl|vielleicht|falls|ungefähr|frühestens|in etwa|noch nicht sicher)\b|\?/iu;

function taskFrom(line, reference, mine) {
  const dateMentions = readDates(line, reference);
  const markers = [...line.matchAll(dueMarker)];
  const possibilities = markers.flatMap(marker => {
    const tail = line.slice(marker.index + marker[0].length);
    return readDates(tail, reference).filter(d => d.index === 0 && d.explicitYear).map(d => ({
      date:d.date, evidence:line.slice(marker.index, marker.index + marker[0].length + d.length)
    }));
  });
  const certain = possibilities.length === 1 && dateMentions.length === 1 && !ambiguous.test(line) ? possibilities[0] : null;
  return {title: clean(line,180), due: certain?.date ?? '', dueEvidence: certain?.evidence ?? '',
    dateQuestion: Boolean(!certain && markers.length),
    source: clean(line,500), mine};
}

/** Turn entered notes into reversible suggestions. A deadline requires a clear cue and full date, never a guessed year. */
export function meetingDraft(raw, onDate) {
  const lines = clean(raw,12000).split(/[\r\n]+|(?<=[.!?])\s+(?=(?:notizen|gesprächsnotizen|besprochen|protokoll|vereinbarung(?:en)?|abgemacht|beschluss|beschlüsse|aufgaben?|to[- ]?dos?|nächste schritte)\s*:|ich (?:werde|muss|soll|schicke|sende|reiche|frage|rufe|prüfe|kläre|erledige|vereinbare|organisiere|bringe|kümmere|bestätige)\b)/iu).map(s => s.trim().replace(/^(?:[-*•]|\d+[.)])\s+/u,'')).filter(Boolean);
  const reference = validMeetingDate(onDate) ? new Date(onDate + 'T12:00:00Z') : new Date();
  const tasks = [], agreements = [], notes = [];
  let mode = 'notes';
  for (let line of lines) {
    const header = taskHeader.exec(line) || agreementHeader.exec(line) || notesHeader.exec(line);
    if (header) {
      mode = taskHeader.test(line) ? 'tasks' : agreementHeader.test(line) ? 'agreements' : 'notes';
      line = header[1];
    }
    if (!line) continue;
    const owned = ownedAction.test(line);
    const closed = closedAction.test(line);
    if (!closed && (mode === 'tasks' || owned)) tasks.push(taskFrom(line,reference, owned && !uncertainOwnership.test(line)));
    // Keep the wording (including external owners and dates) independently of what becomes a calendar task.
    if (mode === 'agreements') agreements.push(line);
    else notes.push(line);
  }
  return {
    notes: notes.length ? notes.join('\n') : clean(raw,12000),
    agreements: agreements.join('\n'),
    tasks: [...new Map(tasks.map(row=>[normalized(row.title)+'|'+row.due,row])).values()].slice(0,20),
  };
}

export const meetingTaskFingerprint = task => [normalized(task.title),task.date || ''].join('|');

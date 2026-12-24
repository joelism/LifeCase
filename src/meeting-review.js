import { readDates } from '../supabase/functions/lifecase-connect/appointment-intake.js';
import { dateOf, isActive, nameOf, sectionOf, value } from './model.js';
import { preparationRecords } from './preparation-links.js';

const clean = (s, size) => String(s ?? '').trim().slice(0, size);
const normalized = s => clean(s, 240).toLocaleLowerCase('de-CH').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export const validMeetingDate = date => /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date + 'T12:00:00Z').toISOString().startsWith(date);
const array = v => Array.isArray(v) ? v : [];

/** Only explicitly linked, active dossier context. Do not infer dossier from a similar title. */
export function meetingContext(rows, source, preparation) {
  const {cases, scoped} = preparationRecords(rows,source,preparation);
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

const taskHeader = /^(?:aufgaben?|to[- ]?dos?|nächste schritte|mein(?:e)? nächst(?:e|en) schritt(?:e)?|ich erledige)\s*:\s*(.*)$/iu;
const agreementHeader = /^(?:vereinbarung(?:en)?|beschluss|beschlüsse|abgemacht|entschieden)\s*:\s*(.*)$/iu;
const notesHeader = /^(?:notizen|gesprächsnotizen|besprochen|protokoll)\s*:\s*(.*)$/iu;
const ownedAction = /^ich (?:werde|muss|soll|schicke|sende|reiche|frage|rufe|prüfe|erledige|vereinbare|organisiere|bringe)\b/iu;
const negativeOrDone = /\b(?:nicht\s+(?:mehr|nötig|notwendig|erforderlich|einzureichen|nachzureichen|zu\s+\p{L}+)|bereits\s+(?:eingereicht|abgegeben|erledigt|verschickt|gesendet|bezahlt|abgeschickt|geprüft|beantragt)|schon\s+(?:erledigt|eingereicht|bezahlt|abgegeben|verschickt|gesendet)|entfällt|abgesagt|kein(?:e[nmrs]?)?\s+(?:weiterer?n?\s+)?(?:Handlungsbedarf|Aufgabe|Abgabe))\b/iu;
const externalActor = /^(?:herr|frau|dr\.?|die\s+(?:praxis|schule|IV|versicherung|verwaltung|ärztin|therapeutin|stelle|firma)|das\s+(?:sekretariat|büro)|er|sie|man|wir)\b/iu;
const namedOwner = /^\p{Lu}[\p{L}.-]*(?:\s+\p{Lu}[\p{L}.-]*)*\s*:/u;
const ownDirectAction = /^ich\s+(?:schicke|sende|reiche|frage|rufe|prüfe|erledige|vereinbare|organisiere|bringe)\b/iu;
const actionRequest = /\b(?:schicken|senden|reichen|einreichen|nachreichen|abgeben|prüfen|anrufen|rückruf|fragen|nachfassen|zahlen|bezahlen|unterschreiben|bringen|holen|klären|organisieren|vereinbaren|ausfüllen|bestätigen|erledigen|vorbereiten|beantragen|anmelden|antworten|besprechen)\b/iu;
const indirectActor = /\b(?:soll|sollen|sollte|sollten|wird|werden|muss|müssen|möchte|möchten)\b/iu;
const dueMarker = /\b(?:bis(?:\s+(?:zum|am|spätestens))?|spätestens(?:\s+(?:am|bis))?|fällig(?:lichkeit)?\s*(?:am|:)|terminfrist\s*:)\s*/giu;
const ambiguous = /\b(?:oder|alternativ|voraussichtlich|möglicherweise|eventuell|evtl|vielleicht|falls|ungefähr|frühestens|in etwa|noch nicht sicher)\b|\?/iu;

function taskFrom(line, reference) {
  const dateMentions = readDates(line, reference);
  const markers = [...line.matchAll(dueMarker)];
  const possibilities = markers.flatMap(marker => {
    const tail = line.slice(marker.index + marker[0].length);
    return readDates(tail, reference).filter(d => d.index === 0 && d.explicitYear).map(d => ({
      date:d.date, evidence:line.slice(marker.index, marker.index + marker[0].length + d.length)
    }));
  });
  const certain = possibilities.length === 1 && dateMentions.length === 1 && !ambiguous.test(line) ? possibilities[0] : null;
  const uncertain=ambiguous.test(line), external=externalActor.test(line)||namedOwner.test(line);
  // A named other's commitment, an uncertain sentence or an unclassified task
  // must not become the user's selected action merely because of a heading.
  const selected = !uncertain && !external && (ownDirectAction.test(line) || actionRequest.test(line) && (ownedAction.test(line) || !indirectActor.test(line)));
  return {title: clean(line,180), due: certain?.date ?? '', dueEvidence: certain?.evidence ?? '',
    dateQuestion: Boolean(!certain && markers.length), selected,
    reviewReason: external ? 'Zuständigkeit prüfen: Zusage einer anderen Person oder Gruppe.' :
      uncertain ? 'Noch nicht eindeutig; bitte bewusst übernehmen.' : !selected ? 'Zuständigkeit oder Handlung prüfen.' : '',
    source: clean(line,500)};
}

/** Turn entered notes into reversible suggestions. A deadline requires a clear cue and full date, never a guessed year. */
export function meetingDraft(raw, onDate) {
  const lines = clean(raw,12000).split(/[\r\n]+|(?<=[.!?])\s+(?=(?:notizen|gesprächsnotizen|besprochen|protokoll|vereinbarung(?:en)?|abgemacht|beschluss|beschlüsse|aufgaben?|to[- ]?dos?|nächste schritte)\s*:|ich (?:werde|muss|soll|schicke|sende|reiche|frage|rufe|prüfe|erledige|vereinbare|organisiere|bringe)\b)/iu).map(s => s.trim().replace(/^(?:[-*•]|\d+[.)])\s+/u,'')).filter(Boolean);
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
    if (mode === 'tasks' || ownedAction.test(line)) {
      if (negativeOrDone.test(line) || /\bnicht\b/iu.test(line)) notes.push(line);
      else tasks.push(taskFrom(line,reference));
    }
    else if (mode === 'agreements') agreements.push(line);
    else notes.push(line);
  }
  return {
    notes: notes.length ? notes.join('\n') : clean(raw,12000),
    agreements: agreements.join('\n'),
    tasks: [...new Map(tasks.map(row=>[normalized(row.title)+'|'+row.due,row])).values()].slice(0,20),
  };
}

export const meetingTaskFingerprint = task => [normalized(task.title),task.date || ''].join('|');
export function linkedMeetingTasks(rows, protocolId) {
  return rows.filter(row => isActive(row) && sectionOf(row)==='Kalender' &&
    ['Aufgabe','Frist','Wiedervorlage'].includes(value(row,'kind')) &&
    array(value(row,'relatedIds')).includes(protocolId));
}
export function meetingTaskIdentity(title) {
  let label=String(title??'');
  const parts=[...label.matchAll(dueMarker)].flatMap(marker=>{
    const start=marker.index+marker[0].length;
    const date=readDates(label.slice(start),new Date()).find(value=>value.index===0&&value.explicitYear);
    return date?[{start:marker.index,end:start+date.length}]:[];
  });
  for(const part of parts.reverse())label=label.slice(0,part.start)+' '+label.slice(part.end);
  return normalized(label);
}
export function matchingMeetingTasks(rows, protocolId, title, date) {
  const key=meetingTaskIdentity(title);
  if(!key)return [];
  return linkedMeetingTasks(rows,protocolId).filter(row=>meetingTaskIdentity(nameOf(row))===key)
    .map(row=>({row, sameDate:(value(row,'date')||'')===(date||'')}));
}

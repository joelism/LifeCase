import { isAdministrativeMailDate } from '../supabase/functions/lifecase-connect/appointment-intake.js';
import { displayedAgenda, providers } from './connected-model.js';
import { calendarRecordTitle } from './calendar-assistant.js';
import { calendarOverlap } from './calendar-conflicts.js';
import { isActive, nameOf, sectionOf, today as swissToday } from './model.js';

const isClock = x => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(x ?? '');
const isDate = x => /^\d{4}-\d{2}-\d{2}$/.test(x ?? '') && Number.isFinite(Date.parse(x)) && new Date(x).toISOString().slice(0,10) === x;
const eventKinds = new Set(['Termin', 'Gespräch', 'Arztbesuch']);
const blockingKinds = new Set([...eventKinds, 'Schicht', 'Pause']);
const generic = new Set(['termin', 'gesprach', 'besprechung', 'meeting', 'einladung', 'erinnerung', 'arzt', 'termin aus dokument']);
const eventName = e => e.external ? e.external.title : calendarRecordTitle(e.row);
const eventId = e => e.external ? 'external:' + e.external.provider + ':' + e.external.id + ':' + (e.external.originalDate || e.date) : 'record:' + e.row.id;
const sourceFor = e => e.external ? providers[e.external.provider]?.calendar || 'Verbundener Kalender' :
  e.kind === 'Schicht' ? 'Arbeitsplan / LifeCase' : 'LifeCase-Kalender';
const canonical = s => String(s ?? '').normalize('NFKD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('de-CH')
  .replace(/^(?:(?:re|aw|wg|fw|fwd|terminvorschlag|terminbestaetigung|terminbestatigung|einladung|verschiebung|absage|erinnerung)\s*:\s*)+/u,'')
  .replace(/ß/g,'ss').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const titleIdentity = text => canonical(String(text ?? '')
  .replace(/\b(?:(?:um|ab)\s+)?\d{1,2}:\d{2}(?:\s*Uhr)?\b|\b\d{1,2}[.]\d{2}\s*Uhr\b/giu,' ')
  .replace(/\b(?:am\s+)?\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?\b/giu,' '))
  .replace(/^(?:terminbestatigung|terminbestaetigung|terminverschiebung|terminanderung|terminaenderung|terminvorschlag)\s+/u,'')
  .replace(/\s+/g,' ').trim();
const appointmentFamily = title => /^(?:arzttermin|arztbesuch|arzt kontrolltermin|arztlicher kontrolltermin|arztliche kontrolle)$/.test(title) ? 'arzttermin' : '';
const eventLocation = event => String(event.row?.fields?.location || event.external?.location || '');
const exactLocation = (a,b) => !a || !b || canonical(a) === canonical(b);

// Cancellation and rescheduling must not be collapsed into one flag. A combined parser
// reason needs clear evidence of a NEW appointment before it is reviewable as a move.
export function mailAppointmentIntent(details = {}) {
  const evidence = [details.title, details.evidence].filter(Boolean).join(' ');
  const reason = String(details.reason || '');
  const actualCancellation = /\b(?:abgesagt|storniert|annulliert|entfallt|entfällt|findet nicht statt|terminabsage|absage)\b/iu.test(evidence) &&
    !/\b(?:nicht abgesagt|nicht storniert)\b/iu.test(evidence);
  const change = /verschieb|verschob|verleg|statt am|statt um|terminanderung|terminänderung|neuer termin|neue (?:uhrzeit|zeit)|nun (?:am|um)|neu (?:am|um)/iu.test(evidence + ' ' + reason);
  const combined = /absage.*verschieb|verschieb.*absage/iu.test(reason);
  const clearChange = /verschieb|verschob|verleg|statt am|statt um|terminanderung|terminänderung|neuer termin|neue (?:uhrzeit|zeit)|nun (?:am|um)|neu (?:am|um)/iu.test(evidence);
  return actualCancellation || (/absage|abgesagt|storniert/i.test(reason) && !combined && !clearChange) ? 'cancel' :
    combined && !clearChange ? 'ambiguous' : change ? 'reschedule' : 'appointment';
}
export function mailEventMatch(event,item) {
  const details = item.details || {};
  if (!eventKinds.has(event.kind)) return null;
  const fields = event.row?.fields || {};
  const directSource = Boolean(item.intake_key && (fields.intakeKey === item.intake_key ||
    (Array.isArray(fields.mailSuggestionKeys) && fields.mailSuggestionKeys.includes(item.intake_key))));
  const serverHint = Array.isArray(details.conflicts) && details.conflicts.some(candidate => candidate?.id === event.row?.id &&
    event.row?.id && !/überschneid|uberschneid|overlap/i.test(candidate.reason || ''));
  const existingTitle = titleIdentity(event.title), mailTitle = titleIdentity(details.title);
  const sameTitle = Boolean(mailTitle && existingTitle === mailTitle && !generic.has(mailTitle));
  const similarGeneric = appointmentFamily(existingTitle) && appointmentFamily(existingTitle) === appointmentFamily(mailTitle);
  const rescheduled = mailAppointmentIntent(details) === 'reschedule';
  const sameDay = event.date === details.date;
  const nearDay = rescheduled && Math.abs(Date.parse(event.date)-Date.parse(details.date)) <= 7 * 86400000;
  if (!directSource && !serverHint && !((sameTitle || similarGeneric) && (sameDay || nearDay))) return null;
  return {...event, location:eventLocation(event), linked:directSource,
    matchReason:directSource ? 'Gleiche Mailquelle' : !exactLocation(eventLocation(event),details.location) ? 'Ähnlicher Titel, anderer Ort' :
      similarGeneric ? 'Ähnlicher Arzttermin' : serverHint ? 'Mögliche Änderung laut Mailprüfung' : 'Gleicher Titel',
    changed:!exactMailEvent(event,details)};
}
const eventData = e => ({...e, key:eventId(e), title:eventName(e), source:sourceFor(e),
  date:e.external?.originalDate || e.date, time:e.external?.originalTime ?? e.time});

export function possibleDecisionConflict(a,b) {
  return calendarOverlap(a,b);
}
export function exactMailEvent(a,b) {
  return a.date === b.date && isClock(a.time) && a.time === b.time;
}

// A proposal is open only while its appointment date is today or in the
// future (Swiss local day). Do not delete it or touch the actual calendar.
// Keep today's proposals even if their clock time was not reliably captured.
export function activeMailSuggestions(suggestions = [], day = swissToday()) {
  return suggestions.filter(item=>item?.id && item.details?.title && isDate(item.details.date) &&
    (!day || item.details.date >= day) &&
    // Legacy false suggestions can be
    // hidden without deleting their source evidence.
    !isAdministrativeMailDate(item.details.evidence,item.details.date));
}

// The automatic ingestion RPC creates calendar records without a suggestion;
 // an explicitly reviewed mail has the same intake key as its suggestion.
export function recentMailAppointments(rows = [], now = new Date()) {
  const end=now.getTime(), start=end-24*3600000;
  return rows.filter(row=>{
    const f=row.fields || {}, created=Date.parse(row.created_at);
    return isActive(row) && sectionOf(row)==='Kalender' && eventKinds.has(f.kind) &&
      ['microsoft','google'].includes(f.intakeSource) && typeof f.intakeKey==='string' &&
      /^mail:(?:microsoft|google):[a-f0-9]{64}:\d{4}-\d{2}-\d{2}:(?:[01]\d|2[0-3]):[0-5]\d$/.test(f.intakeKey) &&
      Number.isFinite(created) && created>=start && created<=end &&
      !['Abgesagt','Storniert','Archiviert'].includes(f.status);
  }).sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at));
}
export function automaticMailAppointments(rows, reviewedKeys, now = new Date()) {
  if(!(reviewedKeys instanceof Set)) return [];
  return recentMailAppointments(rows,now).filter(row=>!reviewedKeys.has(row.fields.intakeKey));
}

export function buildDecisionInbox({ rows = [], external = [], suggestions = [], today, through } = {}) {
  const agenda = [...new Map(displayedAgenda(rows, external).filter(e => e.state === 'Offen' &&
    blockingKinds.has(e.kind) && isDate(e.date)).map(e => [eventId(e),eventData(e)])).values()]
    .sort((a,b)=>(a.date + (a.time || '00:00')).localeCompare(b.date + (b.time || '00:00')));
  const mail = activeMailSuggestions(suggestions,today || '').filter(item=>!through||item.details.date<=through).map(item => {
    const d = item.details;
    const proposal = {date:d.date,time:d.time,endTime:d.endTime,endDate:d.endDate};
    const matches = agenda.map(event => mailEventMatch(event,item)).filter(Boolean)
      .sort((a,b) => Number(b.linked) - Number(a.linked) || a.date.localeCompare(b.date) || String(a.time).localeCompare(String(b.time)));
    const collisions = agenda.filter(e => !matches.some(m => m.key === e.key) && possibleDecisionConflict(proposal,e));
    return {id:item.id, title:d.title, proposal, details:d, matches, collisions, intent:mailAppointmentIntent(d), changed:matches.some(event => event.changed),
      source:providers[item.provider]?.title || 'E-Mail'};
  }).sort((a,b)=>(a.proposal.date + (a.proposal.time || '')).localeCompare(b.proposal.date + (b.proposal.time || '')));
  const deferred = rows.filter(row => isActive(row) && sectionOf(row) === 'Beweismittel' &&
    row.fields?.decisionState === 'Fällig').map(row => ({id:row.id,title:nameOf(row),row}));
  const collisions = [];
  for (let i=0;i<agenda.length;i++) {
    const first=agenda[i];
    if (today && (first.endDate || first.date) < today) continue;
    if (through && first.date > through) break;
    for (let j=i+1;j<agenda.length;j++) {
      const other=agenda[j];
      if (other.date > (first.endDate || first.date) || through && other.date > through) break;
      if (today && (other.endDate || other.date) < today) continue;
      if (first.date === other.date && first.time === other.time && canonical(first.title) === canonical(other.title) &&
          first.kind === other.kind && Boolean(first.external) !== Boolean(other.external)) continue;
      if (possibleDecisionConflict(first,other)) collisions.push({first,other});
      if (collisions.length >= 30) break;
    }
    if (collisions.length >= 30) break;
  }
  return {mail,deferred,collisions};
}

import { displayedAgenda, providers } from './connected-model.js';
import { calendarRecordTitle } from './calendar-assistant.js';
import { isActive, nameOf, sectionOf } from './model.js';

const isClock = x => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(x ?? '');
const isDate = x => /^\d{4}-\d{2}-\d{2}$/.test(x ?? '') && Number.isFinite(Date.parse(x)) && new Date(x).toISOString().slice(0,10) === x;
const eventKinds = new Set(['Termin', 'Gespräch', 'Arztbesuch']);
const blockingKinds = new Set([...eventKinds, 'Schicht', 'Pause']);
const generic = new Set(['termin', 'gesprach', 'besprechung', 'meeting', 'einladung', 'erinnerung']);
const eventName = e => e.external ? e.external.title : calendarRecordTitle(e.row);
const eventId = e => e.external ? 'external:' + e.external.provider + ':' + e.external.id + ':' + e.date : 'record:' + e.row.id;
const sourceFor = e => e.external ? providers[e.external.provider]?.calendar || 'Verbundener Kalender' :
  e.kind === 'Schicht' ? 'Arbeitsplan / LifeCase' : 'LifeCase-Kalender';
const canonical = s => String(s ?? '').normalize('NFKD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('de-CH')
  .replace(/^(?:(?:re|aw|wg|fw|fwd|terminvorschlag|terminbestaetigung|terminbestatigung|einladung|verschiebung|absage|erinnerung)\s*:\s*)+/u,'')
  .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const eventData = e => ({...e, key:eventId(e), title:eventName(e), source:sourceFor(e)});

function interval(e) {
  if (!isDate(e.date) || !isClock(e.time)) return null;
  const start = e.date + 'T' + e.time;
  const end = isClock(e.endTime) ? (isDate(e.endDate) ? e.endDate : e.date) + 'T' + e.endTime : '';
  return {start, end:end > start ? end : ''};
}
export function possibleDecisionConflict(a,b) {
  if (a.external?.busy === false || b.external?.busy === false) return false;
  const x=interval(a), y=interval(b);
  if (!x || !y) return false;
  if (x.start === y.start) return true;
  return x.start < y.start ? Boolean(x.end && x.end > y.start) : Boolean(y.end && y.end > x.start);
}
export function exactMailEvent(a,b) {
  return a.date === b.date && isClock(a.time) && a.time === b.time;
}

export function buildDecisionInbox({ rows = [], external = [], suggestions = [], today } = {}) {
  const agenda = [...new Map(displayedAgenda(rows, external).filter(e => e.state === 'Offen' &&
    blockingKinds.has(e.kind) && isDate(e.date)).map(e => [eventId(e),eventData(e)])).values()];
  const mail = suggestions.filter(item => item?.id && item.details?.title && isDate(item.details.date)).map(item => {
    const d = item.details;
    const proposal = {date:d.date,time:d.time,endTime:d.endTime,endDate:d.endDate};
    const title = canonical(d.title);
    const rescheduled = /verschieb|verschob|statt am/i.test([d.reason,d.evidence,d.title].filter(Boolean).join(' '));
    const matches = title && !generic.has(title) ? agenda.filter(e => eventKinds.has(e.kind) &&
      canonical(e.title) === title && (e.date === d.date || (rescheduled &&
        Math.abs(Date.parse(e.date)-Date.parse(d.date)) <= 7 * 86400000))) : [];
    const collisions = agenda.filter(e => !matches.some(m => m.key === e.key) && possibleDecisionConflict(proposal,e));
    return {id:item.id, title:d.title, proposal, details:d, matches, collisions,
      source:providers[item.provider]?.title || 'E-Mail'};
  }).sort((a,b)=>(a.proposal.date + (a.proposal.time || '')).localeCompare(b.proposal.date + (b.proposal.time || '')));
  const deferred = rows.filter(row => isActive(row) && sectionOf(row) === 'Beweismittel' &&
    row.fields?.decisionState === 'Fällig').map(row => ({id:row.id,title:nameOf(row),row}));
  const collisions = [];
  for (let i=0;i<agenda.length;i++) {
    const first=agenda[i];
    if (today && (first.endDate || first.date) < today) continue;
    for (let j=i+1;j<agenda.length;j++) {
      const other=agenda[j];
      if (other.date > (first.endDate || first.date)) break;
      if (first.date === other.date && first.time === other.time && canonical(first.title) === canonical(other.title) &&
          first.kind === other.kind && Boolean(first.external) !== Boolean(other.external)) continue;
      if (possibleDecisionConflict(first,other)) collisions.push({first,other});
      if (collisions.length >= 30) break;
    }
    if (collisions.length >= 30) break;
  }
  return {mail,deferred,collisions};
}

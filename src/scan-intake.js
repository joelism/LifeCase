import { readDates, readTimeRanges } from '../supabase/functions/lifecase-connect/appointment-intake.js';
import { contextSuggestions } from './context-suggestions.js';
import { planCandidates } from './scan-layout.js';
import { documentDeadlineDrafts } from './deadline-drafts.js';
import { isActive, sectionOf, shiftDate } from './model.js';
import { calendarDate, uniqueSwissInstant } from './calendar-conflicts.js';

const fold = text => String(text ?? '').normalize('NFKD').replace(/\p{Diacritic}/gu,'').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const explicitPlan = /^(?:mein(?:e|er)?\s+(?:persönlicher\s+)?)?(?:arbeits|schicht|dienst|einsatz|team)[ -]?plan\b/imu;
const personalPlan = /^mein(?:e|er)?\s+(?:persönlicher\s+)?(?:arbeits|schicht|dienst|einsatz)[ -]?plan\b/imu;

export function scanPlanMode(result, filename = '') {
  return explicitPlan.test(result.text?.slice(0,500) ?? '') ||
    /^(?:\d{8}[_ -]+)?(?:arbeits|schicht|dienst|einsatz|team)[-_ ]?plan(?:[_. -]|$)/iu.test(filename);
}

const planUnavailable = /\b(?:frei|ferien|urlaub|krank|ruhetag|feiertag|abgesagt|absage|storniert|entfällt|entfaellt|off|nicht\s+arbeiten|keine?\s+schicht)\b/iu;
const planUncertain = /\b(?:oder|alternativ|vielleicht|eventuell|provisorisch|unbestätigt|ungefähr|circa|ca)\b|\?/iu;
const planPause = /\b(?:mittagspause|pause|unterbruch)\b/iu;
const planMeeting = /\b(?:gespräch\w*|termin\w*|meeting|sitzung|besprechung|arzttermin|arztbesuch|sprechstunde|berufsschule|unterricht|schulung|weiterbildung|ü[kK]|uek)\b/iu;
const validClock = value => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value || '');
const titleForPlan = kind => kind === 'Pause' ? 'Pause' : kind === 'Termin' ? 'Termin aus Arbeitsplan' : 'Schicht';
const classifyPlan = text => planPause.test(text) && planMeeting.test(text) ? '' :
  planPause.test(text) ? 'Pause' : planMeeting.test(text) ? 'Termin' : 'Schicht';

function readPersonalPlan(text, reference) {
  const candidates = [], issues = [];
  const dateRow = /\d{1,2}(?:[:.h]\d{0,2})?\s*(?:[-–—]|bis)\s*(?:\d|\?)/iu;
  let activeDate = '', pendingDateLine='';
  function issue(line, reason) {
    if (issues.length < 20) issues.push({ line:line.slice(0,400), reason });
  }
  for (const raw of String(text || '').replace(/\r/g,'').split('\n').slice(0,200)) {
    const line=raw.trim();
    if (!line) continue;
    const rawRanges=readTimeRanges(line);
    const dates=readDates(line,reference).filter(date=>!rawRanges.some(range=>range.index===date.index &&
      (activeDate || readDates(line.slice(0,range.index),reference).length)));
    let base=line;
    for(const date of [...dates].reverse()) base=base.slice(0,date.index)+' '.repeat(date.length)+base.slice(date.index+date.length);
    const ranges=readTimeRanges(base);
    // OCR may flatten a multi-column roster. Never associate multiple dates and ranges by guessed order.
    if(dates.length>1) {
      if(pendingDateLine) issue(pendingDateLine,'Datum ohne lesbare Schichtzeit – bitte ergänzen oder als frei prüfen.');
      activeDate='';pendingDateLine='';
      issue(line,'Mehrere Daten in einer Zeile – bitte selbst zuordnen.');
      continue;
    }
    if(dates.length===1){
      if(pendingDateLine) issue(pendingDateLine,'Datum ohne lesbare Schichtzeit – bitte ergänzen oder als frei prüfen.');
      activeDate=dates[0].date;pendingDateLine=line;
    }
    if(planUnavailable.test(base)) {
      if (ranges.length || dateRow.test(base)) issue(line,'Freier, abgesagter oder nicht bestätigter Arbeitstag – keine Schicht übernommen.');
      activeDate='';pendingDateLine='';
      continue;
    }
    if(planUncertain.test(base)) {
      if(dates.length || ranges.length || dateRow.test(base)) issue(line,'Mehrdeutige Zeiten – bitte selbst auswählen.');
      if(dates.length) {activeDate='';pendingDateLine='';}
      continue;
    }
    if(!ranges.length) {
      if(dateRow.test(base) || /\b(?:von|bis)\s+\d|\b\d{1,2}[:.h]\d{2}\b/u.test(base)) issue(line,'Unvollständige Uhrzeit – bitte ergänzen.');
      continue;
    }
    if(!activeDate) { issue(line,'Kein eindeutig zugehöriges Datum.'); continue; }
    pendingDateLine='';
    let previousEnd=0;
    const lineKinds=[];
    for(const range of ranges) {
      const near=base.slice(previousEnd,range.index);
      previousEnd=range.index+range.evidence.replace(/^\D+/,'').length;
      const kind=classifyPlan(ranges.length===1?base:near);
      if(!kind) { issue(line,'Schicht, Pause oder Termin nicht eindeutig.'); continue; }
      lineKinds.push(kind);
      candidates.push({...range,date:activeDate,kind,title:titleForPlan(kind),evidence:line.slice(0,400),
        ...(range.endTime<range.time?{endDate:shiftDate(activeDate,1)}:{})});
    }
    if(ranges.length>1 && (lineKinds.some(kind=>kind!=='Schicht') || planPause.test(base) || planMeeting.test(base))) {
      issue(line,'Schichten, Pausen und Termine separat prüfen.');
    } else if(ranges.length>1) {
      issue(line,'Mehrere Zeitabschnitte desselben Tages – bitte als geteilte Schicht prüfen.');
    }
    if(!dates.length) issue(line,'Zeitangabe aus Folgezeile – Datum bitte prüfen.');
    // A plain dated time range is safe; a new or unknown label may designate
    // non-work time. Keep it for review instead of silently classifying it.
    let labels=base;
    for(const range of [...ranges].reverse()){
      const length=range.evidence.replace(/^\D+/,'').length;
      labels=labels.slice(0,range.index)+' '.repeat(length)+labels.slice(range.index+length);
    }
    labels=labels.replace(/\b(?:mo|di|mi|do|fr|sa|so|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|uhr|schicht|arbeitsschicht|frühschicht|spätschicht|nachtschicht|arbeit|arbeitszeit|einsatz|von|bis|und|h)\b/giu,'');
    if(ranges.length===1 && lineKinds[0]==='Schicht' && /\p{L}/u.test(labels))
      issue(line,'Unbekannte Zusatzangabe – prüfe, ob dies tatsächlich eine eigene Schicht ist.');
  }
  if(pendingDateLine) issue(pendingDateLine,'Datum ohne lesbare Schichtzeit – bitte ergänzen oder als frei prüfen.');
  return {candidates,issues};
}

export function scanShifts(result, reference, { explicit = false, employee = '', team = false, today }) {
  const ownName = fold(employee).split(' ').filter(Boolean);
  const namedRows=(result.lines??[]).filter(line=>{
    const parts=fold(line.text).split(' ');
    return ownName.length&&ownName.every(part=>parts.includes(part));
  });
  const heading = result.text?.slice(0,500) ?? '';
  const teamHeader = /^\s*(?:team[ -]?plan|personalplanung|personaleinsatzplan|staff roster)\b/imu.test(heading) ||
    /(?:^|\n)\s*(?:mitarbeiter(?:name)?|name)(?:\s*[:\t]|\s+(?=\p{L}))/imu.test(heading) ||
    /(?:^|\n)\s*(?:name|mitarbeitende?|mitarbeiter(?:name)?)\s+(?=\d)/imu.test(heading);
  const personal = !team && !teamHeader && (explicit || personalPlan.test(heading));
  const byName=!personal&&ownName.length&&namedRows.length===1&&readTimeRanges(namedRows[0].text).length>0;
  const issues=[];
  const parsed=personal ? readPersonalPlan(result.text,reference) : null;
  if(parsed) issues.push(...parsed.issues);
  let unsafeTeam=false;
  const candidates = byName ? planCandidates(result,reference,{team:true,employee,issues,inspectCells:({cells,unmapped,line})=>{
    if(planUnavailable.test(unmapped)||planUncertain.test(unmapped)||planPause.test(unmapped)||planMeeting.test(unmapped)){
      unsafeTeam=true;issues.push({line:line.slice(0,400),reason:'Planangabe liegt nicht eindeutig in einer Datumsspalte – bitte selbst ergänzen.'});
    }
    for(const cell of cells){
      if(!cell||planUnavailable.test(cell))continue;
      if(planUncertain.test(cell)||(/\d{1,2}[:.h][0-5]\d/u.test(cell)&&!readTimeRanges(cell).length))
        issues.push({line:cell.slice(0,400),reason:'Zeitabschnitt in Teamspalte unvollständig oder mehrdeutig.'});
    }
  }}).flatMap(row=>{
    const text=row.cellEvidence || '';
    if(unsafeTeam||planUnavailable.test(text)||planUncertain.test(text)) {
      issues.push({line:row.evidence,reason:'Freie, abgesagte oder mehrdeutige Zeit im Teamplan nicht übernommen.'});return [];
    }
    const kind=classifyPlan(text);
    if(!kind){issues.push({line:row.evidence,reason:'Art des Zeitabschnitts nicht eindeutig.'});return [];}
    return [{...row,kind,title:titleForPlan(kind),...(row.endTime<row.time?{endDate:shiftDate(row.date,1)}:{})}];
  }) : parsed?.candidates || [];
  const seen = new Set(), exact = new Set(), distinct=[];
  let clean = candidates.length > 0 && candidates.length < 31 && !issues.length;
  for(const row of candidates) {
    const length=planDuration(row);
    if(length===null) issues.push({line:row.evidence,reason:'Uhrzeit ist wegen der Zeitumstellung nicht eindeutig. Bitte prüfen.'});
    const key=planSlotKey(row);
    if(exact.has(key)) { clean=false; continue; }
    exact.add(key);
    if(seen.has(row.date) || row.date<today || row.kind!=='Schicht' || length===null || length<60 || length>16*60 ||
      (personal && !readDates(row.evidence,reference).some(date=>date.date===row.date))) clean=false;
    seen.add(row.date);
    if(distinct.length<31) distinct.push(row);
  }
  if(candidates.length>=31) issues.push({line:'',reason:'Mehr als 30 Zeitabschnitte – bitte die erkannten Einträge und Vollständigkeit prüfen.'});
  return {candidates:distinct,automatic:Boolean(clean && (personal||byName)),needsIdentity:!personal&&!byName,issues};
}

// Save only one active calendar slot regardless of screenshot, text or original
// file fingerprint. Dates and clocks are normalized before this comparison.
export function planDuration(fields={}){
  const {date,time,endTime}=fields;
  if(!calendarDate(date)||!validClock(time)||!validClock(endTime)||time===endTime)return null;
  const endDay=fields.endDate || (endTime<time?shiftDate(date,1):date);
  const start=uniqueSwissInstant(date,time),end=uniqueSwissInstant(endDay,endTime);
  return start!==null&&end!==null&&end>start?(end-start)/60000:null;
}
export function planSlotKey(fields = {}) {
  const kind=fields.kind||'Schicht', date=String(fields.date||'').trim();
  const canonicalClock=value=>{
    const match=/^([01]?\d|2[0-3])[:.]([0-5]\d)$/.exec(String(value||'').trim());
    return match?match[1].padStart(2,'0')+':'+match[2]:String(value||'').trim();
  };
  const time=canonicalClock(fields.time),endTime=canonicalClock(fields.endTime);
  const validDate=/^\d{4}-\d{2}-\d{2}$/.test(date)&&Number.isFinite(Date.parse(date))&&new Date(date).toISOString().slice(0,10)===date;
  const endDate=fields.endDate && fields.endDate!==date ? fields.endDate :
    (validDate && validClock(time) && validClock(endTime) && endTime<time ? shiftDate(date,1) : date);
  return JSON.stringify([kind,date,time,endTime,endDate,kind==='Termin' ? fold(fields.title) : '']);
}
export function planMatches(rows,fields){
  const pool=rows.filter(row=>sectionOf(row)==='Kalender'&&row.fields?.kind===fields.kind);
  const open=row=>isActive(row)&&(row.fields?.status||'Offen')==='Offen';
  const active=pool.filter(open);
  const same=active.filter(row=>planSlotKey(row.fields)===planSlotKey(fields));
  const inactiveSame=pool.filter(row=>!open(row)&&planSlotKey(row.fields)===planSlotKey(fields));
  const alternatives=fields.kind==='Schicht'?active.filter(row=>row.fields.date===fields.date&&!same.includes(row)):[];
  return {same,alternatives,inactiveSame};
}
export function documentDeadlines(text, reference) {
  return documentDeadlineDrafts(text, reference);
}

export function scanDossiers(rows, text, filename = '') {
  return contextSuggestions(rows, {mode:'scan',text,filename});
}

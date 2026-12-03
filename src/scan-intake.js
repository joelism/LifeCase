import { detectAppointments, readDates } from '../supabase/functions/lifecase-connect/appointment-intake.js';
import { isActive, nameOf, sectionOf } from './model.js';
import { expiryClauses, hasExpiryMarker } from './document-expiry.js';
import { planCandidates } from './scan-layout.js';

const fold = text => String(text ?? '').normalize('NFKD').replace(/\p{Diacritic}/gu,'').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const explicitPlan = /^(?:mein(?:e|er)?\s+(?:persönlicher\s+)?)?(?:arbeits|schicht|dienst|einsatz|team)[ -]?plan\b/imu;
const personalPlan = /^mein(?:e|er)?\s+(?:persönlicher\s+)?(?:arbeits|schicht|dienst|einsatz)[ -]?plan\b/imu;
const deadline = /\b(?:frist\p{L}*|spätestens|innert|innerhalb|fällig|einsendeschluss|abgabeschluss|due by|deadline)\b|\bbis\s+(?:am\s+)?(?=\d).{0,45}\b(?:einreichen|einsenden|zustellen|antworten|nachreichen|einzahlen|bezahlen)\b|\b(?:einreichen|einsenden|zustellen|antworten|nachreichen|einzahlen|bezahlen)\b.{0,50}\bbis\b/iu;
const explicitDeadlineDate = /\b(?:bis(?:\s+(?:spätestens|zum|am))?|spätestens(?:\s+am)?|frist(?:ablauf)?\s*:|fällig(?:keit)?\s*:|einsende(?:schluss|frist)\s*:|abgabe(?:schluss|frist)\s*:)\s*/giu;
const relative = /\b(?:innert|innerhalb)\s+\d+\s*(?:tage\p{L}*|woche\p{L}*)\b/iu;
const toMinutes = clock => Number(clock.slice(0,2))*60 + Number(clock.slice(3,5));

export function scanPlanMode(result, filename = '') {
  return explicitPlan.test(result.text?.slice(0,500) ?? '') ||
    /^(?:\d{8}[_ -]+)?(?:arbeits|schicht|dienst|einsatz|team)[-_ ]?plan(?:[_. -]|$)/iu.test(filename);
}

export function scanShifts(result, reference, { explicit = false, employee = '', team = false, today }) {
  const ownName = fold(employee).split(' ').filter(Boolean);
  const namedRows = (result.lines ?? []).filter(line => {
    const parts = fold(line.text).split(' ');
    return /\d\s*[-–]/.test(line.text) && ownName.length && ownName.every(part => parts.includes(part));
  });
  const heading = result.text?.slice(0,500) ?? '';
  const teamHeader = /^\s*(?:team[ -]?plan|personalplanung|personaleinsatzplan|staff roster)\b/imu.test(heading);
  const personal = !team && !teamHeader && (explicit || personalPlan.test(heading));
  const byName = !personal && ownName.length && namedRows.length === 1;
  const candidates = byName ? planCandidates(result,reference,{team:true,employee}) :
    personal ? planCandidates({...result,lines:[]},reference) : [];
  const seen = new Set();
  const clean = candidates.length > 0 && candidates.length < 31 && candidates.every(row => {
    const minute = toMinutes(row.time);
    const end = toMinutes(row.endTime);
    const length = (end - minute + 1440) % 1440;
    if (seen.has(row.date) || row.date < today || length < 60 || length > 16*60) return false;
    // An evidence line with only clocks may have been paired with the wrong date OCR row.
    if (personal && !readDates(row.evidence,reference).some(date => date.date === row.date)) return false;
    seen.add(row.date);
    return true;
  });
  return { candidates, automatic: Boolean(clean && (personal || byName)),
    needsIdentity: !personal && !byName };
}

export function documentDeadlines(text, reference) {
  const lines = String(text ?? '').replace(/\r/g,'').split('\n').map(line=>line.trim()).filter(Boolean);
  const hits = [];
  for (const line of lines) {
    if (!deadline.test(line)) continue;
    // Prefer a date after a deadline marker; an issue date elsewhere on the line is not a deadline.
    const markerDates = [...line.matchAll(explicitDeadlineDate)].flatMap(match => {
      const tail = line.slice(match.index + match[0].length);
      const dates = readDates(tail,reference);
      return dates.filter(d => d.index < 20);
    });
    const mentioned = readDates(line,reference);
    const dates = [...new Set(markerDates.map(d=>d.date))];
    const date = dates.length === 1 && !relative.test(line) && !(mentioned.length > 1 && /\boder\b/iu.test(line)) ? dates[0] : '';
    hits.push({kind:'Frist',title:'Frist aus Schreiben',date,time:'',endTime:'',evidence:line.slice(0,400)});
  }
  return [...new Map(hits.map(item=>[item.evidence,item])).values()].slice(0,8);
}

const calendarCue = /(?<!\p{L})(?:[\p{L}-]*termin|sprechstunde|besprechung|gespräch)\b/iu;
const evidenceKey = line => line.trim().replace(/\s+/g,' ').slice(0,400);

export function scanDocumentDates(pages, reference) {
  const certain = [], separated = [], unresolved = [];
  const cite = (line,page) => (page ? 'Seite ' + page + ': ' : '') + line.slice(0,460);
  const parse = body => {
    const deadlines = documentDeadlines(body,reference);
    const keys = new Set(deadlines.map(item=>evidenceKey(item.evidence)));
    const meetings = detectAppointments({body,reference,mode:'scan'})
      .filter(item=>!item.evidence.split(' · ').some(line=>keys.has(evidenceKey(line))));
    return [...deadlines,...meetings];
  };
  for (const {page,text} of pages) {
    const lines = String(text ?? '').split('\n');
    const regular = [];
    for (const raw of lines) {
      const line=raw.trim();
      if (!hasExpiryMarker(line)) { regular.push(line); continue; }
      for (const clause of expiryClauses(line)) {
        if (hasExpiryMarker(clause)) {
          if (readDates(clause,reference).length > 1 && (calendarCue.test(clause) || deadline.test(clause))) {
            // Two dates without a clear boundary must not silently turn into a calendar entry.
            unresolved.push(cite(line,page));
          }
          continue;
        }
        if (!calendarCue.test(clause) && !deadline.test(clause)) continue;
        if (!deadline.test(clause) && readDates(clause,reference).length > 1) {
          unresolved.push(cite(line,page));
          continue;
        }
        for (const item of parse(clause)) separated.push({...item,evidence:cite(line,page)});
      }
    }
    for (const item of parse(regular.join('\n'))) certain.push({...item,evidence:cite(item.evidence,page)});
  }
  const items = [...separated, ...certain];
  const deadlines = items.filter(item=>item.kind === 'Frist');
  const meetings = items.filter(item=>item.kind !== 'Frist');
  return { candidates:[...deadlines,...meetings].slice(0,16), unresolved:[...new Set(unresolved)].slice(0,4) };
}

export function scanDossiers(rows, text, filename = '') {
  const pool = rows.filter(row => isActive(row) && sectionOf(row) === 'Fälle');
  const sample = ' ' + fold(String(filename) + ' ' + String(text).slice(0,5000)) + ' ';
  const matches = pool.filter(row => {
    const name = fold(nameOf(row));
    return name.length >= 2 && sample.includes(' ' + name + ' ');
  });
  return { pool, matches, suggested: matches.length === 1 ? matches[0].id : '' };
}

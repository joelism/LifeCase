import { readDates } from '../supabase/functions/lifecase-connect/appointment-intake.js';
import { contextSuggestions } from './context-suggestions.js';
import { planCandidates } from './scan-layout.js';
import { documentDeadlineDrafts } from './deadline-drafts.js';

const fold = text => String(text ?? '').normalize('NFKD').replace(/\p{Diacritic}/gu,'').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const explicitPlan = /^(?:mein(?:e|er)?\s+(?:persönlicher\s+)?)?(?:arbeits|schicht|dienst|einsatz|team)[ -]?plan\b/imu;
const personalPlan = /^mein(?:e|er)?\s+(?:persönlicher\s+)?(?:arbeits|schicht|dienst|einsatz)[ -]?plan\b/imu;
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
  return documentDeadlineDrafts(text, reference);
}

export function scanDossiers(rows, text, filename = '') {
  return contextSuggestions(rows, {mode:'scan',text,filename});
}

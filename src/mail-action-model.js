import { contextSuggestions } from './context-suggestions.js';
import { isActive, nameOf, sectionOf, value } from './model.js';

export function mailActionDate(date) {
  return typeof date === 'string' && /^20\d{2}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10) === date;
}
export function mailActionTiming(row, day) {
  return !mailActionDate(row.due_on) ? 'Ohne Datum' : row.due_on < day ? 'Überfällig' :
    row.due_on === day ? 'Heute fällig' : 'Offen';
}
export const eligibleActionCase = row => isActive(row) && sectionOf(row) === 'Fälle' && value(row,'status') !== 'Abgeschlossen';

export function mailActionSeed(row, rows = []) {
  const context = contextSuggestions(rows, { subject:row.subject, sender:row.sender_label });
  return {
    title:String(row.action_label ?? '').trim().slice(0,160),
    date:mailActionDate(row.due_on) ? row.due_on : '',
    kind:'Aufgabe',
    caseId:context.suggested,
    rationale:context.reason,
    cases:context.pool.filter(eligibleActionCase),
  };
}

export function mailActionFields(values, rows) {
  const title=String(values.title ?? '').trim();
  const date=String(values.date ?? '');
  const kind=String(values.kind ?? '');
  const caseId=String(values.caseId ?? '');
  if (!title || title.length>160) throw new Error('Bitte prüfe den Titel der Aufgabe.');
  if (!['Aufgabe','Frist'].includes(kind) || (date && !mailActionDate(date)) || (kind==='Frist' && !date)) {
    throw new Error('Wähle für eine Frist ein gültiges Datum. Eine Aufgabe kann offen ohne Datum bleiben.');
  }
  if (caseId && !rows.some(row=>row.id===caseId && eligibleActionCase(row))) throw new Error('Dieses Dossier ist nicht mehr aktiv.');
  return {title,date,kind,caseIds:caseId ? [caseId] : []};
}

// Narrow title equivalence only: the manual import may preserve a leading article.
export const canonicalActionTitle = title => String(title ?? '').trim().toLocaleLowerCase('de-CH')
  .replace(/^(?:der|die|das|den|dem|des|ein|eine|einen|einem|eines|einer)\s+/u,'').replace(/\s+/gu,' ');

// Only safe visual duplicate hints; task creation and stale decisions are still checked server-side.
export function matchingOpenTasks(row, rows) {
  const seed=mailActionSeed(row,rows);
  return rows.filter(item => isActive(item) && sectionOf(item)==='Kalender' &&
    ['Aufgabe','Frist'].includes(value(item,'kind')) && !['Erledigt','Abgesagt'].includes(value(item,'status')) &&
    canonicalActionTitle(nameOf(item))===canonicalActionTitle(seed.title) &&
    String(value(item,'date') || '')===seed.date);
}

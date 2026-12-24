import { isActive, linksOf, sectionOf, value } from './model.js';
const array = value => Array.isArray(value) ? value : [];

/** A stored or explicitly selected preparation can override the appointment's links.
 * Otherwise only stable IDs explicitly linked in either direction are allowed. */
export function preparationCases(rows, source, preparation) {
  const active = rows.filter(row => isActive(row) && sectionOf(row) === 'Fälle');
  const selected = preparation?.fields?.caseIds;
  if (Array.isArray(selected)) return [...new Set(selected)].map(id => active.find(row => row.id === id)).filter(Boolean);
  const forward = new Set(source?.row ? linksOf(source.row) : []);
  const sourceId = source?.row?.id;
  return active.filter(row => forward.has(row.id) || (sourceId && linksOf(row).includes(sourceId)));
}

export function preparationRecords(rows, source, preparation) {
  const cases = preparationCases(rows, source, preparation);
  const ids = new Set(cases.map(row=>row.id));
  const reverse = new Set(cases.flatMap(linksOf));
  const scoped = rows.filter(row => isActive(row) && row.id !== source?.row?.id &&
    !ids.has(row.id) && (reverse.has(row.id) || array(value(row,'caseIds')).some(id => ids.has(id))));
  return {cases, scoped};
}

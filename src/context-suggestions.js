import { isActive, nameOf, sectionOf, value } from './model.js';

const fold = text => String(text ?? '').normalize('NFKD').replace(/\p{Diacritic}/gu,'').toLocaleLowerCase('de-CH')
  .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const phrase = text => ' ' + fold(String(text).slice(0,5000)) + ' ';
const generic = new Set(['arbeit','gesundheit','ausbildung','wohnen','behorden','weitere','dossier','fall','termin','gesprach','unterlagen','dokument','auftrag']);
const senderAddresses = sender => [...new Set((String(sender ?? '').match(/[-\w.!#$%&'*+/=?^`{|}~]+@[\w.-]+\.[\p{L}\p{N}-]+/gu) ?? [])
  .map(email => email.toLowerCase()))];
const exactEmail = email => {
  const cleaned = String(email ?? '').trim().toLowerCase();
  const addresses = senderAddresses(cleaned);
  return addresses.length === 1 && addresses[0] === cleaned ? cleaned : '';
};
const linkedCases = row => Array.isArray(value(row, 'caseIds')) ? value(row, 'caseIds') : [];
const closedCase = row => value(row, 'status') === 'Abgeschlossen';

// Pure review suggestions; this function never writes any record or follows the contents of a message as instructions.
export function contextSuggestions(rows, { subject = '', sender = '', filename = '', text = '', mode = 'mail' } = {}) {
  const pool = rows.filter(row => isActive(row) && sectionOf(row) === 'Fälle');
  const eligible = row => !closedCase(row);
  const isScan = mode === 'scan';
  // Forwarded mail subjects may refer to an old thread; never use mail-body quotes as evidence.
  const forwarded = /^\s*(?:(?:re|aw|sv)\s*:\s*)*(?:fw|fwd|wg|weitergeleitet)\s*:/iu.test(subject);
  const samples = isScan ? [phrase(filename), phrase(text)] : [forwarded ? '' : phrase(subject)];
  const titleRows = pool.filter(row => {
    const title = fold(nameOf(row));
    if (title.length < 2 || title === 'ohne titel') return false;
    if (!isScan && (generic.has(title) || title.length < 3)) return false;
    return samples.some(sample => sample.includes(' ' + title + ' '));
  });
  let senderRows = [];
  if (!isScan) {
    const addresses = senderAddresses(sender);
    if (addresses.length === 1) {
      const personRows = rows.filter(row => isActive(row) && sectionOf(row) === 'Personen' && exactEmail(value(row,'email')) === addresses[0]);
      const caseIds = new Set([
        ...personRows.flatMap(linkedCases),
        ...pool.filter(row => Array.isArray(value(row,'personIds')) &&
          personRows.some(person => value(row,'personIds').includes(person.id))).map(row => row.id)
      ]);
      senderRows = pool.filter(row => caseIds.has(row.id));
    }
  }
  const found = new Set([...titleRows,...senderRows].map(row => row.id));
  const matches = pool.filter(row => found.has(row.id));
  const choice = matches.length === 1 && eligible(matches[0]) ? matches[0] : null;
  const byTitle = Boolean(choice && titleRows.some(row => row.id === choice.id));
  const bySender = Boolean(choice && senderRows.some(row => row.id === choice.id));
  const reason = choice ? (isScan ? 'Der Dossiername wurde im Dokument oder Dateinamen gefunden.' :
    byTitle && bySender ? 'Betreff und verknüpfter Absender weisen auf dieses Dossier.' :
      byTitle ? 'Der Dossiername wurde im Betreff gefunden.' : 'Der Absender ist mit diesem Dossier verknüpft.') : '';
  return {pool,matches,suggested:choice?.id || '',reason,
    ambiguous:matches.length > 1, closedOnly:matches.length === 1 && closedCase(matches[0])};
}

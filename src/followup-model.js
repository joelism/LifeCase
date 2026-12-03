export function followupTiming(row, today) {
  if (row.revision_id) return 'Neue Frist prüfen';
  return row.due_on < today ? 'Überfällig' : row.due_on === today ? 'Heute fällig' : 'Offen';
}

export function followupDraft(row, labelDate = row.due_on) {
  const originalSubject = String(row.subject ?? '').replace(/^\s*(?:(?:re|aw|antwort)\s*:\s*)+/iu,'').trim();
  const doc = String(row.document_label ?? 'Dokument');
  const subject = originalSubject ? 'AW: ' + originalSubject : 'Nachfrage zur offenen Zusage';
  return { subject, body: 'Guten Tag\n\nIch möchte kurz nachfragen: Sie hatten zugesagt, mir «' + doc +
    '» bis zum ' + labelDate + ' zu senden. Können Sie mir sagen, wann ich damit rechnen kann?\n\nVielen Dank und freundliche Grüsse' };
}

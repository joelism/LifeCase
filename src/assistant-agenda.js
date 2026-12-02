const labels = { microsoft: 'Outlook', google: 'Gmail' };
const validDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const validTime = value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);

export function pendingAgenda(suggestions, from, through = from) {
  return (suggestions ?? []).flatMap(row => {
    const d = row?.details;
    if (!row?.id || !d?.title || !validDate(d.date) || d.date < from || d.date > through) return [];
    return [{ id: row.id, date: d.date, title: d.title, time: validTime(d.time) ? d.time : '',
      endTime: validTime(d.endTime) && d.endTime > d.time ? d.endTime : '',
      source: labels[row.provider] ?? 'E-Mail', reason: d.reason ?? '' }];
  }).sort((a,b) => (a.date + a.time).localeCompare(b.date + b.time));
}

export function proposalQuestion(item) {
  if (/absage|verschiebung/i.test(item.reason)) return 'Hat sich dieser Termin geändert?';
  return item.time ? 'Stimmt die vorgeschlagene Startzeit von ' + item.time + ' Uhr?' :
    'Um welche Uhrzeit beginnt dieser Termin?';
}

export function agendaOverlap(proposal, entries) {
  if (!proposal.time) return false;
  return entries.some(e => {
    if (e.date !== proposal.date || e.state !== 'Offen' ||
        !['Termin','Gespräch','Arztbesuch','Schicht','Pause'].includes(e.kind) || !validTime(e.time)) return false;
    if (e.time === proposal.time) return true;
    return e.time < proposal.time ? Boolean(e.endTime && (e.endDate > e.date || e.endTime > proposal.time)) :
      Boolean(proposal.endTime && e.time < proposal.endTime);
  });
}

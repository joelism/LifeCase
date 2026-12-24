// Compare user-visible intentions, rather than treating a unique-key conflict as
// proof that the requested facts still exist. These helpers are side-effect free.
const text = value => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g,' ').toLocaleLowerCase('de-CH');
const same = (a,b) => {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v,i)=>same(v,b[i]));
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keys = Object.keys(a);
  return keys.length===Object.keys(b).length && keys.every(key=>Object.hasOwn(b,key) && same(a[key],b[key]));
};
export const exactRecordCreation = (record, section, fields) => !!record && !record.archived_at &&
  record.section === section && same(record.fields,JSON.parse(JSON.stringify(fields)));

// Manual mail re-import may locate an edited or archived dossier record by
// its original immutable externalKey. A duplicate key is not proof of a fresh save.
export function importedSourceReplay(record, fields) {
  if (record?.archived_at) return 'archived';
  if (record?.section !== 'Beweismittel' || !record.fields) return 'changed';
  return Object.keys(fields).every(key=>Object.hasOwn(record.fields,key) && same(record.fields[key],fields[key])) ?
    'existing' : 'changed';
}

const clock = value => String(value ?? '').trim();
export const appointmentReplayMatches = (existing, requested) =>
  text(existing.title)===text(requested.title) && clock(existing.date)===clock(requested.date) &&
  clock(existing.time)===clock(requested.time) &&
  (!requested.endTime || clock(existing.endTime)===clock(requested.endTime)) &&
  (!requested.endDate || clock(existing.endDate)===clock(requested.endDate)) &&
  (!requested.location || text(existing.location)===text(requested.location));

// Never mistake an edited intake for the original request. Unspecified optional
// detail does not erase an existing value; explicitly different detail requires review.
export function intakeReplayMatches(record, fields, section='Kalender') {
  if (!record || record.section !== section) return false;
  const saved = record.fields ?? {};
  if (section === 'Kalender') {
    if (text(saved.kind)!==text(fields.kind) || !appointmentReplayMatches(saved,fields)) return false;
    for (const key of ['caseIds','personIds','documentIds','relatedIds']) {
      if (Array.isArray(fields[key]) && fields[key].length &&
          !fields[key].every(id=>Array.isArray(saved[key]) && saved[key].includes(id))) return false;
    }
    return true;
  }
  // Chronicles can be edited after capture; replay only the same source facts.
  return ['title','date','time','location','source','chatOriginal'].every(key=>!Object.hasOwn(fields,key) || text(saved[key])===text(fields[key])) &&
    (!fields.caseIds?.length || fields.caseIds.every(id=>saved.caseIds?.includes(id)));
}
export const intakeReplayMessage = record => {
  const f=record?.fields ?? {};
  const day=typeof f.date==='string' && /^\d{4}-\d{2}-\d{2}$/.test(f.date)?f.date.split('-').reverse().join('.'):'';
  const when=[day,f.time].filter(Boolean).join(' ');
  return 'Der ursprüngliche Vorschlag wurde bereits gespeichert. Der vorhandene Eintrag'+
    (f.title?' «'+String(f.title).slice(0,160)+'»':'')+(when?' steht unter '+when:'')+
    (record?.archived_at?' im Archiv':'')+'. Bitte öffne den bestehenden Eintrag und prüfe ihn; nichts wurde überschrieben.';
};

// Pure boundary for a retryable create operation. A failed HTTP response can
// lose its acknowledgement; the stable client id makes the lookup unambiguous.
export async function recoverableCreation({section,fields,proposedId,insert,lookup}) {
  let failure;
  try {
    const attempt=await insert({...(proposedId?{id:proposedId}:{}),section,fields});
    if (!attempt.error) return attempt.data;
    failure=attempt.error;
  } catch(error) { failure=error; }
  if (!proposedId) throw failure;
  let existing;
  try { existing=await lookup(proposedId); } catch { throw failure; }
  if (!existing) throw failure;
  if (exactRecordCreation(existing,section,fields)) return existing;
  throw Object.assign(new Error('saved record differs'),{userMessage:intakeReplayMessage(existing),record:existing});
}

// Old scan keys collapsed all non-deadline items with identical clock fields.
// Use source identity, kind and title/evidence without exposing them in a key.
export function scanIdentity(fields, fileFingerprint, plan=false) {
  return JSON.stringify([fileFingerprint,plan?'plan':'document',text(fields.kind),text(fields.title),
    clock(fields.date),clock(fields.time),clock(fields.endTime),clock(fields.endDate),text(fields.notes)]);
}
export function resolveLegacyScanReplay(existing, fields, sameLegacyCandidates) {
  if (!existing) return 'new';
  if (!existing.archived_at && intakeReplayMatches(existing,fields)) return 'replay';
  if (!existing.archived_at && sameLegacyCandidates.some(candidate=>intakeReplayMatches(existing,candidate))) return 'new';
  return 'conflict';
}

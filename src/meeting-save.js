import { db, get, saveIntakeRecord, saveRecord, userError } from './backend.js';
import { meetingTaskFingerprint } from './meeting-review.js';
import { sectionOf, sha256, value } from './model.js';

const digest = value => sha256(new Blob([value]));
const asUuid = s => [s.slice(0,8),s.slice(8,12),'4'+s.slice(13,16),'a'+s.slice(17,20),s.slice(20,32)].join('-');
export const meetingProtocolId = async (owner, source) => sectionOf(source.row ?? {}) === 'Gespräche' ? source.row.id :
  asUuid(await digest(JSON.stringify(['lifecase-meeting', owner, source.key])));
const lookup = async id => get(await db.from('lifecase_records').select('*').eq('id',id).maybeSingle());

const sameFields = (row, fields) => Object.keys(fields).every(key => JSON.stringify(row.fields[key]) === JSON.stringify(fields[key]));

export async function persistMeetingReview(ctx, epoch, source, protocolId, revision, fields, tasks) {
  if (epoch !== ctx.epoch()) return null;
  const current = await lookup(protocolId);
  if (epoch !== ctx.epoch()) return null;
  if (current && (current.archived_at || current.section !== 'Gespräche')) throw userError('Dieses Gespräch ist nicht mehr aktiv.');
  if (current && value(current,'status') === 'Abgesagt') throw userError('Dieses Gespräch ist inzwischen abgesagt.');
  let record;
  if (!current) {
    if (revision != null || sectionOf(source.row ?? {}) === 'Gespräche') throw userError('Dieses Gespräch ist nicht mehr verfügbar.');
    const attempt = await db.from('lifecase_records').insert({ id:protocolId, section:'Gespräche', fields }).select().single();
    if (attempt.error?.code === '23505') {
      const concurrent = await lookup(protocolId);
      if (!concurrent || concurrent.archived_at || !sameFields(concurrent,fields))
        throw userError('Das Protokoll wurde auf einem anderen Gerät erstellt. Öffne es erneut.');
      record = concurrent;
    } else record = get(attempt);
  } else if (sameFields(current,fields)) record = current;
  else if (current.revision !== revision) throw userError('Das Protokoll wurde auf einem anderen Gerät geändert. Öffne es erneut.');
  else record = await saveRecord('Gespräche',{...current.fields,...fields},current);
  if (epoch !== ctx.epoch()) return null;
  ctx.addRecord(record);
  let saved = 0;
  for (const task of tasks) {
    if (epoch !== ctx.epoch()) return null;
    const key = 'meeting-task:' + await digest(JSON.stringify([record.id,meetingTaskFingerprint(task)]));
    if (epoch !== ctx.epoch()) return null;
    try {
      const row = await saveIntakeRecord({ kind:'Aufgabe', status:'Offen', title:task.title, date:task.date,
        time:'', reminderDays:'', notes:task.evidence || '', intakeKey:key, intakeSource:'Gesprächsprotokoll',
        caseIds:fields.caseIds, relatedIds:[record.id] });
      if (epoch !== ctx.epoch()) return null;
      ctx.addRecord(row);
      saved++;
    } catch {
      // The confirmed protocol is already stored. Repeating the confirmed save resumes
      // with the same idempotency keys rather than creating duplicate tasks.
      throw userError('Protokoll gespeichert. ' + (saved ? saved + ' Aufgaben verarbeitet. ' : '') +
        'Weitere Aufgaben konnten nicht gespeichert werden. Versuche es erneut; gespeicherte Aufgaben werden nicht doppelt angelegt.');
    }
  }
  return {record,saved};
}

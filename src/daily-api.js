import { db, get, userError } from './backend.js';
import { today } from './model.js';
import { activeMailSuggestions } from './decision-inbox-model.js';

export async function dailyData() {
  const day=today();
  const [rules, runs, suggestions] = await Promise.all([
    db.from('lifecase_mail_rules').select('enabled,automatic').maybeSingle(),
    db.from('lifecase_mail_runs').select('provider,checked_at,status,checked,saved,suggested').order('provider'),
    db.from('lifecase_appointment_suggestions').select('id,provider,intake_key,details,created_at')
      .eq('status', 'pending').gte('details->>date',day).order('created_at', { ascending: false }).limit(100),
  ]);
  return { rules: get(rules) ?? { enabled: false, automatic: true }, runs: get(runs), suggestions: activeMailSuggestions(get(suggestions),today()) };
}
// Read only the exact intake keys from the current owner's recent records.
export async function reviewedMailKeys(keys) {
  const found=new Set();
  for(let i=0;i<keys.length;i+=20) {
    const rows=get(await db.from('lifecase_appointment_suggestions').select('intake_key').in('intake_key',keys.slice(i,i+20)));
    for(const row of rows) if(typeof row.intake_key==='string') found.add(row.intake_key);
  }
  return found;
}
export async function setDailyRules(rules) {
  const result = get(await db.from('lifecase_mail_rules').upsert({ enabled: rules.enabled, automatic: rules.automatic })
    .select('enabled,automatic').single());
  return result;
}
// The decision and its calendar mutation are one owner-scoped transaction. Do
// not fall back to two separate requests: another device may have declined it.
export async function decideSuggestion(id, decision, fields = {}, target = null) {
  const result = get(await db.rpc('lifecase_decide_appointment', {
    p_suggestion: id, p_decision: decision, p_target: target?.id ?? null,
    p_revision: target?.revision ?? null, p_title: decision === 'create' ? fields.title : null,
    p_date: fields.date ?? null, p_time: fields.time ?? null,
    p_end_time: fields.endTime ?? null, p_location: fields.location ?? null,
  }));
  const expected = decision === 'dismiss' ? 'dismissed' : 'accepted';
  if (result?.status !== expected || (decision !== 'dismiss' && !result.record?.id)) {
    throw userError('Die Entscheidung konnte nicht bestätigt werden. Aktualisiere die Vorschläge.');
  }
  return result;
}

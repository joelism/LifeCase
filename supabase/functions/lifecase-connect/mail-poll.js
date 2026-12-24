import { detectAppointments } from './appointment-intake.js';
import { incomingMailPage, listCalendar, messageDetail } from './providers.js';
import { recordFollowupSignals } from './followup-intake.js';
import { recordMailActions } from './mail-action-intake.js';

const hour = 3600000;
const swissDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Zurich', dateStyle: 'short' });
const swissClock=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Zurich',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const pageSize = 24;
const sha = async value => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))]
  .map(byte => byte.toString(16).padStart(2, '0')).join('');

function finish(result) {
  if (result.error) throw new Error('LifeCase mail database is not available');
  return result.data;
}

// Keep title comparison aligned with the decision inbox, without pulling browser code into Edge.
const canonicalTitle = text => String(text ?? '').normalize('NFKD').replace(/\p{Diacritic}/gu,'').toLocaleLowerCase('de-CH')
  .replace(/^(?:(?:re|aw|wg|fw|fwd|terminvorschlag|terminbestaetigung|terminbestatigung|einladung|verschiebung|absage|erinnerung)\s*:\s*)+/u,'')
  .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const knownTitle = new Set(['termin','gesprach','besprechung','meeting','einladung','erinnerung']);
const appointments = new Set(['Termin','Gespräch','Arztbesuch']);
const blocking = new Set([...appointments,'Schicht','Pause']);
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const dayShape = /^\d{4}-\d{2}-\d{2}$/;
function slot(day,start,end,endDay) {
  if (!dayShape.test(day ?? '') || !clock.test(start ?? '')) return null;
  const from=day+'T'+start;
  const through=clock.test(end ?? '') ? (dayShape.test(endDay ?? '') ? endDay : day)+'T'+end : '';
  return { from,through:through > from ? through : '' };
}
export function appointmentReviewReason(candidate, entries) {
  const key=canonicalTitle(candidate.title);
  const active=entries.filter(row=>['','Offen',null,undefined].includes(row.state));
  if (key && !knownTitle.has(key) && active.some(row=>appointments.has(row.kind ?? 'Termin') &&
    row.day===candidate.date && canonicalTitle(row.title)===key)) return 'Mögliche Änderung eines bestehenden Termins';
  const proposed=slot(candidate.date,candidate.time,candidate.endTime);
  if (proposed && active.some(row=>{
    if (!blocking.has(row.kind ?? 'Termin')) return false;
    const event=slot(row.day,row.start,row.end,row.endDay);
    return event && (event.from===proposed.from || (event.from < proposed.from ? event.through > proposed.from : proposed.through > event.from));
  })) return 'Mögliche Überschneidung mit einem vorhandenen Eintrag';
  return '';
}

// Only an otherwise automatic, definitive mail needs this read. A matching
// connected-calendar appointment or overlapping busy interval requires review.
// A provider error must never be treated as an empty calendar.
export function externalAppointmentReviewReason(candidate, events) {
  const title=canonicalTitle(candidate.title), possible=slot(candidate.date,candidate.time,candidate.endTime);
  for(const e of events){
    if(e.allDay || !clock.test(e.time || '')) continue;
    if(e.date===candidate.date && title && canonicalTitle(e.title)===title) return 'Möglicher bereits vorhandener Termin im verbundenen Kalender';
    if(e.busy===false)continue;
    const existing=slot(e.date,e.time,e.endTime,e.timeEndDate);
    if(possible && existing && (existing.from===possible.from ||
      (existing.from<possible.from?existing.through>possible.from:possible.through>existing.from)))
      return 'Mögliche Überschneidung im verbundenen Kalender';
  }
  return '';
}
export async function guardAutomaticMail(candidate, calendarForDay,now=new Date()) {
  if(!candidate.automatic)return candidate;
  const day=swissDay.format(now),time=swissClock.format(now);
  if(candidate.date<day || candidate.date===day && candidate.time<time && (!clock.test(candidate.endTime||'') || candidate.endTime<=time))
    return {...candidate,automatic:false,reviewReason:'Terminzeit bereits vergangen – bitte prüfen'};
  let reason='';
  try {
    const events=await calendarForDay(candidate.date);
    if(!Array.isArray(events))throw new Error('Kalender unvollständig');
    reason=externalAppointmentReviewReason(candidate,events);
  }catch{reason='Verbundener Kalender nicht vollständig prüfbar';}
  return reason?{...candidate,automatic:false,reviewReason:reason}:candidate;
}
function calendarChecker(service,loadLink,user) {
  const cache=new Map();
  return date=>{
    if(cache.has(date))return cache.get(date);
    if(cache.size>=12)return Promise.reject(new Error('Kalenderprüfung begrenzt'));
    const promise=Promise.all(['microsoft','google'].map(async provider=>{
      const status=finish(await service.rpc('lifecase_connection_vault',{p_action:'status',p_owner:user,p_provider:provider}));
      if(!status?.connected)return [];
      const link=await loadLink(user,provider);
      return listCalendar(provider,link.tokens.access,date,date);
    })).then(parts=>parts.flat());
    cache.set(date,promise);
    return promise;
  };
}

// Live intake RPC now checks conflicts and writes suggestions in the same transaction.
// Avoid a second calendar read here; exported pure matcher remains available to tests.

export async function pollRules(service, loadLink, owner = '') {
  const base = service.from('lifecase_mail_rules').select('user_id,enabled_at,automatic').eq('enabled', true).order('user_id');
  const rules = finish(await (owner ? base.eq('user_id', owner) : base.limit(30)));
  let checked = 0;
  let saved = 0;
  let suggested = 0;
  let failed = 0;
  for (const rule of rules) {
    const calendarForDay=calendarChecker(service,loadLink,rule.user_id);
    const results = await Promise.all(['microsoft', 'google'].map(provider => pollProvider(service, loadLink, rule, provider,calendarForDay)));
    for (const result of results) {
      if (!result) continue;
      checked += result.checked;
      saved += result.saved;
      suggested += result.suggested;
      if (result.status !== 'ok') failed++;
    }
  }
  return { checked, saved, suggested, failed, enabled: rules.length > 0 };
}

// Freeze both ends of a scan. Messages arriving while a backlog is being processed
// belong to the next window. Keep the provider cursor until its whole page is handled.
export function mailWindow(last, account, enabledAt, now) {
  const cp=last?.checkpoint;
  const same=cp?.account===account && cp.enabledAt===enabledAt;
  if (same && cp.through && cp.from && !cp.complete) return {...cp};
  const previous=same && cp.complete ? Date.parse(cp.through) : !cp && last?.status==='ok' ? Date.parse(last.checked_at) : 0;
  const lower=Math.max(Date.parse(enabledAt), previous ? previous-2*hour : now-168*hour);
  return {account,enabledAt,from:new Date(lower).toISOString(), through:new Date(Math.max(now,lower)).toISOString(),cursor:'',complete:false};
}

export async function visitMailWindow(window, list, consume, now = Date.now) {
  const started=now();
  for (let page=0; page<4 && now()-started<40000; page++) {
    let result;
    try { result=await list(window); }
    catch (e) {
      if (window.cursor && e.status===410) { window.cursor=''; return 'partial'; }
      throw e;
    }
    if (!await consume(result.rows)) return 'partial';
    if (!result.next) { window.complete=true; window.cursor=''; return 'ok'; }
    if (result.next===window.cursor) throw new Error('Repeated mailbox cursor');
    window.cursor=result.next;
  }
  return 'partial';
}

async function pollProvider(service, loadLink, rule, provider,calendarForDay) {
  const user = rule.user_id;
  const summary = { user_id:user, provider, checked_at:new Date().toISOString(), status:'ok', checked:0, saved:0, suggested:0 };
  const connected = finish(await service.rpc('lifecase_connection_vault', {p_action:'status',p_owner:user,p_provider:provider}));
  if (!connected?.connected) return null;
  const table=()=>service.from('lifecase_mail_runs');
  const last=finish(await table().select('checked_at,status,checkpoint').eq('user_id',user).eq('provider',provider).maybeSingle());
  // On a temporary refresh failure, retain the last successful scan boundary.
  try {
    const link=await loadLink(user,provider);
    const window=mailWindow(last, await sha(link.account), rule.enabled_at, Date.parse(summary.checked_at));
    summary.checkpoint=window;
    summary.status=await visitMailWindow(window,
      w=>incomingMailPage(provider,link.tokens.access,new Date(w.from),new Date(w.through),pageSize,w.cursor),
      async items=>{
        if (!items.length) return true;
        const rows=await Promise.all(items.map(async item=>({...item,fingerprint:await sha([provider,link.account,item.id].join('\u0000'))})));
        const seen=finish(await service.from('lifecase_mail_seen').select('fingerprint').eq('user_id',user)
          .eq('provider',provider).in('fingerprint',rows.map(r=>r.fingerprint)));
        const done=new Set(seen.map(r=>r.fingerprint));
        const pending=rows.filter(r=>!done.has(r.fingerprint));
        let complete=true;
        for (let offset=0;offset<pending.length;offset+=4) {
          const outcomes=await Promise.allSettled(pending.slice(offset,offset+4).map(async({id,fingerprint})=>{
            let mail;
            try { mail=await messageDetail(provider,link.tokens.access,id,false); }
            catch(error) { if (error.status===404) return; throw error; }
            const received=new Date(mail.date);
            if (received < new Date(window.from) || received >= new Date(window.through)) return;
            await recordFollowupSignals(service,{owner:user,provider,account:link.account,fingerprint,mail});
            await recordMailActions(service,{owner:user,provider,fingerprint,mail});
            const candidates=detectAppointments({subject:mail.subject,body:mail.text,reference:received});
            const future=candidates.filter(c=>c.date>=swissDay.format(new Date()));
            const relevant=rule.automatic===false ? future : await Promise.all(future.map(c=>guardAutomaticMail(c,calendarForDay)));
            const result=finish(await service.rpc('lifecase_store_mail_intake',{p_owner:user,p_provider:provider,p_fingerprint:fingerprint,p_candidates:relevant}));
            summary.checked++; summary.saved+=result.saved; summary.suggested+=result.suggested;
          }));
          if (outcomes.some(r=>r.status==='rejected')) complete=false;
        }
        return complete;
      });
  } catch { summary.status='failed'; }
  // A simultaneous manual check may have advanced this window. Never roll it back.
  if (last) finish(await table().update(summary).eq('user_id',user).eq('provider',provider).eq('checked_at',last.checked_at));
  else finish(await table().upsert(summary,{onConflict:'user_id,provider',ignoreDuplicates:true}));
  return summary;
}

import { appointmentQueryFacts } from './calendar-assistant.js';
import { isActive, nameOf, sectionOf, showDate, value } from './model.js';
import { uniqueSwissInstant } from './calendar-conflicts.js';
import { recordSeeds } from './assistant-actions.js';

const normalize = input => String(input ?? '').normalize('NFKD').replace(/\p{Diacritic}/gu,'').toLocaleLowerCase('de-CH')
  .replace(/ß/g,'ss').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const phrase = (text,part) => !!normalize(part) && (' '+normalize(text)+' ').includes(' '+normalize(part)+' ');
const safeText = text => String(text ?? '').trim().replace(/[.!?]$/u,'').trim();
const stripArticle = text => safeText(text).replace(/^(?:(?:bitte|mein(?:e[nmrs]?)?|den|der|die|das|einen|eine|ein)\s+)+/iu,'');
const intent = /\b(?:verschieb\p{L}*|verleg\p{L}*|korrigier\p{L}*|änder\p{L}*|absag\p{L}*|stornier\p{L}*|archivier\p{L}*|entfern\p{L}*|lösch\p{L}*)\b/iu;
const completion = /\b(?:habe?\s+ich|ich\s+habe?|ist|sind)\b.{0,120}\b(?:erledigt|bezahlt|eingereicht|abgeschlossen)\b|\b(?:markier\p{L}*|setz\p{L}*)\b.{0,120}\b(?:erledigt|bezahlt|abgeschlossen)\b/iu;
const appendIntent = /\b(?:dazu|ergänz\p{L}*|hinzufügen|hinzu)\b/iu;
// Explicitly capturing a future responsibility is different from performing it now.
export const explicitNewRecord = input => /^(?:bitte\s+)?(?:(?:aufgabe|frist|wiedervorlage|erinnerung|termin)\s*:|erinner\p{L}*\s+mich\b|(?:erstell\p{L}*|erfass\p{L}*|leg\p{L}*|notier\p{L}*|speicher\p{L}*|trag\p{L}*)\s+(?:mir\s+)?(?:(?:eine?[nmr]?|die|den|das|neu\p{L}*)\s+)+(?:aufgabe|frist|wiedervorlage|erinnerung|termin|fall|dossier)\b)/iu.test(String(input||'').trim());
export const existingChangeSignal = input => !explicitNewRecord(input) && (intent.test(input ?? '') || completion.test(input ?? '') ||
  (appendIntent.test(input ?? '') && /\b(?:fall|dossier|notiz\p{L}*)\b/iu.test(input ?? '')));
const unclear = /\b(?:vielleicht|eventuell|vermutlich|wahrscheinlich|möglicherweise|nicht|kein\p{L}*|oder|entweder|alternativ|zwischen)\b/iu;
const moveLead = /^(?:bitte\s+)?(?:verschiebe?|verlege?)\s+(.+)$/iu;
const politeMove = /^(?:bitte\s+)?(?:kannst|könntest|würdest)\s+du\s+(?:bitte\s+)?(.+?)\s+(?:verschieben|verlegen)\s*\??$/iu;
const oldNew = /\bvon\s+([01]?\d|2[0-3])(?:(?:[:.h])([0-5]\d))?(?:\s*(?:Uhr|h))?\s+auf\s+([01]?\d|2[0-3])(?:(?:[:.h])([0-5]\d))?(?:\s*(?:Uhr|h))?\s*$/iu;
const asClock = (h,m) => String(h).padStart(2,'0')+':'+(m||'00');
const clarify = text => ({kind:'clarify',text});
const when = /\s+(?:(?:am|den|für)\s+)?(?:heute|morgen|übermorgen|(?:(?:nächsten|kommenden|diesen)\s+)?(?:montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)|\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?\.?|20\d{2}-\d{2}-\d{2})\b/iu;

export function localExistingActionRequest(input, now = new Date()) {
  const raw=String(input ?? '').trim();
  const clean=safeText(raw);
  const moved=moveLead.exec(clean) || politeMove.exec(raw);
  if(moved) {
    const body=safeText(moved[1]);
    if(!/\b(?:termin\p{L}*|\p{L}+termin\p{L}*|gespräch|besprechung|meeting|erinnerung\p{L}*|aufgabe\p{L}*|frist\p{L}*)\b/iu.test(body)) return null;
    if(unclear.test(body)) return clarify('Welche bestehende Aufgabe oder welchen Termin möchtest du ändern? Nenne bitte den eindeutigen Zeitpunkt. Ich habe nichts geändert.');
    let oldDate='', newDate='', oldTime='', newTime='', target='';
    const explicitPair=oldNew.exec(body);
    if(explicitPair) {
      oldTime=asClock(explicitPair[1],explicitPair[2]);newTime=asClock(explicitPair[3],explicitPair[4]);
      const start=body.slice(0,explicitPair.index).trim();
      const fact=appointmentQueryFacts(start,now);
      if(fact.dates.length>1||fact.times.length)
        return clarify('Welches Datum gilt für die bisherige Uhrzeit? Ich habe nichts geändert.');
      oldDate=fact.dates[0]||'';
      const index=when.exec(start)?.index;
      target=index===undefined?start:start.slice(0,index);
    } else {
      // With one explicit destination, the old event may be chosen by an
      // explicitly named source/date. Never interpret an old time as the new one.
      const boundary=/\s+auf\s+/iu.exec(body);
      if(!boundary) return clarify('Auf welchen Tag oder welche Uhrzeit möchtest du den bestehenden Eintrag verschieben?');
      const start=body.slice(0,boundary.index).trim(), destination=body.slice(boundary.index+boundary[0].length).trim();
      const srcFacts=appointmentQueryFacts(start,now), dstFacts=appointmentQueryFacts(destination,now);
      if(srcFacts.dates.length>1||srcFacts.times.length>1||dstFacts.dates.length>1||dstFacts.times.length>1)
        return clarify('Nenne bitte den bisherigen Eintrag und einen eindeutigen neuen Zeitpunkt.');
      oldDate=srcFacts.dates[0]||'';oldTime=srcFacts.times[0]||'';
      newDate=dstFacts.dates[0]||'';newTime=dstFacts.times[0]||'';
      const bare=/^([01]?\d|2[0-3])(?:(?:[:.h])([0-5]\d))?(?:\s*(?:Uhr|h))?$/iu.exec(destination);
      if(!newTime&&bare)newTime=asClock(bare[1],bare[2]);
      if(!newDate&&!newTime) return clarify('Auf welchen Tag oder welche Uhrzeit möchtest du den bestehenden Eintrag verschieben?');
      const index=when.exec(start)?.index ?? /\s+(?:um|gegen)\s+/iu.exec(start)?.index;
      target=index===undefined?start:start.slice(0,index);
    }
    target=stripArticle(target);
    if(!target||target.length>160)return clarify('Welchen bestehenden Eintrag möchtest du verschieben?');
    const kind=/^erinnerung\b/iu.test(target)?'reminder':/^aufgabe\b|^frist\b/iu.test(target)?'task':'appointment';
    return {kind:'existing_move',target,recordKind:kind,oldDate,oldTime,newDate,newTime};
  }
  const done=/^(.+?)\s+(?:habe?\s+ich|ist)\s+(erledigt|bezahlt|eingereicht|abgeschlossen)$/iu.exec(clean);
  const done2=/^ich\s+habe?\s+(.+?)\s+(erledigt|bezahlt|eingereicht|abgeschlossen)$/iu.exec(clean);
  if(done||done2) {
    const [,rawTarget,verb]=(done||done2);
    const target=stripArticle(rawTarget).replace(/^aufgabe\s*[:–-]?\s*/iu,'').trim();
    if(unclear.test(raw)||!target||target.length>160||raw.endsWith('?'))return null;
    return {kind:'existing_complete',target,verb:verb.toLowerCase()};
  }
  const note=/^(?:bitte\s+)?(?:schreib\p{L}*|notier\p{L}*|ergänz\p{L}*)\s+(?:mir\s+)?(?:beim|im|zum|in den)\s+(?:fall|dossier)\s+(.+?)(?:\s+dazu\s*[,.:]?\s*|\s*[:：]\s*)(.+)$/iu.exec(raw);
  if(note) {
    const target=stripArticle(note[1]), content=note[2].trim();
    if(!target||target.length>160||!content||content.length>1200||raw.endsWith('?'))return null;
    return {kind:'existing_note',target,content};
  }
  return null;
}
const taskKinds=new Set(['Aufgabe','Frist','Wiedervorlage','Erinnerung']);
const completedVerb={bezahlt:/\b(?:bezahlen|zahl\p{L}*|überweis\p{L}*)\b/iu,eingereicht:/\b(?:einreich\p{L}*|abgeb\p{L}*|einsend\p{L}*)\b/iu};
function targetMatches(title,target) {
  const t=normalize(target), n=normalize(title);
  return t===n||phrase(n,t);
}
function candidateTitle(row,request) {
  const title=nameOf(row), target=request.target;
  if(request.kind==='existing_move' && request.recordKind!=='appointment') {
    const specific=target.replace(/^(?:erinnerung|aufgabe|frist)\s*[:–-]?\s*/iu,'').trim();
    return !specific||targetMatches(title,specific)||targetMatches(title,target);
  }
  if(request.kind==='existing_complete' && completedVerb[request.verb]) {
    return normalize(title)===normalize(target)||(targetMatches(title,target)&&completedVerb[request.verb].test(title));
  }
  return targetMatches(title,target);
}
export function existingActionCandidates(rows,request) {
  if(!request||request.kind==='clarify')return [];
  return rows.filter(row=>{
    if(!isActive(row))return false;
    if(request.kind==='existing_note')return sectionOf(row)==='Fälle' && normalize(nameOf(row))===normalize(request.target);
    if(sectionOf(row)!=='Kalender'||(value(row,'status')||'Offen')!=='Offen')return false;
    const kind=value(row,'kind');
    if(request.kind==='existing_complete')return taskKinds.has(kind)&&candidateTitle(row,request);
    if(request.recordKind==='appointment'&&kind!=='Termin')return false;
    if(request.recordKind==='task'&&!taskKinds.has(kind))return false;
    if(request.recordKind==='reminder'&&!(kind==='Erinnerung'||row.fields.timedReminderRequested===true))return false;
    return (!request.oldDate||value(row,'date')===request.oldDate)&&(!request.oldTime||value(row,'time')===request.oldTime)&&candidateTitle(row,request);
  });
}
export function existingActionPatch(row,request,rows,now=new Date()) {
  if(!existingActionCandidates([row],request).length)throw Error('Dieser Eintrag entspricht nicht mehr deiner ursprünglich genannten Angabe.');
  if(request.kind==='existing_complete')return {status:'Erledigt'};
  if(request.kind==='existing_note') {
    const previous=String(value(row,'notes')||'');
    if(previous.split(/\n\s*\n/u).some(paragraph=>paragraph.trim()===request.content.trim()))return {};
    if(previous.length+request.content.length+2>24000)throw Error('Die bisherigen Notizen sind zu lang. Bitte öffne das Dossier zum Bearbeiten.');
    return {notes:[previous,request.content].filter(Boolean).join('\n\n')};
  }
  const date=request.newDate||value(row,'date'),time=request.newTime||value(row,'time');
  if(!date||!time||uniqueSwissInstant(date,time)==null||uniqueSwissInstant(date,time)<=now.getTime())
    throw Error('Die neue Uhrzeit ist nicht eindeutig oder liegt in der Vergangenheit. Ich habe nichts verändert.');
  if(date===value(row,'date')&&time===value(row,'time'))return {};
  return recordSeeds('Kalender',[...(request.newDate?[{key:'date',value:request.newDate}]:[]),...(request.newTime?[{key:'time',value:request.newTime}]:[])],rows,row);
}
export function existingActionLabel(row,request,patch) {
  const current=[value(row,'date')?showDate(value(row,'date')):'',value(row,'time')||''].filter(Boolean).join(' ');
  const title=nameOf(row);
  if(request.kind==='existing_complete')return title+(current?' · '+current:'')+' · Offen → Erledigt';
  if(request.kind==='existing_note')return title+' · Notiz ergänzen: '+request.content;
  const next=[showDate(patch.date||value(row,'date')),patch.time||value(row,'time')].join(' ');
  return title+' · '+current+' → '+next;
}

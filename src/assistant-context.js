import { existingChangeSignal, explicitNewRecord } from './assistant-existing-action.js';
import { appointmentDayQuestion, appointmentQueryFacts, calendarRecordTitle, interpretAppointment, interpretTask } from './calendar-assistant.js';
import { dossierEntries } from './assistant-dossiers.js';
import { careIdentity } from './appointment-care.js';
import { calendarDayEntries, calendarOccurrenceKey } from './calendar-conflicts.js';
import { preparationContext, preparationForRow, preparationSource } from './planning.js';
import { displayedAgenda } from './connected-model.js';
import { CH_ZONE, calendarEntries, dateOf, isActive, nameOf, sectionOf, showDate, shiftDate, today, value } from './model.js';

const fold = input => String(input ?? '').normalize('NFKD').replace(/\p{Diacritic}/gu,'').toLocaleLowerCase('de-CH')
  .replace(/ß/g,'ss').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const contains = (input, phrase) => fold(phrase) && (' '+fold(input)+' ').includes(' '+fold(phrase)+' ');
const dateValid = d => /^\d{4}-\d{2}-\d{2}$/.test(d ?? '') && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0,10)===d;
const clockValid = t => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t ?? '');
const mutationVerb = /\b(?:eintragen|erfassen|speichern|notieren|festhalten|hinterlegen|anlegen|hinzufügen|planen|blockieren|verschieben|verlegen|ändern|korrigieren|archivieren|löschen|entfernen|markieren|schreiben|entwerfen|bestätigen|erinnern)\b/iu;
const imperative = /^(?:bitte\s+)?(?:trag(?:e)?\b|erfass\p{L}*\b|speicher\p{L}*\b|notier\p{L}*\b|halt\p{L}*\b|hinterleg\p{L}*\b|leg\p{L}*\b|füg\p{L}*\b|plan\p{L}*\b|blockier\p{L}*\b|verschieb\p{L}*\b|verleg\p{L}*\b|änder\p{L}*\b|korrigier\p{L}*\b|archivier\p{L}*\b|lösch\p{L}*\b|entfern\p{L}*\b|markier\p{L}*\b|schreib\p{L}*\b|erinner\p{L}*\b|setz\p{L}*\b)/iu;
const editingExisting = /\b(?:verschieb\p{L}*|verleg\p{L}*|korrigier\p{L}*|änder\p{L}*|absag\p{L}*|stornier\p{L}*|lösch\p{L}*|archivier\p{L}*|entfern\p{L}*)\b/iu;
const questionStart = /^(?:bitte\s+)?(?:was|welch\p{L}*|wann|wo|wie|wieviel|warum|weshalb|habe? ich|hab ich|muss ich|soll ich|kann ich|darf ich|bin ich|ist|sind|steht|stehen|gibt es|kannst du|könntest du|würdest du|zeige?|schau|such\p{L}*|find\p{L}*|prüf\p{L}*|lies|liste)\b/iu;
// An indirect information request is still a question, even when dictated
// without punctuation and even if it mentions the verb for a possible change.
const informationClause = /\b(?:ob|wann|wie|warum|weshalb|wieso)\s+(?:ich|wir|du|er|sie|es|man|mein(?:e[nmrs]?)?|der|die|das)\b/iu;
const informationLead = /^(?:bitte\s+)?(?:sag\p{L}*\s+mir|erklär\p{L}*\s+mir|zeig\p{L}*\s+mir|ich\s+(?:möchte|will|würde\s+gern(?:e)?)\s+(?:gern(?:e)?\s+)?(?:wissen|erfahren)|ich\s+bin\s+(?:mir\s+)?nicht\s+sicher|ich\s+frage\s+mich)\b/iu;
const informationVerb = /\b(?:sagen|erklären|erklaren|zeigen|nachsehen|nachschauen|prüfen|prufen|kontrollieren|sehen|herausfinden|rausfinden|wissen|überprüfen|checken|abklären|schauen|feststellen|auskunft)\b/iu;
export const uncertainInput = input => /\b(?:vielleicht|eventuell|möglicherweise|moeglicherweise|vermutlich|wahrscheinlich|ich\s+glaube|ich\s+denke|nicht\s+sicher|könnte\s+sein|koennte\s+sein)\b/iu.test(input ?? '');
const informationRequest = text => informationLead.test(text) || informationClause.test(text) ||
  (/^(?:bitte\s+)?(?:kannst|könntest|würdest)\s+du\b/iu.test(text) && informationVerb.test(text));
export function explicitMutationRequest(input) {
  const text=String(input ?? '').trim();
  if (informationRequest(text)) return false;
  return imperative.test(text) || (/^(?:bitte\s+)?(?:kannst|könntest|würdest)\s+du\b/iu.test(text) && mutationVerb.test(text) &&
    !informationVerb.test(text));
}
export function isReadOnlyQuestion(input) {
  const text=String(input ?? '').trim();
  return informationRequest(text) || (!explicitMutationRequest(text) && (text.includes('?') || questionStart.test(text) || uncertainInput(text)));
}
const personalDomains = /\b(?:kalender|(?:arzt|zahnarzt|therapie|kontroll)?termin\p{L}*|arztbesuch|dossier\p{L}*|fall|aufgabe\p{L}*|frist\p{L}*|mail\p{L}*|dokument\p{L}*|schicht\p{L}*|erinnerung\p{L}*|arztzeugnis\p{L}*|rezept\p{L}*)\b/iu;
// Read-only relative weeks use Monday–Sunday in Switzerland. Never route
// "nächste Woche" to today's calendar or guess a day for multiple choices.
function requestedWeek(text, now) {
  const normalized=fold(text);
  if(/\b(?:diese|nachste|kommende|letzte|vergangene) (?:oder|und) (?:diese|nachste|kommende|letzte|vergangene) woche\b/u.test(normalized))return {ambiguous:true};
  const matches=[...normalized.matchAll(/\b(diese[rn]?|nachste[rn]?|kommende[rn]?|letzte[rn]?|vergangene[nr]?) woche\b/gu)];
  if(!matches.length)return null;
  const offsets=[...new Set(matches.map(m=>m[1].startsWith('diese')?0:/^(?:letzte|vergangene)/.test(m[1])?-7:7))];
  if(offsets.length!==1)return {ambiguous:true};
  const day=today(now), weekday=(new Date(day+'T12:00:00Z').getUTCDay()+6)%7;
  const from=shiftDate(day, offsets[0]-weekday);
  return {from,through:shiftDate(from,6)};
}
function requestedCare(text) {
  const q=fold(text);
  if(/\b(?:zahnarzt\w*|zahnarztin\w*)\b/u.test(q))return 'dental';
  if(/\b(?:psychiatr\w*)\b/u.test(q))return 'psychiatry';
  if(/\b(?:psycholog\w*|psychotherap\w*|therapie\w*)\b/u.test(q))return 'psychology';
  if(/\b(?:arzt\w*|arztin\w*|augenarzt\w*|hausarzt\w*)\b/u.test(q))return 'medical';
  return '';
}
export const careScopeLabel = scope => ({
  dental:'Zahnarzttermin',psychiatry:'psychiatrischer Termin',psychology:'Psychologietermin',medical:'Arzttermin'
})[scope] || '';
// Common personal-account questions use existing local records. A query about
// instructions, external facts or an explicitly requested change stays in normal chat.
export function localContextRequest(input, now = new Date(), lastDay = '', context = {}) {
  const text=String(input ?? '').trim();
  // A numeric correction on the decision screen refers to its visible count,
  // not a clock time or a new calendar entry. Treat it as a fresh read.
  const decisionScreen = ['Entscheidungen','Terminprüfung'].includes(context.view);
  const countCorrection = /^(?:aber\s+|nein[, ]+)?(?:es\s+(?:steht|stehen|sind|hat)|da\s+(?:steht|stehen|sind)|ich\s+sehe|ich\s+habe|es\s+zeigt)\s+(\d{1,3}|eins|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn)(?:\s+(?:offene\s+)?(?:termin\p{L}*|mailvorschl\p{L}*|vorschl\p{L}*))?[.!? ]*$/iu.exec(text);
  if (countCorrection && (context.previous === 'decision_appointments' || decisionScreen)) {
    const numbers=['','eins','zwei','drei','vier','fünf','sechs','sieben','acht','neun','zehn'];
    const count=/^\d+$/.test(countCorrection[1]) ? Number(countCorrection[1]) : numbers.indexOf(countCorrection[1].toLowerCase());
    return {kind:'decision_appointments',reportedCount:count};
  }
  if (!isReadOnlyQuestion(text) || /\b(?:wie (?:kann|erstelle|erfasse|funktioniert|speichere)|was bedeutet|warum ist eine|was ist ein)\b/iu.test(text)) return null;
  const askDay=appointmentDayQuestion(text,now);
  const queryFacts=appointmentQueryFacts(text,now);
  const parsedDay=queryFacts.dates.length===1?queryFacts.dates[0]:'';
  const explicitTime=queryFacts.times.length===1?queryFacts.times[0]:'';
  const week=requestedWeek(text,now);
  // A page-local question about open appointments is about pending decisions.
  // Keep explicit calendar dates and next-appointment questions on the agenda;
  // spelling variation in "offen" must not turn it into today's calendar.
  const appointmentWord=/\b(?:termin\p{L}*|mailtermin\p{L}*)\b/iu.test(text);
  const proposalWord=/\b(?:terminvorschl\p{L}*|mailtermin\p{L}*|mailvorschl\p{L}*|(?:vorgeschlagene|unbestätigte|unbestaetigte)\s+termine)\b/iu.test(text);
  const pendingWord=/\b(?:offen\p{L}*|orfen\p{L}*|ausstehend\p{L}*|unbestätigt\p{L}*|unbestaetigt\p{L}*|zu prüfen|noch nicht übernommen)\b/iu.test(text);
  const plainPageQuestion=decisionScreen&&!week&&appointmentWord&&/^(?:bitte\s+)?(?:welche|wie viele|wieviele|zeig\p{L}*\s+mir|liste)\b/iu.test(text)&&
    !parsedDay&&!explicitTime&&!/\b(?:nächste\p{L}*|nachste\p{L}*|kommende\p{L}*|bestätigte\p{L}*|kalender|vorbereit\p{L}*)\b/iu.test(text);
  if (!/\b(?:dossier|fall|vorbereit\p{L}*|mitbring\p{L}*)\b/iu.test(text) && ((proposalWord && !/\b(?:änderung\p{L}*|widerspr\p{L}*|konflikt\p{L}*)\b/iu.test(text)) ||
      (appointmentWord&&pendingWord&&!week&&!parsedDay&&!explicitTime&&!/\b(?:kalender|bestätigt\p{L}*)\b/iu.test(text)) || plainPageQuestion))
    return {kind:'decision_appointments'};

  const date=dateValid(parsedDay)?parsedDay:today(now);
  const followup = /^(?:und\s+)?(?:danach|davor|zuerst|als nächstes|noch|was noch|wann genau|morgen|heute)(?:\s|[?!.,]|$)/iu.test(text) ||
    /\b(?:den tag|tagesplan)\b.*\b(?:nochmals|noch einmal|erneut)\b/iu.test(text);
  const prior=dateValid(lastDay)&&(followup||/^(?:und\s+am|und\s+(?:nächsten|kommenden))\b/iu.test(text))?lastDay:'';
  const day=parsedDay||prior||date;
  const caseMatch=/\b(?:dossier|fall)\s*[:«"']?\s*(.+?)(?:[»"']|\s+(?:noch offen|offen|fällig|aktuell|anstehend|ausstehend|erledigt|vorbereiten|mitbringen|erledigen|prüfen|anschauen))?[?.!]*$/iu.exec(text);
  const caseQuery=caseMatch ? caseMatch[1].replace(/[?.!]$/u,'').trim().slice(0,160) : '';
  const documentQuestion=/\b(?:unterlagen|dokument\p{L}*|beleg\p{L}*|vereinbarung\p{L}*|einreich\p{L}*|nachreich\p{L}*|besprochen|protokoll\p{L}*|arztzeugnis\p{L}*|rezept\p{L}*)\b/iu.test(text);
  const preparation=!/\b(?:musste\p{L}*|letzte\p{L}*|gestern|damals)\b/iu.test(text)&&/\b(?:vorbereit\p{L}*|mitbring\p{L}*)\b/iu.test(text)&&
    /\b(?:\p{L}*(?:gespräch|besprechung|termin)\p{L}*|dossier\p{L}*|fall|arztbesuch)\b/iu.test(text);
  if(preparation) {
    if(askDay) return {kind:'clarify',reply:askDay};
    return {kind:'prepare',text,caseQuery,day:dateValid(parsedDay)?parsedDay:'',time:explicitTime};
  }
  if(caseQuery&&documentQuestion) {
    const sourceQuery=caseQuery.replace(/\s+(?:(?:einreich\p{L}*|nachreich\p{L}*|besprochen|vorleg\p{L}*|abgeb\p{L}*)(?:\s+(?:muss|soll|werden|wurde))?|(?:in|aus|zur|über|bei)\s+(?:(?:der|die|dem|den|das)\s+)?(?:vereinbarung\p{L}*|gespräch\p{L}*|protokoll\p{L}*|unterlagen|dokument\p{L}*))$/iu,'').trim();
    return {kind:'case_document',query:sourceQuery,question:text};
  }
  if (caseQuery && (/\b(?:wie|was|welch\p{L}*|offen\p{L}*|stand|status|fehl\p{L}*|ansteh\p{L}*|fällig|aufgabe\p{L}*|frist\p{L}*)\b/iu.test(text)))
    return {kind:'case',query:caseQuery};
  if (/\b(?:mailvorschlag|mailvorschlage|terminanderung\w*|widerspr\w*|entscheidung\w*|entscheid\w*|zeitkonflikt\w*|uberschneid\w*|doppelbuch\w*|doppelt gebucht)\b/u.test(fold(text)) ||
      /\bmail\p{L}*\b/iu.test(text)&&/\b(?:offen|geändert|prüf\p{L}*|verschob\p{L}*)\b/iu.test(text)) {
      if(week?.ambiguous || (week && parsedDay) || askDay)return {kind:'clarify',reply:'Für welchen Zeitraum soll ich die Konflikte prüfen?'};
      return {kind:'decisions',...(week?{day:week.from,through:week.through}:parsedDay?{day:parsedDay,through:parsedDay}:{})};
    }
  if (/\b(?:aufgabe\p{L}*|frist\p{L}*|wiedervorlage\p{L}*|erinnerung\p{L}*|todo\p{L}*|erledigen|nachfassen)\b/iu.test(text) ||
      /\b(?:was (?:ist|steht) noch offen|was fehlt noch|was muss ich noch)\b/iu.test(text)) {
    if (askDay) return {kind:'clarify',reply:askDay};
    if(week?.ambiguous || (week && parsedDay))return {kind:'clarify',reply:'Für welche Woche oder welchen Tag meinst du die Aufgaben?'};
    return {kind:'tasks',day:week?.from||day,explicitDate:dateValid(parsedDay)||Boolean(prior)||Boolean(week),...(week?{through:week.through}:{})};
  }
  if (/\b(?:mitbringen|unterlagen|dokument\p{L}*|gesagt|besprochen|letzten|gestern|damals)\b/iu.test(text)) return null;
  const agendaQuestion=/\b(?:kalender|agenda|psycholog\p{L}*|psychotherap\p{L}*|psychiatr\p{L}*|(?:arzt|zahnarzt|therapie|kontroll)?termin\p{L}*|arztbesuch|arbeitsschicht\p{L}*|schicht\p{L}*|arbeitszeit\p{L}*|arbeit\p{L}*|besprechung\p{L}*|gespräch\p{L}*)\b/iu.test(text) ||
    /\b(?:was steht .+ an|wie sieht .+ tag\b|was habe ich .+ vor|wann bin ich frei|habe ich .+ frei|was steht an|was kommt (?:heute|morgen|übermorgen)|auf dem plan steht)\b/iu.test(text) || prior || (week && context.previous==='agenda');
  if (agendaQuestion) {
    if (askDay) return {kind:'clarify',reply:askDay};
    if(week?.ambiguous || (week && (parsedDay||explicitTime)))return {kind:'clarify',reply:'Meinst du einen bestimmten Tag oder die ganze Woche?'};
    const selectedDay=week?.from||(dateValid(day)?day:date);
    const care=requestedCare(text), scope=care?{care}:{};
    if(!week&&!parsedDay && /\b(?:nächste[nrs]?|nächs?tes)\b/iu.test(text) && (care||appointmentWord)) return {kind:'agenda',day:selectedDay,mode:'next',...scope};
    const work=/\b(?:arbeit\p{L}*|schicht\p{L}*|frei)\b/iu.test(text)&&
      !/\b(?:termin\p{L}*|gespräch\p{L}*|besprechung\p{L}*)\b/iu.test(text);
    if(work) return {kind:'agenda',day:selectedDay,mode:'work',...(week?{through:week.through}:{})};
    if(week)return {kind:'agenda',day:selectedDay,through:week.through,...scope};
    if(explicitTime&&/\b(?:(?:arzt|zahnarzt|therapie|kontroll)?termin\p{L}*|arztbesuch|gespräch\p{L}*|besprechung\p{L}*)\b/iu.test(text))
      return {kind:'agenda',day:selectedDay,mode:'at',time:explicitTime,
        medical:/\b(?:arzt|zahnarzt|therapie)(?:termin|besuch)?\b/iu.test(text),...(care&&care!=='medical'?scope:{})};
    if(selectedDay===today(now)&&/\bheute\b/iu.test(text)&&/\b(?:noch|rest|übrig)\b/iu.test(text))
      return {kind:'agenda',day:selectedDay,mode:'remaining',...scope};
    return {kind:'agenda',day:selectedDay,...scope};
  }
  return null;
}
export function needsAccountFacts(input) {
  return isReadOnlyQuestion(input) && /\b(?:ich|mein\p{L}*|mir|mich|bei mir)\b/iu.test(input) && personalDomains.test(input) &&
    !/^(?:wie (?:kann|erstelle|erfasse|funktioniert|speichere)|was bedeutet)/iu.test(input);
}
const mutatingAction = result => ['appointment','task','chronicle','sleep'].includes(result?.action) ||
  (result?.action==='workspace' && /^(?:record_(?:create|edit|archive)|shopping_(?:create|add|check|uncheck|remove)|mail_(?:draft|reply|file|plan)|drive_import)$/.test(result.operation));
const correction = /^\s*(?:nein|sorry|korrektur|stattdessen|doch|nicht|ich meinte)[,:\s]+/iu;
const shortReply = text => correction.test(text) || /^(?:am\s+)?(?:heute|morgen|übermorgen|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|\d{1,2}[./]\d{1,2}(?:[./]\d{2,4})?|(?:(?:um|gegen|bis)\s+)?\d{1,2}(?::\d{2}|\s*uhr))[.! ]*$/iu.test(text);
const spokenTime = /\b(?:halb|viertel|um (?:eins?|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|elf|zwölf))\b/iu;
const groundedTitle = (title,text) => {
  const stop=new Set(['termin','aufgabe','gesprach','besprechung','eintrag','bitte','wiedervorlage','frist','einen','einem','eine','zum','der','die','das','fur','mit','bei']);
  const words=fold(title).split(' ').filter(w=>w.length>=3&&!stop.has(w));
  return !words.length || words.some(w=>contains(text,w));
};
const clarify = reply => ({result:{action:'clarify',reply},review:false});
// Model guesses cannot pick a row, replace a note, or perform shopping work
// merely because an unrelated utterance happened to reach the assistant.
const ordinal = text => {
  const m=/\b(?:nr\.?|nummer)\s*(\d{1,2})\b/iu.exec(text);
  if(m)return Number(m[1]);
  const word=/\b(?:den|die|das|der)\s+(erste[nmrs]?|zweite[nmrs]?|dritte[nmrs]?|vierte[nmrs]?|fünfte[nmrs]?)\b/iu.exec(text)?.[1];
  return word ? ['erst','zweit','dritt','viert','fünft'].findIndex(x=>word.toLowerCase().startsWith(x))+1 : 0;
};
function guardWorkspace(result,{input,now,priorUser,priorAssistant}) {
  const cmd={...result,pairs:[...(result.pairs||[])]};
  const op=cmd.operation;
  const explicitPosition=ordinal(input);
  const chosen=explicitPosition>0 && new RegExp('(?:^|\\n)'+explicitPosition+'\\.\\s','u').test(priorAssistant||'');
  if(cmd.position && chosen && cmd.position!==explicitPosition)return clarify('Welche Nummer meinst du genau? Ich habe nichts geändert.');
  cmd.position=chosen?explicitPosition:0;
  if(op==='record_create'&&existingChangeSignal(input))return clarify('Welchen bestehenden Eintrag meinst du? Ich erstelle keinen neuen dafür.');
  const priorClarification=Boolean(priorUser&&!isReadOnlyQuestion(priorUser)&&/\?\s*$/u.test(priorAssistant||''));
  const editEvidence=shortReply(input)&&priorClarification?priorUser:input;
  if(op.startsWith('shopping_')) {
    const cue={
      shopping_add:/\b(?:setz\p{L}*|trag\p{L}*|hinzu\p{L}*|füg\p{L}*|brauch\p{L}*|schreib\p{L}*)\b/iu,
      shopping_check:/\b(?:gekauft|abgehakt|abhak\p{L}*|eingekauft)\b/iu,
      shopping_uncheck:/\b(?:wieder offen|nicht (?:gekauft|abgehakt)|offen markieren)\b/iu,
      shopping_remove:/\b(?:streich\p{L}*|entfern\p{L}*|lösch\p{L}*)\b/iu,
      shopping_create:/\b(?:erstell\p{L}*|anleg\p{L}*|leg\p{L}*|mach\p{L}*)\b/iu
    }[op];
    const clarification=priorClarification&&/\b(?:welch\p{L}*|was)\b.*\b(?:artikel|einkaufsliste|liste)\b/iu.test(priorAssistant)&&cue?.test(priorUser);
    const request=clarification?priorUser:input;
    const neg=/\b(?:nicht|kein\p{L}*)\s+(?:gekauft|abgehakt|eingekauft)\b/iu.test(input);
    const list=/\b(?:einkaufs?liste\p{L}*|liste)\b/iu.test(request);
    const buy=/\b(?:gekauft|eingekauft)\b/iu.test(input);
    if(!cue?.test(request)||(op==='shopping_check'&&(neg||(!buy&&!list)))||(['shopping_add','shopping_create'].includes(op)&&!list))
      return clarify('Meinst du eine Änderung an deiner Einkaufsliste? Ich habe nichts geändert.');
    if(op!=='shopping_create'&&!cmd.pairs.length)return clarify('Welche Artikel meinst du?');
    if(cmd.pairs.some(p=>!contains(input,p.key)))return clarify('Welche Artikel meinst du genau? Ich habe nichts geändert.');
    cmd.pairs=cmd.pairs.map(p=>({...p,value:p.value&&contains(input,p.value)?p.value:''}));
    if(cmd.query&&!contains(request,cmd.query)&&!contains(input,cmd.query))return clarify('Welche Einkaufsliste meinst du genau? Ich habe nichts geändert.');
  }
  if(['record_edit','record_archive'].includes(op)) {
    if(chosen){cmd.query='';cmd.from='';cmd.through='';}
    else if(!cmd.query||!contains(editEvidence,cmd.query))return clarify('Welchen bestehenden Eintrag meinst du genau? Ich habe nichts geändert.');
    if(op==='record_archive'&&!/\b(?:archivier\p{L}*|lösch\p{L}*|entfern\p{L}*)\b/iu.test(input))
      return clarify('Möchtest du diesen Eintrag wirklich archivieren?');
    if(op==='record_edit'){
      if(explicitNewRecord(input))return clarify('Möchtest du eine neue Aufgabe erfassen oder einen vorhandenen Eintrag ändern? Ich habe nichts geändert.');
      if(!existingChangeSignal(input)&&!chosen&&!explicitMutationRequest(input)&&!(shortReply(input)&&priorClarification))return clarify('Was möchtest du am bestehenden Eintrag ändern?');
      if(/\b(?:dazu|ergänz\p{L}*|hinzu\p{L}*)\b/iu.test(input)&&cmd.pairs.some(p=>p.key==='notes'))
        return clarify('Nenne das Dossier und die Notiz, die ich anfügen soll. Die vorhandenen Notizen bleiben unverändert.');
      const facts=appointmentQueryFacts(input,now);
      const target=/\bauf\s+(.+)$/iu.exec(input);
      const targetFacts=target?appointmentQueryFacts(target[1],now):facts;
      const bare=target&&/^([01]?\d|2[0-3])(?::([0-5]\d))?(?:\s*Uhr)?\s*[.!?]?$/iu.exec(target[1]);
      const times=bare?[String(bare[1]).padStart(2,'0')+':'+(bare[2]||'00')]:targetFacts.times;
      const accepted=cmd.pairs.filter(p=>{
        if(p.key==='time')return times.length===1&&p.value===times[0];
        if(['date','endDate'].includes(p.key))return targetFacts.dates.length===1&&p.value===targetFacts.dates[0];
        if(p.key==='endTime')return facts.times.length===2&&!target&&p.value===facts.times[1];
        if(p.key==='status'&&p.value==='Erledigt')return /\b(?:erledigt|bezahlt|eingereicht|abgeschlossen)\b/iu.test(input);
        if(p.key==='status'&&p.value==='Abgesagt')return /\b(?:absag\p{L}*|stornier\p{L}*|abgesagt)\b/iu.test(input);
        return Boolean(p.value&&contains(input,p.value));
      });
      if(!accepted.length||accepted.length!==cmd.pairs.length)return clarify('Die vorgeschlagene Änderung stimmt nicht eindeutig mit deiner Angabe überein. Nenne bitte den gewünschten neuen Wert.');
      cmd.pairs=accepted;
      if(!chosen){if(cmd.from&&!facts.dates.includes(cmd.from))cmd.from='';if(cmd.through&&!facts.dates.includes(cmd.through))cmd.through='';}
    }
  }
  return {result:cmd,review:false};
}
// Validate model-generated changes in the browser, even if the model or backend
// misclassified the question. Only explicit grounded commands can save directly.
export function guardAssistantResult(result, {input='', now=new Date(), lastDate='', pendingDraft=null, priorUser='', priorAssistant=''} = {}) {
  if (!result || !mutatingAction(result)) return {result,review:false};
  if (uncertainInput(input) && (!explicitMutationRequest(input)||['appointment','task','sleep'].includes(result.action))) return clarify('Diese Angaben sind noch nicht eindeutig. Bitte bestätige Tag und Uhrzeit bzw. die gewünschte Aktion; ich habe nichts geändert.');
  if (isReadOnlyQuestion(input)) return clarify('Meinst du eine Auskunft zu deinen bestehenden Einträgen? Ich habe nichts geändert.');
  if(result.action==='workspace') return guardWorkspace(result,{input,now,priorUser,priorAssistant});
  if (!['appointment','task'].includes(result.action)) return {result,review:false};
  if(existingChangeSignal(input)&&!pendingDraft)return clarify('Welchen bestehenden Eintrag meinst du? Ich erstelle keinen neuen dafür.');
  const fields={...result.fields};
  const reply=shortReply(input);
  const priorMayContinue=reply&&priorUser&&!isReadOnlyQuestion(priorUser)&&/\?\s*$/u.test(priorAssistant);
  const priorParsed=priorMayContinue ? interpretAppointment(priorUser,null,now,lastDate).draft : null;
  if (reply && !pendingDraft && !priorMayContinue && !explicitMutationRequest(input))
    return clarify('Welchen bestehenden Termin oder welche Aufgabe möchtest du korrigieren? Ich habe keinen neuen Eintrag erstellt.');
  if (editingExisting.test(input) && !pendingDraft && !explicitNewRecord(input))
    return clarify('Welchen bestehenden Eintrag möchtest du ändern? Ich erstelle keinen neuen Termin dafür.');
  if (appointmentDayQuestion(input,now)) return clarify(appointmentDayQuestion(input,now));
  const parsedTask=result.action==='task' ? interpretTask(input,now) : null;
  const parsed=interpretAppointment(input,null,now,lastDate);
  const direct=parsedTask?.status==='ready'?parsedTask.fields:parsed.draft || {};
  if (parsed.status==='ambiguous' && !parsedTask?.fields) return clarify('Ich sehe mehrere mögliche Angaben. Welchen Tag und welche Uhrzeit meinst du genau?');
  const previous=reply?(pendingDraft||priorParsed||{}):{};
  const evidence=[input,priorMayContinue?priorUser:''].filter(Boolean).join('\n');
  let review=false;
  const expectedDay=dateValid(direct.date)?direct.date:dateValid(previous.date)?previous.date:'';
  const expectedTime=clockValid(direct.time)?direct.time:clockValid(previous.time)?previous.time:'';
  if (expectedDay && fields.date!==expectedDay) {fields.date=expectedDay;review=true;}
  else if (!expectedDay && fields.date) {fields.date='';review=true;}
  if (expectedTime && fields.time!==expectedTime) {
    fields.time=expectedTime;fields.endTime=clockValid(direct.endTime)?direct.endTime:'';fields.endDate=direct.endDate||'';review=true;
  } else if (!expectedTime && fields.time) {
    if (spokenTime.test(evidence)) review=true;
    else { fields.time='';fields.endTime='';fields.endDate='';review=true; }
  }
  if (clockValid(direct.endTime) && fields.endTime!==direct.endTime) {
    fields.endTime=direct.endTime;fields.endDate=direct.endDate||'';review=true;
  } else if (fields.endTime && !clockValid(direct.endTime) && !(reply&&fields.endTime===previous.endTime&&fields.time===previous.time)) {
    fields.endTime='';fields.endDate='';review=true;
  }
  if (fields.location && !contains(evidence,fields.location) && !(reply&&fields.location===previous.location)) {
    fields.location=direct.location || (reply?previous.location:'') || '';review=true;
  } else if (!fields.location) fields.location=direct.location || (reply?previous.location:'') || '';
  if (fields.appointmentType && !/\b(?:arzt\p{L}*|ärzt\p{L}*|psych\p{L}*|psch\p{L}*|therap\p{L}*|klinik\p{L}*|praxis|medizin\p{L}*)\b/iu.test(evidence) && !(reply&&fields.appointmentType===previous.appointmentType)) {
    fields.appointmentType='';review=true;
  }
  for (const key of ['appointmentGoal','appointmentExpected','appointmentProvider']) {
    if (fields[key] && !contains(evidence,fields[key]) && !(reply&&fields[key]===previous[key])) {fields[key]='';review=true;}
    else if (!fields[key]&&reply&&previous[key]) fields[key]=previous[key];
  }
  if (reply&&previous.title&&fields.title!==previous.title) {fields.title=previous.title;review=true;}
  if (!groundedTitle(fields.title,evidence)&&!(reply&&fields.title===previous.title)) review=true;
  if (result.action==='appointment'&&!dateValid(fields.date)) return clarify('An welchem Tag soll ich den Termin eintragen?');
  if (result.action==='appointment'&&!clockValid(fields.time)&&!fields.appointmentType&&!fields.appointmentProvider)
    return clarify('Um welche Uhrzeit beginnt der Termin?');
  if (result.action==='task'&&fields.kind!=='Aufgabe'&&!dateValid(fields.date)) return clarify('Welches Datum gilt für diese Frist oder Wiedervorlage?');
  if (!explicitMutationRequest(input)&&!reply&&parsed.status!=='ready'&&parsedTask?.status!=='ready') review=true;
  const caseQuery=result.caseQuery&&contains(evidence,result.caseQuery)?result.caseQuery:'';
  if(result.caseQuery&&!caseQuery)review=true;
  return {result:{...result,caseQuery,fields},review};
}

const taskKinds=new Set(['Aufgabe','Frist','Wiedervorlage','Erinnerung']);
const taskLabel = item => (item.date?showDate(item.date)+' · ':'')+(item.time?item.time+' · ':'')+nameOf(item.row)+' ('+item.kind+')';
export function localTaskOverview(rows, date, explicitDate=false, through=date) {
  const tasks=calendarEntries(rows).filter(item=>item.state==='Offen'&&taskKinds.has(item.kind));
  const withoutDate=rows.filter(row=>isActive(row)&&sectionOf(row)==='Kalender'&&taskKinds.has(value(row,'kind'))&&
    (value(row,'status')||'Offen')==='Offen'&&!value(row,'date'));
  const overdue=tasks.filter(item=>item.date<date);
  const due=tasks.filter(item=>item.date>=date&&item.date<=through);
  const later=tasks.filter(item=>item.date>through);
  const lines=[];
  const append=(label,list,render)=>{if(list.length)lines.push(label+' ('+list.length+'):',...list.slice(0,6).map(render),...(list.length>6?['Weitere in «Meine Woche».']:[]));};
  append('Vor '+showDate(date)+' noch offen',overdue,taskLabel);
  append((through===date?'Am '+showDate(date):showDate(date)+' bis '+showDate(through))+' fällig',due,taskLabel);
  append('Aufgaben ohne Datum',withoutDate,row=>nameOf(row));
  if(!explicitDate)append('Später fällig',later,taskLabel);
  return {text:lines.join('\n')||'Keine passenden offenen Aufgaben oder Fristen in LifeCase gefunden.',overdue,due,withoutDate,later};
}
export function localCaseOverview(rows, dossier, day=today()) {
  const entries=dossierEntries(rows,dossier.id);
  const taskRows=entries.filter(row=>sectionOf(row)==='Kalender'&&taskKinds.has(value(row,'kind'))&&(value(row,'status')||'Offen')==='Offen');
  const docs=entries.filter(row=>['Beweismittel','Arztzeugnisse','Rezepte'].includes(sectionOf(row)));
  const upcoming=calendarEntries(entries).filter(item=>item.state==='Offen'&&item.date>=day&&['Termin','Gespräch','Arztbesuch'].includes(item.kind));
  const lines=['«'+nameOf(dossier)+'» · '+entries.length+' verknüpfte Einträge'];
  if(taskRows.length)lines.push('Offene Aufgaben/Fristen ('+taskRows.length+'):',...taskRows.sort((a,b)=>(value(a,'date')||'9999').localeCompare(value(b,'date')||'9999')).slice(0,5).map(row=>nameOf(row)+(value(row,'date')?' · '+showDate(value(row,'date')):' · Ohne Datum')));
  if(upcoming.length)lines.push('Nächste Termine:',...upcoming.slice(0,3).map(item=>showDate(item.date)+(item.time?' · '+item.time:'')+' · '+nameOf(item.row)));
  if(docs.length)lines.push('Verknüpfte Dokumente: '+docs.length);
  if(!taskRows.length&&!upcoming.length)lines.push('Keine verknüpften offenen Aufgaben oder kommenden Termine gefunden.');
  const recent=entries.slice(0,4).map(row=>[sectionOf(row)==='Kalender'&&!value(row,'date')?'Ohne Datum':
    dateOf(row)&&showDate(dateOf(row)),sectionOf(row),nameOf(row)].filter(Boolean).join(' · '));
  if(recent.length)lines.push('Weitere verknüpfte Einträge:',...recent);
  return lines.join('\n');
}


const localClock=new Intl.DateTimeFormat('sv-SE',{hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:CH_ZONE});
const appointmentKinds=new Set(['Termin','Gespräch','Arztbesuch']);
const actualAppointment=item=>appointmentKinds.has(item.kind)&&!item.external?.lifeCasePause&&!item.external?.allDay&&item.external?.busy!==false;
const itemTitle=item=>item.external?.title || (item.row?calendarRecordTitle(item.row):'');
function matchesCare(item,scope) {
  if(!scope)return true;
  if(!actualAppointment(item))return false;
  const title=itemTitle(item);
  const type=careIdentity({...item.row?.fields,title}).type;
  if(scope==='dental')return requestedCare(title)==='dental';
  if(scope==='psychology'||scope==='psychiatry')return type===scope || requestedCare(title)===scope;
  return item.kind==='Arztbesuch' || type==='medical' || ['medical','dental'].includes(requestedCare(title));
}
function ongoingOrFuture(item,day,clock) {
  if(item.continuation) return !item.continuation.until||item.continuation.until>clock;
  if(item.date!==day || !clockValid(item.time) || item.time>=clock) return true;
  return (dateValid(item.endDate)&&item.endDate>day)||(clockValid(item.endTime)&&item.endTime>clock);
}
export function localAgendaSelection(entries,request,now=new Date()) {
  const day=request.day, clock=localClock.format(now);
  const open=entries.filter(item=>item.state==='Offen');
  const through=dateValid(request.through)&&request.through>=day&&request.through<=shiftDate(day,30)?request.through:day;
  const items=[];
  for(let date=day;date<=through;date=shiftDate(date,1)){
    items.push(...calendarDayEntries(open,date).map(item=>through===day?item:{...item,displayDate:date}));
  }
  if(request.mode==='work') return {entries:items.filter(item=>item.kind==='Schicht')};
  if(request.mode==='remaining') return {entries:items.filter(item=>taskKinds.has(item.kind)||
    !['Termin','Gespräch','Arztbesuch','Schicht','Pause'].includes(item.kind)||ongoingOrFuture(item,day,clock)).filter(item=>matchesCare(item,request.care))};
  if(request.mode==='at') {
    const time=request.time;
    const at=items.filter(actualAppointment).filter(item=>item.continuation?
      (!item.continuation.until||item.continuation.until>time):clockValid(item.time)&&
      (item.time===time||(item.time<time&&(item.endDate>day||clockValid(item.endTime)&&item.endTime>time))));
    const scoped=request.care||(request.medical?'medical':'');
    const match=item=>matchesCare(item,scoped);
    const candidates=at.filter(match);
    return {entries:candidates,alternatives:candidates.length?[]:at,
      untimed:items.filter(actualAppointment).filter(item=>!item.continuation&&!clockValid(item.time)&&match(item)).length};
  }
  if(request.mode==='next') {
    const end=shiftDate(day,30);
    const byKey=new Map();
    for(const item of open.filter(actualAppointment).filter(item=>matchesCare(item,request.care))){
      const date=item.external?.originalDate||item.date;
      const time=item.external?.originalTime??item.time;
      if(!dateValid(date)||date<day||date>end||date===today(now)&&clockValid(time)&&time<clock)continue;
      const key=calendarOccurrenceKey(item)||(item.row?.id?'local|'+item.row.id:'');
      if(!key||byKey.has(key))continue;
      byKey.set(key,{...item,date,time});
    }
    const ordered=[...byKey.values()].sort((a,b)=>(a.date+(clockValid(a.time)?a.time:'24:00')).localeCompare(b.date+(clockValid(b.time)?b.time:'24:00')));
    const first=ordered.find(item=>clockValid(item.time));
    const undated=ordered.filter(item=>!clockValid(item.time)&&(!first||item.date<=first.date));
    return {entries:first?[first]:undated.slice(0,3),untimed:undated.length,through:end};
  }
  return {entries:items.filter(item=>matchesCare(item,request.care))};
}

export function localPreparationCandidates(rows,request,now=new Date(),dossier=null,events=[]) {
  const day=today(now), clock=localClock.format(now);
  // An external event has no dossier association by title. Only an already
  // linked preparation (stable provider/id/date) may scope it to a dossier.
  const active=displayedAgenda(rows,events).filter(item=>item.state==='Offen'&&actualAppointment(item)&&
    (!item.external||(item.external.busy!==false&&['google','microsoft'].includes(item.external.provider)&&typeof item.external.id==='string'&&item.external.id)));
  const byKey=new Map();
  for(const item of active) {
    const source=item.external?preparationSource(item):preparationForRow(item.row);
    if(!source||!dateValid(source.date))continue;
    if(item.external && item.external.date!==source.date) continue; // only the actual occurrence
    const prep=rows.find(row=>isActive(row)&&sectionOf(row)==='Vorbereitung'&&value(row,'subjectKey')===source.key);
    const context=preparationContext(rows,source,prep);
    if(dossier&&!context.caseIds.includes(dossier.id))continue;
    const date=source.date,time=source.time;
    if(!(request.day?date===request.day:date>=day&&date<=shiftDate(day,30)&&ongoingOrFuture(item,day,clock))||
      request.time&&time!==request.time)continue;
    const title=itemTitle(item);
    const exact=fold(title).length>=3&&contains(request.text,title)&&!/^(?:termin|gesprach|besprechung|arzttermin|arztbesuch)$/iu.test(fold(title));
    const medical=item.kind==='Arztbesuch'||Boolean(item.row?.fields?.appointmentType)||/\b(?:arzt|arzttermin|arztbesuch|zahnarzt|therapie)\b/iu.test(title);
    const candidate={row:item.row,external:item.external,sourceKey:source.key,date,time,title,documents:context.documents,documentCount:context.documentCount,exact,medical};
    byKey.set(source.key,candidate);
  }
  const candidates=[...byKey.values()].sort((a,b)=>(a.date+(a.time||'24:00')).localeCompare(b.date+(b.time||'24:00')));
  const exact=candidates.filter(item=>item.exact);
  if(exact.length)return exact;
  return /\b(?:arzttermin|arztbesuch|zahnarzt|therapie)\b/iu.test(request.text)?candidates.filter(item=>item.medical):candidates;
}

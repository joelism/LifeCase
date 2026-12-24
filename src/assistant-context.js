import { appointmentDayQuestion, interpretAppointment, interpretTask } from './calendar-assistant.js';
import { dossierEntries } from './assistant-dossiers.js';
import { calendarEntries, dateOf, isActive, nameOf, sectionOf, showDate, today, value } from './model.js';

const fold = input => String(input ?? '').normalize('NFKD').replace(/\p{Diacritic}/gu,'').toLocaleLowerCase('de-CH')
  .replace(/ß/g,'ss').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const contains = (input, phrase) => fold(phrase) && (' '+fold(input)+' ').includes(' '+fold(phrase)+' ');
const dateValid = d => /^\d{4}-\d{2}-\d{2}$/.test(d ?? '') && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0,10)===d;
const clockValid = t => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t ?? '');
const mutationVerb = /\b(?:eintragen|erfassen|speichern|notieren|festhalten|hinterlegen|anlegen|hinzufügen|planen|blockieren|verschieben|verlegen|ändern|korrigieren|archivieren|löschen|entfernen|markieren|schreiben|entwerfen|bestätigen|erinnern)\b/iu;
const imperative = /^(?:bitte\s+)?(?:trag(?:e)?\b|erfass\p{L}*\b|speicher\p{L}*\b|notier\p{L}*\b|halt\p{L}*\b|hinterleg\p{L}*\b|leg\p{L}*\b|füg\p{L}*\b|plan\p{L}*\b|blockier\p{L}*\b|verschieb\p{L}*\b|verleg\p{L}*\b|änder\p{L}*\b|korrigier\p{L}*\b|archivier\p{L}*\b|lösch\p{L}*\b|entfern\p{L}*\b|markier\p{L}*\b|schreib\p{L}*\b|erinner\p{L}*\b|setz\p{L}*\b)/iu;
const editingExisting = /\b(?:verschieb\p{L}*|verleg\p{L}*|korrigier\p{L}*|änder\p{L}*|absag\p{L}*|stornier\p{L}*|lösch\p{L}*|archivier\p{L}*|entfern\p{L}*)\b/iu;
const questionStart = /^(?:bitte\s+)?(?:was|welch\p{L}*|wann|wo|wie|wieviel|warum|weshalb|habe? ich|hab ich|muss ich|soll ich|kann ich|darf ich|bin ich|ist|sind|steht|stehen|gibt es|kannst du|könntest du|würdest du|zeige?|schau|such\p{L}*|find\p{L}*|prüf\p{L}*|lies|liste)\b/iu;
export function explicitMutationRequest(input) {
  const text=String(input ?? '').trim();
  return imperative.test(text) || (/^(?:bitte\s+)?(?:kannst|könntest|würdest)\s+du\b/iu.test(text) && mutationVerb.test(text) &&
    !/\b(?:sagen|erklären|erklaren|zeigen|nachsehen|nachschauen|prüfen|prufen)\b/iu.test(text));
}
export function isReadOnlyQuestion(input) {
  const text=String(input ?? '').trim();
  return !explicitMutationRequest(text) && (text.includes('?') || questionStart.test(text));
}
const personalDomains = /\b(?:kalender|(?:arzt|zahnarzt|therapie|kontroll)?termin\p{L}*|arztbesuch|dossier\p{L}*|fall|aufgabe\p{L}*|frist\p{L}*|mail\p{L}*|dokument\p{L}*|schicht\p{L}*|erinnerung\p{L}*|arztzeugnis\p{L}*|rezept\p{L}*)\b/iu;
// Common personal-account questions use existing local records. A query about
// instructions, external facts or an explicitly requested change stays in normal chat.
export function localContextRequest(input, now = new Date(), lastDay = '') {
  const text=String(input ?? '').trim();
  if (!isReadOnlyQuestion(text) || /\b(?:wie (?:kann|erstelle|erfasse|funktioniert|speichere)|was bedeutet|warum ist eine|was ist ein)\b/iu.test(text)) return null;
  const askDay=appointmentDayQuestion(text,now);
  const parsed=interpretAppointment(text,null,now,lastDay);
  const parsedDay=parsed.draft?.date;
  const date=dateValid(parsedDay)?parsedDay:today(now);
  const followup = /^(?:und\s+)?(?:danach|davor|zuerst|als nächstes|noch|was noch|wann genau|morgen|heute)(?:\s|[?!.,]|$)/iu.test(text) ||
    /\b(?:den tag|tagesplan)\b.*\b(?:nochmals|noch einmal|erneut)\b/iu.test(text);
  const prior=dateValid(lastDay)&&followup?lastDay:'';
  const day=parsedDay||prior||date;
  const caseMatch=/\b(?:dossier|fall)\s*[:«"']?\s*(.+?)(?:[»"']|\s+(?:noch offen|offen|fällig|aktuell|anstehend|ausstehend|erledigt))?[?.!]*$/iu.exec(text);
  if (caseMatch && /\b(?:wie|was|welch\p{L}*|offen|stand|status|fehl\p{L}*|ansteh\p{L}*|fällig)\b/iu.test(text))
    return {kind:'case',query:caseMatch[1].replace(/[?.!]$/u,'').trim().slice(0,160)};
  if (/\b(?:mailvorschlag|mailvorschläge|terminänderung\p{L}*|widerspr\p{L}*|entscheidung\p{L}*|zeitkonflikt\p{L}*)\b/iu.test(text) ||
      /\bmail\p{L}*\b/iu.test(text)&&/\b(?:offen|geändert|prüf\p{L}*|verschob\p{L}*)\b/iu.test(text)) return {kind:'decisions'};
  if (/\b(?:aufgabe\p{L}*|frist\p{L}*|wiedervorlage\p{L}*|erinnerung\p{L}*|todo\p{L}*|erledigen|nachfassen)\b/iu.test(text) ||
      /\b(?:was (?:ist|steht) noch offen|was fehlt noch|was muss ich noch)\b/iu.test(text)) {
    if (askDay) return {kind:'clarify',reply:askDay};
    return {kind:'tasks',day,explicitDate:dateValid(parsedDay)||Boolean(prior)};
  }
  if (/\b(?:mitbringen|unterlagen|dokument\p{L}*|gesagt|besprochen|letzten|gestern|damals)\b/iu.test(text)) return null;
  if (/\b(?:kalender|agenda|(?:arzt|zahnarzt|therapie|kontroll)?termin\p{L}*|arztbesuch|arbeitsschicht\p{L}*|schicht\p{L}*|arbeitszeit\p{L}*|arbeit\p{L}*|besprechung\p{L}*|gespräch\p{L}*)\b/iu.test(text) ||
    /\b(?:was steht .+ an|wie sieht .+ tag aus|was habe ich .+ vor|wann bin ich frei|was steht an)\b/iu.test(text) || prior) {
    if (askDay) return {kind:'clarify',reply:askDay};
    return {kind:'agenda',day:dateValid(day)?day:date};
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
// Validate model-generated changes in the browser, even if the model or backend
// misclassified the question. Only explicit grounded commands can save directly.
export function guardAssistantResult(result, {input='', now=new Date(), lastDate='', pendingDraft=null, priorUser='', priorAssistant=''} = {}) {
  if (!result || !mutatingAction(result)) return {result,review:false};
  if (isReadOnlyQuestion(input)) return clarify('Meinst du eine Auskunft zu deinen bestehenden Einträgen? Ich habe nichts geändert.');
  if (!['appointment','task'].includes(result.action)) return {result,review:false};
  const fields={...result.fields};
  const reply=shortReply(input);
  const priorMayContinue=reply&&priorUser&&!isReadOnlyQuestion(priorUser)&&/\?\s*$/u.test(priorAssistant);
  const priorParsed=priorMayContinue ? interpretAppointment(priorUser,null,now,lastDate).draft : null;
  if (reply && !pendingDraft && !priorMayContinue && !explicitMutationRequest(input))
    return clarify('Welchen bestehenden Termin oder welche Aufgabe möchtest du korrigieren? Ich habe keinen neuen Eintrag erstellt.');
  if (editingExisting.test(input) && !pendingDraft)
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
export function localTaskOverview(rows, date, explicitDate=false) {
  const tasks=calendarEntries(rows).filter(item=>item.state==='Offen'&&taskKinds.has(item.kind));
  const withoutDate=rows.filter(row=>isActive(row)&&sectionOf(row)==='Kalender'&&taskKinds.has(value(row,'kind'))&&
    (value(row,'status')||'Offen')==='Offen'&&!value(row,'date'));
  const overdue=tasks.filter(item=>item.date<date);
  const due=tasks.filter(item=>item.date===date);
  const later=tasks.filter(item=>item.date>date);
  const lines=[];
  const append=(label,list,render)=>{if(list.length)lines.push(label+' ('+list.length+'):',...list.slice(0,6).map(render),...(list.length>6?['Weitere in «Meine Woche».']:[]));};
  append('Vor '+showDate(date)+' noch offen',overdue,taskLabel);
  append('Am '+showDate(date)+' fällig',due,taskLabel);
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
  if(taskRows.length)lines.push('Offene Aufgaben/Fristen ('+taskRows.length+'):',...taskRows.sort((a,b)=>(value(a,'date')||'9999').localeCompare(value(b,'date')||'9999')).slice(0,5).map(row=>nameOf(row)+(dateOf(row)?' · '+showDate(dateOf(row)):'')));
  if(upcoming.length)lines.push('Nächste Termine:',...upcoming.slice(0,3).map(item=>showDate(item.date)+(item.time?' · '+item.time:'')+' · '+nameOf(item.row)));
  if(docs.length)lines.push('Verknüpfte Dokumente: '+docs.length);
  if(!taskRows.length&&!upcoming.length)lines.push('Keine verknüpften offenen Aufgaben oder kommenden Termine gefunden.');
  const recent=entries.slice(0,4).map(row=>[dateOf(row)&&showDate(dateOf(row)),sectionOf(row),nameOf(row)].filter(Boolean).join(' · '));
  if(recent.length)lines.push('Weitere verknüpfte Einträge:',...recent);
  return lines.join('\n');
}


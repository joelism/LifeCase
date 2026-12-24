const zone = 'Europe/Zurich';
const swissDay = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
const germanMonths = ['januar', 'februar', 'märz', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'dezember'];
const englishMonths = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const dayExpression = /\b(?:(?<isoYear>20\d{2})-(?<isoMonth>\d{1,2})-(?<isoDay>\d{1,2})|(?<day>\d{1,2})[./](?<month>\d{1,2})(?:[./](?<year>20\d{2}|\d{2})\b)?\.?|(?<nameDay>\d{1,2})\.?\s+(?<nameMonth>januar|january|jan|februar|february|feb|märz|maerz|march|mrz|mar|april|apr|mai|may|juni|june|jun|juli|july|jul|august|aug|september|sep|oktober|october|okt|oct|november|nov|dezember|december|dez|dec)\.?(?:\s+(?<nameYear>20\d{2}))?)\b/giu;
const words = line => line.toLocaleLowerCase('de-CH').match(/[\p{L}]+/gu) ?? [];
const fixedPattern = /fest(?:gelegt|e[rn]?)|bestätig|vereinbart|findet\b|erinnerung|einladung|terminbestätigung|appointment\b|confirmed|scheduled/i;
const appointmentPattern = /\b(?:termin\w*|sprechstunde|gespräch\w*|arzt\w*|quartal\w*gespräch|sitzung|besprechung|meeting|appointment|interview|consultation|einladung|reservation)\b/i;
const canceledPattern = /abgesagt|absage|annulliert|cancel(?:led|ed|lation)|storniert|nicht stattfinden|entfällt|fällt\s+aus|findet\s+(?:nicht|kein(?:e[rsn]?)?)\b[\s\S]{0,130}?\bstatt\b/i;
const movedPattern = /verschoben|verschiebung|verlegt|terminänderung|reschedul|neu vereinbaren/i;
// Times with an explicit zone are not necessarily Swiss local time. Request review rather than silently importing.
const explicitZonePattern = /\b(?:UTC|GMT|CET|CEST|MEZ|MESZ|[EP]ST|[EP]DT|BST|IST|JST|AEST|AEDT)\b|(?:UTC|GMT)\s*[+-]\d{1,2}(?::?\d{2})?|\b\d{1,2}:[0-5]\d(?:\s+Uhr)?\s*[+-]\d{2}:?\d{2}\b|(?:Europe|America|Asia|Australia|Pacific)\/[A-Za-z_]+/u;
const uncertainPattern = /\b(?:verfügbar|zeitfenster|welche uhrzeit|wann.{0,30}passen|würde.{0,20}passen|availability)\b|voraussichtlich|unverbindlich|würde.{0,40}passen|alternativ|terminvorschlag|könnten|falls.{0,40}passt|möchtest du|tentative|proposed|subject to change/i;
const proposalLanguage = /\b(?:vorschlag|vorschlagen|schlag\p{L}*\s+.{0,50}\bvor|würde\s+.{0,50}\b(?:gehen|passen|vorschlagen|anbieten)|wäre[n]?\s+(?:noch\s+)?möglich|(?:Uhr|Termin|Zeit)\s+(?:ist|sind)\s+(?:noch\s+)?möglich|hätten?\s+Sie\b.{0,100}\bZeit|hättest\s+du\b.{0,100}\bZeit|kann\s+der\s+Termin|sollen\s+wir|noch nicht bestätigt|noch offen|nicht definitiv|bitte\s+(?:um\s+)?(?:terminbestätigung|den Termin bestätigen|bestätigen Sie)|bestätigen Sie bitte|können (?:wir|Sie)\b.{0,130}\?|please confirm the appointment|would you be available|suggested time|tentative)\b/iu;
const explicitConfirmation = /\b(?:terminbestätigung|terminbestaetigung|bestätigt|bestätigen|vereinbart|festgelegt|fest vereinbart|einladung|confirmed|confirmation|scheduled|invitation)\b|\b(?:ich|wir)\s+(?:lade|laden)\b[\s\S]{0,220}?\bein\b|\bfindet\b[\s\S]{0,180}?\bstatt\b/iu;
// A subject is only a hint. Require affirmative, date-linked current-message wording
// before using the no-review path. A copied invitation or a free calendar slot
// does not establish that the recipient has a definite appointment.
const bodyConfirmation = /\b(?:ich|wir)\s+(?:lade|laden)\b[\s\S]{0,220}?\bein\b|\b(?:ich|wir|hiermit)\s+(?:bestätige[n]?|bestätigen)\b|\b(?:bestätigt|fest vereinbart|festgelegt|vereinbart)\b|\bfindet\b[\s\S]{0,180}?\bstatt\b|\b(?:ihr(?:e[rn]?)?|dein(?:e[rn]?)?|unser(?:e[rn]?)?|der|das)\s+(?:[\p{L}]+)?(?:termin|gespräch|sitzung|besprechung)\b[^!?;]{0,140}\b(?:ist|beginnt|startet)\b|\b(?:sie|du)\s+(?:sind|bist)\b[^!?;]{0,140}\beingeladen\b|\b(?:we|i)\s+(?:confirm|invite)\b|\b(?:your|our|the)\s+(?:appointment|meeting|consultation)\b[^!?;]{0,140}\b(?:is|has been|starts)\s+(?:confirmed|scheduled|booked|on|at)\b/iu;
const notDefinitive = /\b(?:provisorisch\p{L}*|vorläufig\p{L}*|reservier\p{L}*|unter\s+vorbehalt|unbestätigt|ausstehend|noch\s+zu\s+bestätigen|(?:nicht|kein(?:e[nrs]?)?)\s+(?:[\p{L}]+\s+){0,3}(?:bestätigt|vereinbart|festgelegt|gebucht)|nicht\s+(?:[\p{L}]+\s+){0,2}bestätigt|bestätig\p{L}*\s+[^.!?;]{0,35}\bnicht|nicht\s+teilnehmen|nicht\s+dabei|nicht\s+wahrnehmen|nur\s+zur\s+kenntnis|zur\s+information|for\s+your\s+information|fyi|not\s+(?:yet\s+)?confirmed|cannot\s+attend|can.t\s+attend|provisional|pencil(?:led|ed)?\s+in|on\s+hold|pending\s+confirmation)\b/iu;
const forwardedSubject = /^\s*(?:(?:re|aw)\s*:\s*)*(?:wg|fw|fwd)\s*:/i;
function definiteCurrentBody(eventLines,index,hasSubject,reference) {
  const first=hasSubject?1:0;
  if(index<first)return false;
  const line=eventLines[index];
  // Date-bearing questions and statements of uncertainty never auto-save.
  if(!line || /\?/.test(line))return false;
  // Possibility/offer words on the dated statement are not a confirmation.
  const datedClauses=line.split(/(?<!\d\.)(?<=[.!?])\s+(?=\p{Lu})|[;|]/u).filter(part=>readDates(part,reference).length);
  if(datedClauses.some(part=>/\b(?:möglich|machbar|frei|verfügbar|könnte[n]?|wäre[n]?|possible|available|could|would)\b/iu.test(part)))return false;
  // Include directly adjacent continuation lines only when they cannot refer
  // to a different dated appointment. Never include the subject itself.
  const context=[index-1,index,index+1].filter(i=>i>=first&&i<eventLines.length&&
    (i===index||(!readDates(eventLines[i],reference).length&&!/\?/.test(eventLines[i]))))
    .map(i=>eventLines[i]).join(' ');
  return bodyConfirmation.test(context);
}
const noisePattern = /\b(?:bestellung|rechnung|zahlung|lieferung|abo|newsletter|angebot|nur gültig|öffnungszeit\w*|unsubscribe|shipment|invoice|newsletter|discount|sale)\b/i;

const training = {
  appointment: [
    'Terminbestätigung Ihr Arzttermin in der Praxis findet vereinbart statt',
    'Einladung zum Gespräch Sitzung Treffpunkt Besprechung Traktanden',
    'Erinnerung an Ihren Termin Behandlung Kontrolltermin Klinik Sprechstunde',
    'Wir bestätigen Ihren vereinbarten Termin Standortgespräch Abklärung',
    'Einladung Standortgespräch Protokoll Fragen Austausch Teilnahme',
    'Appointment confirmed consultation clinic office medical treatment',
    'Reminder for your scheduled appointment meeting room consultation',
    'Confirming your appointment next checkup please arrive reception',
    'Termin Uhr Praxis Besprechung Raum Adresse Ankunft',
    'Der Besuch findet statt wir erwarten Sie am Empfang',
  ],
  other: [
    'Bestellung erhalten Rechnung Zahlung Betrag Sendung Lieferdatum',
    'Newsletter Angebot Rabatt Preise Aktion Versand Bestätigung',
    'Öffnungszeiten Feiertage Kasse gültig nur solange Vorrat',
    'Rechnung zahlbar bis Liefertermin voraussichtlich und Versandstatus',
    'Online Angebot neu Anmeldung Vertrag Zahlungsfrist Verlängerung',
    'Your order shipping invoice due date payment received tracking',
    'Newsletter reminder sale billing delivery promotions unsubscribe',
    'Veranstaltungstipp Tag der offenen Tür Programm Werbung Flyer',
    'Bestätigte Zahlung Quittung Termin für Paket Zustellung',
    'E-Mail automatisch erstellt Artikel Rechnung Rücksendung Shop',
  ],
};

function learn(samples) {
  const counts = new Map();
  for (const sample of samples) for (const token of words(sample)) counts.set(token, (counts.get(token) ?? 0) + 1);
  return { counts, total: [...counts.values()].reduce((a, b) => a + b, 0) };
}
const model = Object.values(training).map(learn);
const vocabulary = new Set(model.flatMap(group => [...group.counts.keys()]));
function appointmentScore(text) {
  let ratio = 0;
  for (const token of new Set(words(text))) {
    if (!vocabulary.has(token)) continue;
    const [positive, negative] = model.map(group => (1 + (group.counts.get(token) ?? 0)) / (group.total + vocabulary.size));
    ratio += Math.log(positive / negative);
  }
  return 1 / (1 + Math.exp(-ratio));
}
const pad = number => String(number).padStart(2, '0');
function calendarDate(year, month, day) {
  if (year < 2000 || year > 2099 || month < 1 || month > 12 || day < 1 || day > 31) return '';
  const date = year + '-' + pad(month) + '-' + pad(day);
  return Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date ? date : '';
}
export function readDates(text, reference = new Date()) {
  if (!(reference instanceof Date) || !Number.isFinite(reference.getTime())) reference = new Date();
  const earliest = swissDay.format(reference);
  const currentYear = Number(earliest.slice(0, 4));
  return [...text.matchAll(dayExpression)].flatMap(match => {
    const { isoYear, isoMonth, isoDay, day, month, year, nameDay, nameMonth, nameYear } = match.groups;
    if (day && !year && (/^\s*Uhr\b/i.test(text.slice(match.index + match[0].length)) ||
        /\b(?:um|at)\s*$/i.test(text.slice(0, match.index)))) return [];
    const dayNumber = Number(isoDay || day || nameDay);
    const spell = nameMonth?.toLowerCase().replace('maerz', 'märz');
    const monthNumber = Number(isoMonth || month) || (germanMonths.findIndex((item, index) =>
      item.startsWith(spell ?? '?') || englishMonths[index].startsWith(spell ?? '?') ||
        (index === 2 && spell === 'mrz') || (index === 9 && spell === 'okt')) + 1);
    const writtenYear = Number(isoYear || year || nameYear);
    let inferred = writtenYear < 100 && writtenYear > 0 ? writtenYear + 2000 : writtenYear || currentYear;
    let date = calendarDate(inferred, monthNumber, dayNumber);
    if (!writtenYear && date && Date.parse(earliest) - Date.parse(date) > 45 * 86400000) date = calendarDate(++inferred, monthNumber, dayNumber);
    return date ? [{ date, index: match.index, length: match[0].length, evidence: match[0], explicitYear: Boolean(writtenYear) }] : [];
  });
}
// A date in the same invitation is not necessarily another appointment.
// Recognise explicit administrative cutoff/effective dates only when linked
// to correspondence, responsibility, paperwork or a reply, not a meeting.
function administrativeDate(text,match) {
  const before=text.slice(0,match.index);
  const after=text.slice(match.index+match.length);
  const lead=before.split(/(?<=[.!?])\s+(?=\p{Lu})|\n|[;|]/u).at(-1);
  const tail=after.split(/(?<=[.!?])\s+(?=\p{Lu})|\n|[;|]/u)[0];
  if(!/\b(?:bis(?:\s+spätestens)?(?:\s+(?:zum|am|dem))?|spätestens(?:\s+(?:am|bis|zum))?|ab(?:\s+(?:dem|am))?|vor(?:\s+dem)?)\s*$/iu.test(lead))return false;
  const clause=lead+' '+tail;
  return /\b(?:fragen|anliegen|rückmeldung\w*|antwort\w*|antworten|einreichen|einsenden|unterlagen|dokumente|formular\w*|zuständig\w*|bezugsperson\w*|ansprechperson\w*|kontakt\w*|richten|frist|korrespondenz|rechnung\w*|teilnahme|anmeldung|rsvp)\b/iu.test(clause)
    && !/\b(?:termin|gespräch|sitzung|meeting)\b[^.!?;]{0,28}\b(?:dauert|findet|läuft|stattfindet|verschoben|verlegt)\b/iu.test(clause);
}
function maskAdministrativeClauses(line,reference) {
  const dates=readDates(line,reference), administrative=dates.filter(match=>administrativeDate(line,match));
  let masked=line;
  for(const match of administrative){
    const before=line.slice(0,match.index),after=line.slice(match.index+match.length);
    const separators=/(?<=[.!?])\s+(?=\p{Lu})|\n|[;|]/gu;
    const boundaries=[...before.matchAll(separators)];
    const left=boundaries.at(-1);
    const start=left?left.index+left[0].length:0;
    const right=[...after.matchAll(separators)][0];
    const end=right?match.index+match.length+right.index:line.length;
    // Do not mask the actual appointment if two dates share the same clause.
    if(dates.some(other=>other.index>=start&&other.index<end&&!administrative.includes(other)))continue;
    masked=masked.slice(0,start)+' '.repeat(end-start)+masked.slice(end);
  }
  return masked;
}
export function isAdministrativeMailDate(evidence,date,reference=new Date()) {
  const body=String(evidence||'');
  const matching=readDates(body,reference).filter(m=>m.date===date);
  return matching.length>0&&matching.every(match=>administrativeDate(body,match));
}
const clock = '(?:[01]?\\d|2[0-3])(?:[:.h][0-5]\\d)?';
const rangePattern = new RegExp('(?:^|[^\\d.])(' + clock + ')\\s*(?:-|–|—|bis|to)\\s*(' + clock + ')(?![\\d.:])(?:\\s*(?:Uhr|h)\\b)?', 'giu');
const timePattern = /(?:\bum\s+|\bat\s+|\b(?=\d{1,2}:))([01]?\d|2[0-3])(?:(?:[:.h])([0-5]\d))?(?![\d./:])(?:\s*(?:Uhr|h)\b)?|(?<![\d.])([01]?\d|2[0-3])(?:(?:[:.h])([0-5]\d))?\s*Uhr\b/giu;
function toTime(input) {
  const [hour, minute] = input.split(/[:.h]/i);
  return pad(Number(hour)) + ':' + (minute || '00');
}
export function readTimeRanges(text) {
  return [...text.matchAll(rangePattern)].flatMap(match => {
    // Without a clock separator, require an explicit range delimiter and a following labelled hour or plain shift-cell format.
    const from = toTime(match[1]);
    const to = toTime(match[2]);
    return from !== to ? [{ time: from, endTime: to, evidence: match[0].trim(), index: match.index + match[0].indexOf(match[1]) }] : [];
  });
}
const nonAppointmentClock = /(?<!\p{L})(?:[öo]ffnungszeit\p{L}*|sprechzeiten|telefonzeit\p{L}*|erreichbar|opening hours|office hours|arrival time|check[- ]in|verfügbar|zeitfenster|availability|welche uhrzeit)\b|\b(?:bitte|please)\b.{0,65}\b(?:erscheinen|eintreffen|arrive)\b/iu;

function appointmentTimes(text, mode) {
  // Keep dates and dotted clock times intact while separating unrelated clauses.
  const clauses = mode === 'mail' ? text.split(/(?<=[.!?])\s+(?=\p{Lu})|[;|]\s*/u) : [text];
  return [...new Map(clauses.flatMap(clause => {
    if (mode === 'mail' && nonAppointmentClock.test(clause)) return [];
    const ranges = readTimeRanges(clause);
    let rest = clause;
    for (const range of [...ranges].reverse()) {
      const length = range.evidence.replace(/^\D+/, '').length;
      rest = rest.slice(0, range.index) + ' '.repeat(length) + rest.slice(range.index + length);
    }
    return [...ranges, ...[...rest.matchAll(timePattern)].map(match => ({
      time: pad(Number(match[1] || match[3])) + ':' + (match[2] || match[4] || '00'), endTime: '', evidence: match[0],
    }))];
  }).map(item => [item.time + '|' + item.endTime, item])).values()];
}
function withoutDates(line, matches) {
  let copy = line;
  for (const match of [...matches].reverse()) copy = copy.slice(0, match.index) + ' '.repeat(match.length) + copy.slice(match.index + match.length);
  return copy;
}
function clean(value, max = 250) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}
function documentTitle(lines, source) {
  const plausible = lines.find(line => appointmentPattern.test(line) && !readDates(line).length && line.length <= 85);
  return clean(source || plausible || 'Termin aus Dokument', 160);
}
export function currentMailText(body) {
  const lines = String(body ?? '').replace(/\r/g, '').slice(0, 24000)
    .split(/\s*\\?(?:-{3,}\s*(?:ursprüngliche nachricht|original message|weitergeleitete nachricht)\s*-{3,})/i)[0]
    .split('\n').slice(0, 180);
  const quote = lines.findIndex(line => /^\s*(?:>{1,}|_{5,}|[- ]{3,}(?:original (?:message|nachricht)|weitergeleitete nachricht)|on .+wrote:|am .+schrieb\b.*:)\s*/i.test(line));
  return lines.slice(0, quote < 0 ? lines.length : quote).map(line => line.trim()).filter(Boolean);
}
const locationPattern = /^(?:ort|adresse|treffpunkt|location|wo|veranstaltungsort)\s*:\s*(.+)$/iu;
const closingPattern = /(?:^|[.!?]\s+|\s+·\s+)(?:mit freundlichen gr[üu]ssen?|freundliche gr[üu]sse|beste gr[üu]sse|herzliche gr[üu]sse|liebe gr[üu]sse|kind regards|best regards|sincerely)\b/iu;
// Match a written street/house number and postal code/city, not a geocoded guess.
// Capitalised locality words stop before prose such as "ein", "statt", "bitte".
const postalAddress = /(?<![\p{L}\p{N}])((?:\p{Lu}[\p{L}'’.-]*[ -]){0,3}[\p{L}'’-]+(?:[Ss]trasse|[Ss]traße|[Ss]tr\.?|[Ww]eg|[Gg]asse|[Pp]latz|[Aa]llee|[Rr]ing|[Qq]uai|[Ss]teig|[Uu]fer|[Pp]romenade))\s+(\d{1,4}[a-zA-Z]?(?:[-/]\d{1,4}[a-zA-Z]?)?)(?:\s*,\s*|\s+)(?:in\s+)?(?:(?:CH|DE|AT)[- ]?)?(\d{4,5})\s+(\p{Lu}[\p{L}'’.-]*(?:[ -](?:\p{Lu}[\p{L}'’-]*|(?:am|im|an der|bei)\s+\p{Lu}[\p{L}'’-]*)){0,2})/gu;
// Decide uncertainty only from the venue clause, never from unrelated arrival
// instructions ("klingeln oder am Empfang melden").
const locationUncertain = /\b(?:alternativ|entweder|statt bisher|bisherige[rsn]?|ehemalig\w*|nicht mehr|wahlweise)\b/iu;
const venueAlternative = /\boder\b\s+(?:an\s+(?:der|die)|in\s+(?:der|die|den|dem)|bei\b|online\b|per\s+(?:Video|Teams|Zoom)|via\s+(?:Teams|Zoom))/iu;
const locationLabel = /^(?:ort|adresse|treffpunkt|location|wo|veranstaltungsort)\s*:\s*$/iu;
const administration = /\b(?:rechnungs?adres\p{L}*|rechnung\p{L}*|faktura\p{L}*|korrespondenz\p{L}*|postanschrift|versand\p{L}*|lieferadres\p{L}*|zustelladres\p{L}*|briefpost|billing|invoice|mailing address|shipping address)\b|\b(?:senden|schicken|zustellen|einreichen|mailen|übermitteln|send|submit)\b[^.!?;]{0,110}\b(?:an|to)\b/iu;
const venueCue = /\b(?:treffpunkt|veranstaltungsort|location|ort|termin\w*|gespräch\w*|besprechung\w*|sitzung\w*|meeting|appointment|treffen|erwarten|empfangen|eingeladen|einladen|lade[n]?|findet|stattfindet)\b/iu;
const virtualOnly = /\b(?:findet|findet .{0,90}|erfolgt|ist|wird)\s+(?:ausschliesslich\s+|nur\s+)?(?:online|virtuell|per videokonferenz|per teams|via teams|über zoom)\b|\b(?:online|virtuell)\s+statt\b/iu;
function locationText(input) {
  const lines = currentMailText(input);
  const end = lines.findIndex(line => closingPattern.test(line));
  return (end < 0 ? lines : [...lines.slice(0,end),lines[end].split(closingPattern)[0]]).filter(Boolean);
}
const venueLines = input => locationText(input).flatMap(line => line.split(/\s+·\s+/u));
const postalValue = m => clean(m[1]+' '+m[2]+', '+m[3]+' '+m[4].replace(/[.,]+$/u,''));
export function inferAppointmentLocation(input) {
  const lines=venueLines(input);
  const text=lines.join('\n');
  if (!text || virtualOnly.test(text)) return '';
  const explicit=lines.flatMap((line,index)=>{
    const value=locationPattern.exec(line)?.[1];
    if(!value || administration.test(line) || locationUncertain.test(line) ||
        venueAlternative.test(line) || administration.test(lines[index-1] || '') && !venueCue.test(line)) return [];
    return [clean(value)];
  });
  const all=[...text.matchAll(postalAddress)];
  const addresses=[];
  for(const m of all){
    const prefix=text.slice(0,m.index);
    const suffix=text.slice(m.index+m[0].length);
    const parts=prefix.split(/\n|(?<=[.!?])\s+(?=\p{Lu})/u);
    // A bare address can continue a standalone venue label or a clear preceding
    // appointment phrase. It cannot inherit the cue from an unrelated sentence.
    const immediate=parts.at(-1);
    const prior=parts.at(-2) || '';
    const lead=immediate.trim()?immediate:prior;
    const trailing=suffix.split(/\n|(?<=[.!?])\s+(?=\p{Lu})/u)[0];
    const clause=lead+' '+trailing;
    const separateAdministrative=administration.test(prior) && /^(?:adresse|location)\s*:/iu.test(lead.trim());
    const hasVenue=venueCue.test(lead) || locationLabel.test(lead.trim()) || locationPattern.test(lead.trim()) ||
      /\b(?:um|at)\s+\d{1,2}[:.]\d{2}(?:\s+Uhr)?[ ,]*(?:an\s+(?:der|die)|in\s+(?:der|die|den)|bei)\s*$/iu.test(lead);
    // Bare "an die"/"bei" is not a venue cue. Reject billing and document-
    // delivery instructions even with a valid-looking address.
    if(!hasVenue || separateAdministrative || administration.test(clause) || virtualOnly.test(clause)) continue;
    if(locationUncertain.test(clause) || venueAlternative.test(clause)) return '';
    addresses.push(postalValue(m));
  }
  const distinct=[...new Set(addresses)];
  if (distinct.length>1 || new Set(explicit).size>1) return '';
  if (distinct.length===1) {
    if(explicit.length && ![...explicit[0].matchAll(postalAddress)].length) return explicit[0];
    return distinct[0];
  }
  // Avoid treating a rejected postal address in an explicit but ambiguous
  // label as a generic venue name. Online-only meetings have no physical venue.
  if(explicit.length && ![...explicit[0].matchAll(postalAddress)].length) return explicit[0];
  return '';
}
// Legacy pending suggestions may have an empty location even though the stored
// source excerpts contain the full address. Preserve any already saved value.
export function appointmentSuggestionLocation(details) {
  return clean(details?.location) || inferAppointmentLocation(details?.evidence);
}
function locationSource(lines,index,reference) {
  const line=lines[index];
  if(readDates(line,reference).length>1) return {location:'',evidence:line};
  const before=lines[index-1];
  const scope=[line];
  if(before && (locationPattern.test(before) || locationLabel.test(before)) && !readDates(before,reference).length) scope.unshift(before);
  for(let i=index+1;i<Math.min(lines.length,index+7);i++){
    if(readDates(lines[i],reference).length || closingPattern.test(lines[i])) break;
    scope.push(lines[i]);
  }
  const result=inferAppointmentLocation(scope.join('\n'));
  // Keep the location/directions in the stored source excerpt (RPC retains 400 chars).
  return {location:result,evidence:result?scope.join(' · '):line};
}

export function detectAppointments({ subject = '', body = '', reference = new Date(), mode = 'mail' }) {
  const lines = locationText(body);
  if (subject) lines.unshift(clean(subject, 250));
  const referenceDay = swissDay.format(reference);
  const eventLines=mode==='mail'?lines.map(line=>maskAdministrativeClauses(line,reference)):lines;
  const complete = eventLines.slice(0, 24).join(' ');
  const headline = eventLines.slice(0, 6).join(' ');
  const eventSignal = appointmentPattern.test(headline);
  const canceled = canceledPattern.test(complete);
  const moved = movedPattern.test(complete);
  const explicitZone = mode === 'mail' && explicitZonePattern.test(complete);
  const bodyText=eventLines.slice(subject?1:0).join(' ');
  const uncertainBody=mode==='mail' && (notDefinitive.test(bodyText)||forwardedSubject.test(subject));
  const ambiguous = uncertainPattern.test(complete) || proposalLanguage.test(complete) || canceled || moved || explicitZone || uncertainBody;
  if (mode === 'mail' && !eventSignal) return [];
  if (mode === 'mail' && noisePattern.test(headline) && !fixedPattern.test(headline)) return [];
  const title = documentTitle(lines, subject);
  const candidates = new Map();
  for (const [index, line] of lines.entries()) {
    const allDates = readDates(line, reference);
    const dates = mode==='mail'?allDates.filter(match=>!administrativeDate(line,match)):allDates;
    if (!dates.length) continue;
    const base = withoutDates(eventLines[index], allDates);
    const immediate = appointmentTimes(base, mode);
    const neighbors = !immediate.length && dates.length === 1 ? [lines[index + 1], lines[index - 1]]
      .filter(text => text && !readDates(text, reference).length && appointmentTimes(text, mode).length) : [];
    const times = immediate.length ? immediate : [...new Map(neighbors.flatMap(text => appointmentTimes(text, mode))
      .map(item => [item.time + '|' + item.endTime, item])).values()];
    const localLine = [eventLines[index - 1], eventLines[index], eventLines[index + 1]].filter(Boolean).join(' ');
    const place = locationSource(lines,index,reference);
    const cleanSignal = eventSignal && (mode==='mail'?definiteCurrentBody(eventLines,index,Boolean(subject),reference):explicitConfirmation.test(headline + ' ' + localLine));
    for (const [position, date] of dates.entries()) {
      if (mode === 'mail' && (date.date < referenceDay || Date.parse(date.date) - Date.parse(referenceDay) > 370 * 86400000)) continue;
      const when = times.length === dates.length ? times[position] : times.length === 1 && dates.length === 1 ? times[0] : null;
      const key = [date.date, when?.time || ''].join('|');
      if (!candidates.has(key)) candidates.set(key, {
        title, date: date.date, time: when?.time || '', endTime: when?.endTime > when?.time ? when.endTime : '',
        location: place.location, evidence: clean([place.evidence, ...neighbors.filter(text=>!place.evidence.includes(text))].join(' · '), 400),
        automatic: Boolean(when && cleanSignal && !ambiguous && dates.length === 1 && times.length === 1 &&
          (date.explicitYear || Date.parse(date.date) - Date.parse(referenceDay) <= 90 * 86400000)),
        reviewReason: canceled && moved ? 'Absage oder Verschiebung – bitte prüfen' : canceled ? 'Absage – bitte prüfen' :
          moved ? 'Terminverschiebung – bitte prüfen' : explicitZone ? 'Zeitzone bitte prüfen' :
          ambiguous ? 'Termin möglicherweise unverbindlich' : !when ? 'Startzeit bitte prüfen' : !cleanSignal ? 'Terminbestätigung nicht eindeutig' : '',
      });
    }
  }
  // Prefer one explicitly labelled new date/time in a rescheduling message. Never
  // guess which of two unlabelled times is correct; those remain manual proposals.
  // A real cancellation or conditional offer suppresses this shortcut.
  if (mode === 'mail' && moved && !canceled && !uncertainPattern.test(complete) && !proposalLanguage.test(complete)) {
    const targets = new Map();
    for (const [index,line] of lines.entries()) {
      const marker = /\b(?:neu(?:er\s+Termin)?\s*(?:am\b|um\b|:|auf\b)|stattdessen\b|(?:verschoben|verlegt)\s+(?:wird\s+)?auf\b|(?:wird|werden|muss)\b[^.!?;\n]{1,100}?\bauf\b|rescheduled\s+to\b)\s*/iu.exec(line);
      if (!marker) continue;
      const suffix = line.slice(marker.index + marker[0].length);
      const suffixDates = readDates(suffix,reference);
      const lineDates = readDates(line,reference);
      const fallbackDay = suffixDates.length === 0 && /\b(?:neu|stattdessen)\b/iu.test(marker[0]) && lineDates.length === 1 ? lineDates[0] : null;
      const dates = suffixDates.length ? suffixDates : fallbackDay ? [fallbackDay] : [];
      // A marker ending in "um" consumes the clock introducer: restore it.
      const timeText = /(?:\bum)\s*$/iu.test(marker[0]) ? 'um ' + suffix : suffix;
      const timeDates = readDates(timeText,reference);
      const times = appointmentTimes(withoutDates(timeText,timeDates),mode);
      if (dates.length !== 1 || times.length !== 1) continue;
      const date = dates[0].date;
      if (date < referenceDay || Date.parse(date) - Date.parse(referenceDay) > 370 * 86400000) continue;
      const when=times[0];
      const place=locationSource(lines,index,reference);
      targets.set(date + '|' + when.time, {title,date,time:when.time,endTime:when.endTime > when.time ? when.endTime : '',
        location:place.location,evidence:clean(place.evidence,400),automatic:false,
        reviewReason:explicitZone ? 'Terminverschiebung – Zeitzone bitte prüfen' : 'Terminverschiebung – bitte prüfen'});
    }
    if (targets.size === 1) return [...targets.values()];
  }
  const result = [...candidates.values()].slice(0, 20);
  const timedDays = new Set(result.filter(row => row.time).map(row => row.date));
  const distinct = result.filter(row => row.time || !timedDays.has(row.date));
  return distinct.map(row => ({ ...row, automatic: distinct.length === 1 && row.automatic }));
}

export function detectShifts(text, reference = new Date()) {
  const rows = [];
  let activeDate = '';
  for (const line of currentMailText(text)) {
    const rawShifts = readTimeRanges(line);
    const dates = readDates(line, reference).filter(date => !rawShifts.some(shift => shift.index === date.index &&
      (activeDate || readDates(line.slice(0, shift.index), reference).length)));
    if (dates.length === 1) activeDate = dates[0].date;
    if (dates.length > 1) activeDate = '';
    const ranges = readTimeRanges(withoutDates(line, dates));
    if (dates.length <= 1 && activeDate && ranges.length === 1) rows.push({ date: activeDate, ...ranges[0], evidence: clean(line, 400) });
    if (dates.length > 1 && dates.length === ranges.length) {
      dates.forEach(({ date }, index) => rows.push({ date, ...ranges[index], evidence: clean(line, 400) }));
    }
  }
  return [...new Map(rows.map(row => [row.date + '|' + row.time + '|' + row.endTime, row])).values()].slice(0, 31);
}


import { currentMailText, readDates } from '../supabase/functions/lifecase-connect/appointment-intake.js';

// Only explicit deadline language. A date alone is not a task or a deadline.
const signal = /\b(?:[\p{L}]*frist\p{L}*|spätestens|innert|innerhalb|fällig|einsendeschluss|abgabeschluss|due by|deadline)\b|\bbis\s+(?:am\s+)?(?=\d).{0,65}\b(?:einreichen|einsenden|zustellen|antworten|nachreichen|einzahlen|bezahlen|überweisen|abgeben)\b|\b(?:einreichen|einsenden|zustellen|antworten|nachreichen|einzahlen|bezahlen|überweisen|abgeben)\b.{0,60}\bbis\b/iu;
const marker = /\b(?:bis(?:\s+(?:spätestens|zum|am))?|spätestens(?:\s+am)?|(?:\p{L}*frist|fristablauf)\s*(?::|(?:ist|endet|läuft\s+ab)\s+(?:am\s+|der\s+)?|am\s+)|fällig(?:keit)?\s*(?::|am\s*)|einsende(?:schluss|frist)\s*:|abgabe(?:schluss|frist)\s*:|due by|deadline\s*:)\s*/giu;
const relative = /\b(?:innert|innerhalb)\s+(?:von\s+)?(?:\d+|ein\p{L}*|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|vierzehn)\s*(?:tag\p{L}*|woche\p{L}*|monat\p{L}*)\b/iu;
const uncertain = /\b(?:oder|alternativ|voraussichtlich|wahrscheinlich|gegebenenfalls|allenfalls|eventuell|möglicherweise|falls)\b/iu;
const negativeOrDone = /\b(?:nicht|kein\p{L}*|nie|entfällt|entfallen|gegenstandslos|erledigt|abgeschlossen|bereits|eingereicht|nachgereicht|eingesendet|bezahlt|überwiesen|zugestellt)\b/iu;

const clean = text => String(text ?? '').replace(/\s+/g, ' ').trim();
const byDate = /\bbis(?:\s+(?:am|zum|spätestens))?\s+(?=\d)|\bfällig\s+am\s+(?=\d)/iu;
const separatedCommand = /\b(?:reichen|senden|schicken|stellen|geben|legen|zahlen|fügen)\s+.{1,120}?\s+(?:ein|nach|zu|zurück|vor|ab|bei)\b/iu;
const appointment = /\b(?:termin\p{L}*|arzttermin|kontrolltermin|sprechstunde|gespräch\p{L}*|sitzung|besprechung|appointment|meeting)\b/iu;
const appointmentClock = /\bum\s+\d{1,2}(?::[0-5]\d)?\b|\b\d{1,2}:[0-5]\d\b|\b\d{1,2}(?:[.:][0-5]\d)?\s*Uhr\b/iu;
const appointmentEvidence = line => appointment.test(line) && appointmentClock.test(line);
const administrativeAction = line => separatedCommand.test(line) ||
  /\b(?:einreichen|nachreichen|einsenden|abgeben|bezahlen|überweisen|zustellen|einzahlen|antworten|beantworten|vorlegen|beifügen)\b/iu.test(line);
export const isDeadlineLine = line => {
  const source = String(line ?? '');
  const declinedAction = negativeOrDone.test(source) &&
    /\b(?:einreichen|eingereicht|nachreichen|nachgereicht|einsenden|eingesendet|bezahlen|bezahlt|überweisen|überwiesen|zustellen|zugestellt|abgeben|abgegeben)\b/iu.test(source);
  return signal.test(source) || (byDate.test(source) && (separatedCommand.test(source) || declinedAction));
};

// Scanner fallback must not reinterpret a deadline (even a declined one) as
// a generic appointment. Preserve a genuine appointment on a mixed line.
export function isDeadlineOnlyLine(line) {
  return isDeadlineLine(line) && !appointmentEvidence(String(line ?? ''));
}

// Reuse the shared date parser, but never use its inferred year for a due date.
function deadlineDate(line, reference) {
  if (relative.test(line) || uncertain.test(line)) return '';
  const matches = [...line.matchAll(marker)].flatMap(match => {
    const offset = match.index + match[0].length;
    return readDates(line.slice(offset), reference)
      .filter(date => date.index === 0 && date.explicitYear)
      .map(date => ({...date, index: date.index + offset}));
  });
  const unique = [...new Set(matches.map(item => item.date))];
  if (unique.length !== 1) return '';
  const first = Math.min(...matches.map(item => item.index));
  // Dates that occurred before the explicit marker (e.g. letter date) are not due dates.
  // Multiple dates after it are different: the source may present options or ranges.
  if (readDates(line.slice(first), reference).some(date => date.date !== unique[0] || !date.explicitYear)) return '';
  return unique[0];
}

function withoutDeadline(text, reference) {
  let result = clean(text);
  // Remove only a marker immediately followed by an actual recognised date.
  const ranges = [...result.matchAll(marker)].flatMap(match => {
    const offset = match.index + match[0].length;
    const date = readDates(result.slice(offset), reference).find(item => item.index === 0);
    return date ? [{start:match.index, end:offset + date.length}] : [];
  });
  for (const range of ranges.reverse()) result = result.slice(0,range.start) + ' ' + result.slice(range.end);
  result = result.replace(relative, ' ').replace(/\bab\s+(?:erhalt|zustellung|empfang|eingang)\b/giu,' ');
  return clean(result).replace(/[.!?:,;]+$/u,'');
}

function titleFor(object, verb, reference) {
  const target = withoutDeadline(object, reference).replace(/^(?:bitte\s+|sie\s+)/iu,'').trim();
  // Prefer review over a speculative title whenever the object is not self-contained.
  if (!target || target.length > 110 || readDates(target,reference).length || signal.test(target) ||
      /\b(?:und|oder|sowie|dass|wenn|falls|gegebenenfalls|ggf)\b|[;!?]/iu.test(target)) return '';
  if (!/\p{L}/u.test(target)) return '';
  const title = target + ' ' + verb;
  return (title[0].toLocaleUpperCase('de-CH') + title.slice(1)).slice(0,160);
}

const separable = new Map([
  ['reichen ein','einreichen'], ['reichen nach','nachreichen'],
  ['senden ein','einsenden'], ['senden nach','nachsenden'], ['senden zu','zusenden'],
  ['schicken zurück','zurückschicken'], ['schicken zu','zuschicken'],
  ['stellen zu','zustellen'], ['geben ab','abgeben'], ['legen vor','vorlegen'],
  ['zahlen ein','einzahlen'], ['fügen bei','beifügen'],
]);
const direct = 'bezahlen|überweisen|senden|schicken|beantworten|antworten|einreichen|nachreichen|einsenden|zustellen|einzahlen|abgeben|vorlegen|beifügen|zurückschicken|zusenden|zuschicken';
function actionTitle(line, reference) {
  const source = withoutDeadline(line, reference);
  const separated = /^(?:bitte\s+)?(reichen|senden|schicken|stellen|geben|legen|zahlen|fügen)\s+(?:Sie\s+)?(.{1,110}?)\s+(ein|nach|zu|zurück|vor|ab|bei)$/iu.exec(source);
  if (separated) {
    const verb = separable.get(separated[1].toLowerCase() + ' ' + separated[3].toLowerCase());
    if (verb) return titleFor(separated[2], verb, reference);
  }
  const imperative = new RegExp('^(?:bitte\\s+)?(' + direct + ')\\s+(?:Sie\\s+)?(.{1,110})$', 'iu').exec(source);
  if (imperative) return titleFor(imperative[2],imperative[1].toLowerCase(),reference);
  const infinitive = new RegExp('^(?:bitte\\s+)?(.{1,110}?)\\s+(' + direct + ')$', 'iu').exec(source);
  if (infinitive) return titleFor(infinitive[1],infinitive[2].toLowerCase(),reference);
  return '';
}

export function deadlineDrafts(lines, reference) {
  const hits = [];
  for (const raw of lines) {
    const line = clean(raw);
    if (!isDeadlineLine(line) || negativeOrDone.test(line) || (appointmentEvidence(line) && !administrativeAction(line))) continue;
    const evidence = line.slice(0,400);
    // A truncated quote must never support a date or action we cannot show.
    const date = line.length <= 400 ? deadlineDate(line,reference) : '';
    const title = line.length <= 400 ? actionTitle(line,reference) : '';
    hits.push({ kind:'Frist', title:title || 'Frist aus Schreiben', date, time:'', endTime:'', evidence });
  }
  return [...new Map(hits.map(item=>[item.evidence,item])).values()].slice(0,8);
}

export function documentDeadlineDrafts(text, reference) {
  return deadlineDrafts(String(text ?? '').replace(/\r/g,'').split('\n'), reference);
}

// A task draft is only opened after the user explicitly chooses it in the mail import.
// Never default to today's date when the due date is not supported by the source.
export function mailTaskDraft(mail, reference) {
  const lines = currentMailText(mail.text);
  const candidates = deadlineDrafts(lines, reference);
  // An explicit request without a stated due date can still produce a useful
  // undated draft. Descriptive text and old/quoted messages are not requests.
  for (const raw of lines) {
    const line = clean(raw);
    if (line.length > 400 || isDeadlineLine(line) || negativeOrDone.test(line) || uncertain.test(line) ||
        !/^(?:bitte\b|(?:reichen|senden|schicken|stellen|geben|legen|zahlen|fügen|bezahlen|überweisen|beantworten|antworten)\s+Sie\b)/iu.test(line)) continue;
    const title = actionTitle(line, reference);
    if (title) candidates.push({title,date:'',evidence:line});
  }
  const distinct = [...new Map(candidates.map(item => [item.evidence,item])).values()].slice(0,8);
  const single = distinct.length === 1 ? distinct[0] : null;
  return {
    kind:'Aufgabe',
    title:single && single.title !== 'Frist aus Schreiben' ? single.title : 'Nachfassen · ' + String(mail.subject ?? '').slice(0,225),
    date:single?.date || '',
    notes:distinct.length ? 'Quelle aus E-Mail (bitte prüfen):\n' + distinct.map(item=>item.evidence).join('\n').slice(0,2400) : '',
  };
}

import { currentMailText, readDates } from './appointment-intake.js';

const swiss = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Zurich', dateStyle: 'short' });
const dayMs = 86400000;
const week = ['sonntag','montag','dienstag','mittwoch','donnerstag','freitag','samstag'];
const email = /[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+/giu;
const replyPrefix = /^\s*(?:re|aw|sv|antwort)\s*:\s*/iu;
const forwardPrefix = /^\s*(?:wg|fw|fwd|weitergeleitet)\s*:/iu;
const directRecipient = /(?:\b(?:dir|Ihnen|euch)\b|\ban\s+(?:Sie|dich|euch)\b)/iu;
const anyPrefix = /^\s*(?:re|aw|sv|antwort|wg|fw|fwd)\s*:\s*/iu;
const word = /(?<!\p{L})(dokument(?:e|en)?|unterlagen|bericht(?:e|en)?|protokoll(?:e|en)?|bescheinigung(?:en)?|zeugnis(?:se|sen)?|bestätigung(?:en)?|vertrag|verträge|rechnung(?:en)?|formular(?:e|en)?|nachweis(?:e|en)?|beleg(?:e|en)?|pdf|kopie(?:n)?)(?!\p{L})/giu;
const stems = [['dokument','Dokument'],['unterlag','Unterlagen'],['bericht','Bericht'],['protokoll','Protokoll'],
  ['bescheinigung','Bescheinigung'],['zeugnis','Zeugnis'],['bestätigung','Bestätigung'],['vertr','Vertrag'],
  ['rechnung','Rechnung'],['formular','Formular'],['nachweis','Nachweis'],['beleg','Beleg'],['pdf','PDF'],['kopie','Kopie']];
const uncertainty = /\b(?:wenn|falls|sofern|sobald|vielleicht|wahrscheinlich|vermutlich|voraussichtlich|vorbehaltlich|versuche\p{L}*|hoffe\p{L}*|eventuell|möglicherweise|könnte\p{L}*|wollte\p{L}*)\b|\b(?:nicht|ohne|kein\p{L}*)\b/iu;
const firstPerson = /^(?:(?:gerne|vereinbarungsgemäss|wie besprochen),?\s+)?(?:(?:bis|spätestens)\b.{1,45}\s+)?(?:ich|wir)\s+(?:(?:schick|send|mail|zustell|leit|reich|stell)\p{L}*\b|(?:werde|werden)\b[^,;]{1,145}\b(?:zuschicken|zusenden|schicken|senden|mailen|zustellen|weiterleiten|einreichen|nachreichen)\b)/iu;
const deadline = /\b(?:bis(?:\s+(?:am|zum|spätestens(?:\s+am)?))?|spätestens(?:\s+am)?|am)\s+/giu;
const delivery = /\b(?:anbei|beiliegend|im anhang|in der anlage|beigefügt)\b/iu;
const digest = async value => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))]
  .map(byte => byte.toString(16).padStart(2,'0')).join('');
const shorten = (value, n) => String(value ?? '').replace(/\s+/gu,' ').trim().slice(0,n);
const dateDay = d => swiss.format(d);
const plus = (date, days) => new Date(Date.parse(date + 'T12:00:00Z') + days * dayMs).toISOString().slice(0,10);
const keyForSubject = input => {
  let subject = shorten(input,220);
  for (let n=0; n<8 && anyPrefix.test(subject); n++) subject=subject.replace(anyPrefix,'');
  return subject.normalize('NFKC').toLocaleLowerCase('de-CH').trim();
};
function keysIn(text) {
  const found = new Map();
  for (const hit of text.matchAll(word)) {
    const lowered = hit[0].toLocaleLowerCase('de-CH');
    const [key,label] = stems.find(([key]) => lowered.startsWith(key)) ?? [];
    if (key) found.set(key,label);
  }
  return found;
}
function dueFor(sentence, reference) {
  const base = dateDay(reference);
  const parts = [...sentence.matchAll(deadline)].flatMap(match => {
    // Do not treat a date in a relative or explanatory clause as the promised date.
    const prefix = sentence.slice(0,match.index);
    if (/[,;]\s*(?:der|die|das|welch\p{L}*|weil|da|nachdem|wobei|bevor|damit)\b/iu.test(prefix)) return [];
    const rest = sentence.slice(match.index + match[0].length).replace(/^den\s+/iu,'');
    const explicit = readDates(rest,reference).find(date => date.index === 0);
    if (explicit) return [explicit.date];
    const relative = /^(heute|morgen|übermorgen|sonntag|montag|dienstag|mittwoch|donnerstag|freitag|samstag)\b/iu.exec(rest)?.[1].toLocaleLowerCase('de-CH');
    if (!relative) return [];
    const offsets = {heute:0,morgen:1,übermorgen:2};
    const dow = new Date(base+'T12:00:00Z').getUTCDay();
    const offset = Object.hasOwn(offsets,relative) ? offsets[relative] : (week.indexOf(relative)-dow+7)%7;
    // A bare weekday equal to today can mean this or the following week.
    if (!Object.hasOwn(offsets,relative) && offset === 0) return [];
    return [plus(base,offset)];
  });
  const dates = [...new Set(parts)];
  if (dates.length !== 1 || dates[0] < base || dates[0] > plus(base,180)) return '';
  return dates[0];
}
function sentences(body) {
  // Ignore quoted conversation and split without breaking numeric dates.
  return currentMailText(body).slice(0,18).flatMap(line => line.split(/(?<=[.!?])\s+(?=\p{Lu})/u))
    .map(line=>shorten(line,10000)).filter(line => line && line.length<=480 && !line.endsWith('?'));
}

export function inspectFollowup(mail) {
  const when = new Date(mail?.date ?? '');
  if (!Number.isFinite(when.getTime())) return null;
  const sender = shorten(mail.sender,180);
  const addresses = [...new Set([...sender.matchAll(email)].map(x=>x[0].toLowerCase()))];
  if (addresses.length !== 1) return null;
  const subject = shorten(mail.subject,220);
  const subjectKey = keyForSubject(subject);
  if (!subjectKey || forwardPrefix.test(subject) || /^(?:\(?ohne betreff\)?|no subject)$/iu.test(subjectKey)) return null;
  const clauses = sentences(mail.text);
  const promises = [];
  const delivered = [];
  for (const [index,clause] of clauses.entries()) {
    // A following standalone condition can qualify what otherwise looked definite.
    const caveat = /^(?:falls|sofern|wenn)\s+(?:es\s+(?:klappt|möglich\s+ist|geht)|ich\s+(?:kann|es\s+schaffe)|wir\s+(?:können|es\s+schaffen))\b/iu.test(clauses[index+1] ?? '');
    const documents = keysIn(clause);
    if (documents.size !== 1 || uncertainty.test(clause) || /\b(?:oder|alternativ)\b/iu.test(clause)) continue;
    const [[docKey,document]] = documents;
    const due = !caveat && firstPerson.test(clause) && directRecipient.test(clause) && !/\b(?:stelle|stellen)\b.{0,70}\b(?:Frage|Fragen|Antrag|Anfrage)\b/iu.test(clause)
      ? dueFor(clause,when) : '';
    if (due) promises.push({ docKey,document,due,evidence:clause });
    // Never suggest closure from a generic message, inline signature attachment or quoted original.
    if (!due && mail.hasAttachments === true && replyPrefix.test(subject) && delivery.test(clause)) {
      delivered.push({ docKey,evidence:clause });
    }
  }
  if (!promises.length && !delivered.length) return null;
  const onlyUnique = (items) => items.filter((item,index)=>items.findIndex(other=>item.docKey===other.docKey)===index &&
    !items.some(other=>other.docKey===item.docKey && other.due!==item.due)).slice(0,4);
  return { matchInput:addresses[0]+'\u0000'+subjectKey, sender, subject, receivedAt:when.toISOString(),
    promises:onlyUnique(promises), delivered:onlyUnique(delivered) };
}

export async function recordFollowupSignals(service,{owner,provider,account,fingerprint,mail}) {
  const details = inspectFollowup(mail);
  if (!details || (!details.promises.length && !details.delivered.length)) return;
  const matchKey = await digest(provider+'\u0000'+account+'\u0000'+details.matchInput);
  const result = await service.rpc('lifecase_store_followup_signal',{p_owner:owner,p_provider:provider,p_fingerprint:fingerprint,
    p_match_key:matchKey,p_received_at:details.receivedAt,p_sender:details.sender,p_subject:details.subject,
    p_promises:details.promises,p_delivered:details.delivered});
  // The appointment poll can still serve during a staggered application/schema deployment.
  if (result.error && !['PGRST202','42883'].includes(result.error.code)) throw new Error('LifeCase follow-up storage unavailable');
}


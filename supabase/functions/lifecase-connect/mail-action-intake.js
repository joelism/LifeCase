import {currentMailText,readDates} from './appointment-intake.js';
const swiss=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Zurich',dateStyle:'short'});
const address=/[a-z0-9.!#$%&'*+/=?^_{}|~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+/giu;
const forbidden=/(?<!\p{L})(?:wenn|falls|sofern|sobald|eventuell|vielleicht|möglicherweise|vermutlich|voraussichtlich|vorbehaltlich|könnten?|würden?|nicht|kein\p{L}*|ohne|oder|alternativ|stattdessen|entfällt|absage|abgesagt|heute|morgen|übermorgen|nächste\p{L}*|kommende\p{L}*|fristverlängerung|bereits|erledigt)(?!\p{L})/iu;
const quoteHeader=/^(?:von|gesendet|an|betreff|from|sent|to|subject|weitergeleitet|ursprüngliche nachricht)\s*:/iu;
const forwarding=/^\s*(?:wg|fw|fwd|weitergeleitet)\s*:/iu;
const documentWords=/(?<!\p{L})(formular(?:e|en)?|unterlagen|dokument(?:e|en)?|bescheinigung(?:en)?|zeugnis(?:se|sen)?|bericht(?:e|en)?|nachweis(?:e|en)?|beleg(?:e|en)?|bestätigung(?:en)?|vertrag|verträge|protokoll(?:e|en)?|kopie(?:n)?|pdf)(?!\p{L})/giu;
const docLabels=[['formular','Formular'],['unterlag','Unterlagen'],['dokument','Dokument'],['bescheinigung','Bescheinigung'],['zeugnis','Zeugnis'],['bericht','Bericht'],['nachweis','Nachweis'],['beleg','Beleg'],['bestätigung','Bestätigung'],['vertr','Vertrag'],['protokoll','Protokoll'],['kopie','Kopie'],['pdf','PDF']];
const deadline=/(?<!\p{L})(?:bis(?:\s+spätestens)?(?:\s+(?:am|zum))?|spätestens(?:\s+am)?)\s+(?:den\s+)?/giu;
const bounded=(s,n)=>String(s??'').replace(/\s+/gu,' ').trim().slice(0,n);
const hash=async s=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)))].map(n=>n.toString(16).padStart(2,'0')).join('');
const daysAfter=(d,n)=>new Date(Date.parse(d+'T12:00:00Z')+n*86400000).toISOString().slice(0,10);
function exactDeadline(sentence,received){
 const all=readDates(sentence,received);
 if(all.length!==1||!all[0].explicitYear||!/\b20\d{2}\b/u.test(all[0].evidence))return '';
 const found=all[0];
 const matches=[...sentence.matchAll(deadline)].filter(m=>m.index+m[0].length===found.index);
 if(matches.length!==1)return '';
 const from=swiss.format(received);
 return found.date>=from&&found.date<=daysAfter(from,180)?found.date:'';
}
function requestedAction(clause){
 const s=clause.replace(/^bitte\s*[:,]?\s*/iu,'');
 if(!/^bitte\b/iu.test(clause)&&!/\bbitte\b/iu.test(s))return null;
 if(/^antworten\s+Sie\b/iu.test(s)||/^antworte\b/iu.test(s)||
   /^(?:geben|gib)\s+(?:Sie\s+)?(?:mir|uns)\b.{0,130}\b(?:bescheid|rückmeldung)\b/iu.test(s))return {kind:'reply',label:'Antwort senden'};
 if(!/^(?:reichen|senden|schicken|übermitteln)\s+Sie\b|^(?:reiche|sende|schicke|übermittle)\b/iu.test(s))return null;
 if(/^reich(?:en|e)\b/iu.test(s)&&!/(?<!\p{L})(?:ein|nach)(?=\s*[.!]?$)/iu.test(s))return null;
 const docs=[...new Set([...s.matchAll(documentWords)].map(m=>docLabels.find(([prefix])=>m[0].toLowerCase().startsWith(prefix))?.[1]).filter(Boolean))];
 return docs.length===1?{kind:'submit',label:docs[0]+' einreichen'}:null;
}
export function inspectMailActions(mail){
 const received=new Date(mail?.date??'');
 if(!Number.isFinite(received.getTime()))return null;
 const sender=bounded(mail.sender,180),subject=bounded(mail.subject,220);
 if(!subject||forwarding.test(subject)||/^(?:\(?ohne betreff\)?|no subject)$/iu.test(subject)||new Set([...sender.matchAll(address)].map(m=>m[0].toLowerCase())).size!==1)return null;
 const lines=currentMailText(mail.text).slice(0,18);
 const boundary=lines.findIndex(l=>quoteHeader.test(l));
 const clauses=lines.slice(0,boundary<0?lines.length:boundary).flatMap(l=>l.split(/(?<=[.!?])(?<!\d\.)\s+(?=\p{Lu})/u)).map(s=>s.replace(/\s+/gu,' ').trim()).filter(s=>s&&s.length<=480);
 const actions=[];
 for(const [index,clause] of clauses.entries()){
  if(clause.endsWith('?')||forbidden.test(clause)||/^\s*["'«“>]/u.test(clause))continue;
  if(/^(?:falls|wenn|sofern|nur wenn|vorausgesetzt|unter der bedingung)\b/iu.test(clauses[index+1]??''))continue;
  if(/[,;]\s*(?:der|die|das|welch\p{L}*|weil|da|nachdem|wobei|bevor|damit)\b/iu.test(clause))continue;
  const action=requestedAction(clause),due=exactDeadline(clause,received);
  if(action&&due)actions.push({...action,due,evidence:clause});
 }
 const unique=actions.filter((a,i)=>actions.findIndex(b=>b.kind===a.kind&&b.label===a.label&&b.due===a.due&&b.evidence===a.evidence)===i&&!actions.some(b=>b.kind===a.kind&&b.label===a.label&&b.due!==a.due)).slice(0,4);
 return unique.length?{sender,subject,receivedAt:received.toISOString(),actions:unique}:null;
}
export async function recordMailActions(service,{owner,provider,fingerprint,mail}){
 if(provider!=='microsoft')return;
 const parsed=inspectMailActions(mail);
 if(!parsed)return;
 const actions=await Promise.all(parsed.actions.map(async a=>({...a,key:await hash([a.kind,a.label,a.due,a.evidence].join('\u0000'))})));
 const result=await service.rpc('lifecase_store_mail_actions',{p_owner:owner,p_provider:provider,p_fingerprint:fingerprint,p_received_at:parsed.receivedAt,p_sender:parsed.sender,p_subject:parsed.subject,p_actions:actions});
 if(result.error&&!['PGRST202','42883'].includes(result.error.code))throw new Error('LifeCase action review storage unavailable');
}

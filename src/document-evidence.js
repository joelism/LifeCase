import { dossierEntries } from './assistant-dossiers.js';
import { filesFor, isActive, linksOf, nameOf, sectionOf, value } from './model.js';

export const evidenceLimit = 10 * 1024 * 1024;
const stop = new Set('was wann wie welche welcher welches wer wo muss soll noch ich wir sie die der das mit für von zum zur zum gibt hat sind eine einen einem ein den dem und oder im in am an bis über dossier fall unterlagen dokument dokumente bitte sag zeigt finde steht kann man mir mich ist sollte wird werden wurden wurde habt mussste viel bezug betreff betreffend'.split(' '));
const concepts = [
  [/einreich|nachreich|abgabe|vorleg|mitbring|einsend|zusend|abschick|benotig|erforder|unterlag|dokument/i, /einreich|nachreich|vorleg|mitbring|zustell|abschick|unterschreib|einzusend|beizulegen|einsend|erforder|benotig|notwendig|fehlend|unterlagen sind|send[^ ]* .*\bein|reich[^ ]* .*\bein|einzureichen|anzuhang/],
  [/frist|termin|wann|bis wann|datum|fallig/i, /frist|spatestens|innert|innerhalb|termin|f[aä]llig|\bbis\s+(?:am\s+)?\d|[0-3]?\d\.[01]?\d\.\d{2,4}/],
  [/kost|preis|gebuhr|betrag|bezahl/i, /chf|preis|betrag|gebuhr|kost|bezahl|zahlbar/],
  [/kontakt|an wen|adresse|wohin/i, /kontakt|zustandig|adresse|telefon|email|e-mail|\b\S+@\S+/],
  [/vereinbar|beschloss|nachsten schritt|auflage/i, /vereinbar|beschloss|auflage|nachste schritt|verpflicht|aufgabe/],
];
const folded = input => String(input ?? '').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
const compact = input => String(input ?? '').replace(/\s+/gu,' ').trim();
const tokens = input => [...new Set(folded(input).split(/[^\p{L}\p{N}]+/u).filter(x=>x.length>2&&!stop.has(x)))];
const allowedNoteSections = new Set(['Fälle','Chronik','Gespräche','Beweismittel','Kalender','Vorbereitung']);
const noteFields = ['notes','facts','content','summary','description','decisions','protocol','goal','goals','issues','agenda','questions','agreements','nextSteps','assessment'];

export function sourceForDossier(rows, files, dossier) {
  if (!dossier || !isActive(dossier) || sectionOf(dossier) !== 'Fälle') return [];
  const direct = dossierEntries(rows,dossier.id);
  const included = new Set([dossier.id, ...direct.map(row=>row.id)]);
  // Docs directly attached to a already linked record are eligible; never follow links into another dossier.
  for (const r of direct) for (const id of linksOf(r)) {
    if (rows.some(row=>row.id===id && isActive(row) && sectionOf(row)==='Beweismittel')) included.add(id);
  }
  return evidenceSources(rows,files,included);
}

export function evidenceSources(rows, files, ids) {
  const sources = [];
  const selected = rows.filter(row=>ids.has(row.id) && isActive(row));
  for (const row of selected) {
    const title = nameOf(row);
    const values = allowedNoteSections.has(sectionOf(row)) ?
      noteFields.map(key=>value(row,key)).filter(item=>typeof item==='string'&&item.trim()) : [];
    if (values.length) sources.push({id:'note:'+row.id,recordId:row.id,label:title+' (LifeCase-Notiz)',text:values.join('\n')});
    for (const f of filesFor(row,files)) {
      if (!f.uploaded_at) continue;
      const legacy=f.id==='legacy';
      const sniffPdf=legacy && !String(row.fields.Dateiname ?? '').trim();
      if (!sniffPdf && !canReadEvidence(f.mime_type, f.original_name)) continue;
      sources.push({id:legacy ? 'legacy:'+row.id : 'file:'+f.id,recordId:row.id,
        label:sniffPdf ? title+' (Originaldatei)' : f.original_name || title,file:f,sniffPdf});
    }
  }
  return sources;
}

export function canReadEvidence(mime, name) {
  return mime==='application/pdf' || /^image\/(?:png|jpeg|webp|bmp|gif|tiff)$/i.test(mime??'') ||
    /^(?:text\/plain|text\/markdown)$/i.test(mime??'') ||
    (!mime || mime==='application/octet-stream') && /\.(?:pdf|txt|md|png|jpe?g|webp|bmp|gif|tiff?)$/i.test(name??'');
}

// Generic intent words can help rank an excerpt, but cannot establish its subject.
const intentWord = /^(?:einreich\w*|einzureich\w*|nachreich\w*|abgab\w*|vorleg\w*|mitbring\w*|einsend\w*|zusend\w*|abschick\w*|benotig\w*|erforder\w*|frist\w*|termin\w*|datum|fallig\w*|spatestens|kost\w*|preis\w*|gebuhr\w*|betrag|bezahl\w*|zahl\w*|kontakt|adresse|zustandig\w*|vereinbar\w*)$/;
const subjectWords = input => tokens(input).filter(x=>!intentWord.test(x));
const sameWord = (a,b) => a===b || (a.length>=5 && b.length>=5 &&
  a.replace(/(?:en|e|s)$/,'')===b.replace(/(?:en|e|s)$/,''));
const includesWords = (words, text) => {
  const haystack=tokens(text);
  return words.every(word=>haystack.some(token=>sameWord(token,word)));
};
const retracted = /\b(?:aufgehoben|zuruckgezogen|storniert|entfallt|hinfallig|gegenstandslos|(?:muss|braucht) nicht mehr|gilt nicht mehr)\b/;
const deadline = concepts[1][1];
const dateKeys = text => [...text.matchAll(/\b(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})(?!\d)/g)]
  .map(([,d,m,y])=>[Number(d),Number(m),Number(y)+(y.length===2?2000:0)].join('.'));

export function analyzeEvidence(sources, request, limit = 6) {
  const q=folded(request);
  const asked=subjectWords(q);
  const relevantConcepts=concepts.filter(([check])=>check.test(q)).map(([,extract])=>extract);
  if (!asked.length&&!relevantConcepts.length) return {matches:[],notice:null};
  const passages=[];
  const seen=new Set();
  for (const source of sources) {
    for (const {page,text} of source.pages ?? [{text:source.text}]) {
      const original=String(text??'').replace(/\r/g,'');
      const lines=original.split(/\n{2,}|(?<=[!?])\s+|(?<=\p{L}\.)\s+(?=\p{Lu})/gu);
      for (const group of lines) {
        const normalized=compact(group);
        const parts=normalized.length>850 ? normalized.match(/(?:\S+\s*){1,70}/gu)??[] : [normalized];
        for (const quote of parts) {
          if (quote.trim().length<9) continue;
          const t=folded(quote);
          const named=includesWords(asked,t);
          const intentScore=relevantConcepts.reduce((n,rx)=>n+(rx.test(t)?5:0),0);
          const key=[source.id,page,quote.trim()].join('|');
          if (seen.has(key)) continue;
          seen.add(key);
          passages.push({source,page,quote:quote.trim(),score:intentScore+asked.length*2,
            named, matches:named && (relevantConcepts.length ? intentScore>0 : asked.length>0),
            retracted:retracted.test(t), dates:dateKeys(t), isDeadline:deadline.test(t), t});
        }
      }
    }
  }
  const ranked=passages.filter(p=>p.matches).sort((a,b)=>b.score-a.score);
  let notice=null;
  const priority=new Set();
  const concernsDeadline=relevantConcepts.includes(deadline) || relevantConcepts.includes(concepts[0][1]);
  if (concernsDeadline) {
    const commonSubject=(a,b)=>asked.length ? a.named && b.named :
      subjectWords(a.t).some(word=>word.length>=5 && includesWords([word],b.t));
    for (const item of ranked) {
      if (item.retracted && (item.isDeadline || relevantConcepts.includes(concepts[0][1]))) {
        notice='withdrawal';
        priority.add(item);
      }
      if (item.retracted || !item.isDeadline || !item.dates.length) continue;
      for (const other of passages) {
        if (item===other || !other.isDeadline) continue;
        const sameDate=item.dates.some(date=>other.dates.includes(date));
        // A specifically linked correction may say only "Die Frist vom ... ist aufgehoben".
        const explicitReference=other.retracted && sameDate && /\bfrist\b/.test(other.t) &&
          !/\b(?:fur|betreffend)\b/.test(other.t);
        const shared=commonSubject(item,other);
        if (other.retracted && (shared || explicitReference)) {
          notice='withdrawal';
          priority.add(other);
          priority.add(item);
        } else if (!other.retracted && other.matches && shared && other.dates.length && !sameDate) {
          notice??='conflict';
          priority.add(other);
          priority.add(item);
        }
      }
    }
  }
  // Retractions and their related original passages precede any unrelated high scores.
  const matches=[...new Set([...priority,...ranked])].slice(0,limit)
    .map(({source,page,quote,score})=>({source,page,quote,score}));
  return {matches,notice};
}

export function matchEvidence(sources, request, limit = 6) {
  return analyzeEvidence(sources,request,limit).matches;
}

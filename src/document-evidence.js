import { dossierEntries } from './assistant-dossiers.js';
import { isActive, linksOf, nameOf, sectionOf, value } from './model.js';

export const evidenceLimit = 10 * 1024 * 1024;
const stop = new Set('was wann wie welche welcher welches wer wo muss soll noch ich wir sie die der das mit für von zum zur zum gibt hat sind eine einen einem ein den dem und oder im in am an bis über dossier fall unterlagen dokument dokumente bitte sag zeigt'.split(' '));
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
    if (rows.some(row=>row.id===id && isActive(row) && ['Beweismittel','Arztzeugnisse','Rezepte'].includes(sectionOf(row)))) included.add(id);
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
    for (const f of files.filter(file=>file.record_id===row.id&&file.uploaded_at)) {
      if (!canReadEvidence(f.mime_type, f.original_name)) continue;
      sources.push({id:'file:'+f.id,recordId:row.id,label:f.original_name || title,file:f});
    }
  }
  return sources;
}

export function canReadEvidence(mime, name) {
  return mime==='application/pdf' || /^image\/(?:png|jpeg|webp|bmp|gif|tiff)$/i.test(mime??'') ||
    /^(?:text\/plain|text\/markdown)$/i.test(mime??'') ||
    (!mime || mime==='application/octet-stream') && /\.(?:pdf|txt|md|png|jpe?g|webp|bmp|gif|tiff?)$/i.test(name??'');
}

export function matchEvidence(sources, request, limit = 6) {
  const q = folded(request);
  const asked=tokens(q);
  const relevantConcepts=concepts.filter(([check])=>check.test(q)).map(([,extract])=>extract);
  if (!asked.length&&!relevantConcepts.length) return [];
  const result=[];
  for (const source of sources) {
    const snippets = source.pages ?? [{text:source.text}];
    for (const {page,text} of snippets) {
      const original = String(text??'').replace(/\r/g,'');
      const lines = original.split(/\n{2,}|(?<=[!?])\s+|(?<=\p{L}\.)\s+(?=\p{Lu})/gu);
      for (const group of lines) {
        const normalized=compact(group);
        const parts=normalized.length>850 ? normalized.match(/(?:\S+\s*){1,70}/gu)??[] : [normalized];
        for (const quote of parts) {
          if (quote.trim().length<9) continue;
          const t=folded(quote);
          const score=relevantConcepts.reduce((n,rx)=>n+(rx.test(t)?5:0),0) +
            asked.reduce((n,word)=>n+(t.includes(word)?2:0),0);
          if (score>=4 || (asked.length===1 && score>=2)) result.push({source,page,quote:quote.trim(),score});
        }
      }
    }
  }
  const seen = new Set();
  return result.sort((a,b)=>b.score-a.score).filter(item=>{
    const key=[item.source.id,item.page,item.quote].join('|');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0,limit);
}

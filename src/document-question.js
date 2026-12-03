import { db, downloadBlob, downloadOriginal, get, userError } from './backend.js';
import { connection } from './connections-api.js';
import { errorAt, openDialog } from './editor.js';
import { BUCKET, sha256 } from './model.js';
import { button, esc } from './ui.js';
import { canReadEvidence, evidenceLimit, analyzeEvidence } from './document-evidence.js';

export function driveEvidence(file) {
  if (!file?.id || file.folder || !canReadEvidence(file.mime,file.name)) return null;
  return { id:'drive:'+file.id, label:file.name, drive:file };
}

export function localEvidence(file) {
  if (!file?.size || !canReadEvidence(file.type,file.name)) return null;
  return {id:'local-file',label:file.name,local:file};
}
const sourceSize = source => Number(source.file?.size_bytes ?? source.drive?.size ?? source.local?.size ?? 0);
const available = source => sourceSize(source) <= evidenceLimit && (!source.drive || source.drive.canDownload);
const driveUrl = id => /^[A-Za-z0-9_-]{1,180}$/.test(id ?? '') ? 'https://drive.google.com/open?id='+encodeURIComponent(id) : '';

async function selectedTexts(source) {
  if (source.text) return { ...source };
  if (!available(source)) throw userError('Diese Quelle ist für die Analyse zu gross oder nicht herunterladbar.');
  const f=source.file;
  const mime=f ? f.mime_type : (source.drive?.mime ?? source.local?.type);
  const blob = source.local ?? (f ? get(await db.storage.from(BUCKET).download(f.path)) :
    await connection('drive-file',{provider:'drive',id:source.drive.id},true));
  if (blob.size > evidenceLimit) throw userError('Diese Quelle ist grösser als 10 MB.');
  if (f?.sha256 && await sha256(blob) !== f.sha256) throw userError('Die Datei stimmt nicht mit der gespeicherten Prüfsumme überein.');
  const label=source.label;
  // A legacy original may have neither a name nor a MIME type. Inspect only
  // the selected, integrity-checked file; do not treat unknown binary as text.
  if (source.sniffPdf && await blob.slice(0,5).text() !== '%PDF-') {
    throw userError('Die Originaldatei hat kein erkennbares PDF-Format.');
  }
  if (source.sniffPdf || mime==='application/pdf' || /\.pdf$/i.test(label)) {
    const { pdfEvidence }=await import('./document-pdf.js');
    const result=await pdfEvidence(blob);
    return { ...source, ...result };
  }
  if (mime?.startsWith('image/') || /\.(?:png|jpe?g|webp|bmp|gif|tiff?)$/i.test(label)) {
    const { readPhoto }=await import('./ocr.js');
    const {text}=await readPhoto(new File([blob],label,{type:mime}),false,()=>{});
    return { ...source, text:text.slice(0,42000) };
  }
  return { ...source, text:(await blob.text()).slice(0,42000) };
}

function coverageNotes(sources) {
  const notes=sources.flatMap(({ label, coverage })=>{
    if (!coverage) return [];
    const {inspected,total,emptyPages,truncatedPages,failedPages}=coverage;
    const pageLabel=pages=>[pages.length===1?'Seite':'Seiten',pages.join(', ')].join(' ');
    const details=[
      emptyPages.length && 'Ohne auslesbaren Text: '+pageLabel(emptyPages)+'.',
      truncatedPages.length && 'Text nur teilweise durchsucht: '+pageLabel(truncatedPages)+'.',
      failedPages.length && 'Nicht lesbar: '+pageLabel(failedPages)+'.',
      inspected<total && 'Nur die ersten '+inspected+' von '+total+' Seiten geprüft.',
    ].filter(Boolean);
    return details.length ? ['<li><strong>'+esc(label)+'</strong>: '+esc(details.join(' '))+'</li>'] : [];
  });
  return notes.length ? '<div class="hint"><p><strong>Nicht vollständig durchsuchte PDFs</strong></p><ul>'+notes.join('')+'</ul>'+
    (sources.some(item=>item.coverage?.emptyPages.length) ?
      '<p>Bei Bildseiten kannst du die betreffende Seite einzeln als Bild scannen.</p>' : '')+'</div>' : '';
}

export function openDocumentQuestion(ctx, sources, { question = '', scope = '' } = {}) {
  if (!sources.length) { ctx.notify('Es gibt keine lesbaren verknüpften Quellen. Wähle in LifeCase oder Google Drive ein Dokument.'); return; }
  const listed=sources.filter(Boolean).slice(0,40);
  const byId = new Map(listed.map(source=>[source.id,source]));
  const checkboxes=listed.map(source=>'<label class="check"><input name="source" type="checkbox" value="'+esc(source.id)+'"'+
    (!available(source) ? ' disabled' : listed.length===1?' checked':'')+'> '+esc(source.label)+
    (!available(source)?' (nicht verfügbar oder über 10 MB)':'')+'</label>').join('');
  const form=openDialog('Frage zu Unterlagen', '<div class="document-evidence-form">'+(scope?'<p class="document-eyebrow">'+esc(scope)+'</p>':'')+
    '<label class="input-wrap wide">Deine Frage<textarea name="question" rows="3" maxlength="600" required>'+esc(question.slice(0,600))+'</textarea></label>'+
    '<fieldset><legend>Quellen auswählen</legend>'+checkboxes+'</fieldset>'+
    '<details><summary>Was wird gelesen?</summary><p class="hint">Nur die ausgewählten Quellen, maximal fünf. Fotos werden lokal auf deinem Gerät gelesen. Bei PDFs prüft LifeCase vorhandenen Text auf bis zu 25 Seiten. Eine ältere Originaldatei ohne Dateinamen wird nur als PDF geprüft.</p></details>'+
    (sources.length>listed.length?'<p class="hint">Hier erscheinen die ersten 40 Quellen. Öffne für weitere Dateien den betreffenden Eintrag.</p>':'')+
    '<p class="form-error" role="alert" hidden></p></div><div data-evidence-result aria-live="polite"></div>',
    button('Schliessen','close')+'<button type="submit" class="button primary">Quellen prüfen</button>',true).querySelector('form');

  async function run(picked,question,result) {
    const loaded=[];
    const unavailable=[];
    const epoch=ctx.epoch();
    for(const source of picked) {
      if (ctx.epoch()!==epoch || !form.isConnected) return;
      try {
        const item=await selectedTexts(source);
        if (item.text?.trim() || Array.isArray(item.pages)) loaded.push(item);
        else unavailable.push(source.label);
      } catch {
        unavailable.push(source.label);
      }
    }
    if (ctx.epoch()!==epoch || !form.isConnected) return;
    const {matches,notice}=analyzeEvidence(loaded,question);
    const summary=notice==='withdrawal' ?
      'Eine Quelle nennt eine mögliche Aufhebung. Aus diesen Belegen allein kann ich keine gültige Frist bestätigen.' :
      notice==='conflict' ? 'Die Quellen nennen unterschiedliche Daten. Welche Frist gilt, ist nicht eindeutig.' :
      'Passende Stellen aus den geprüften Quellen:';
    result.innerHTML='<div class="document-evidence-hits">'+ (matches.length?
      '<p><strong>'+esc(summary)+'</strong></p>'+matches.map(item=>{
        const url=item.source.drive && driveUrl(item.source.drive.id);
        return '<article><p><strong>'+esc(item.source.label+(item.page?' · Seite '+item.page:''))+'</strong></p>'+
          '<blockquote class="mail-content">«'+esc(item.quote)+'»</blockquote>'+
          (item.source.file?button('Originaldatei laden','evidence-file',item.source.id,'download'):
            item.source.recordId?button('Quelle öffnen','open',item.source.recordId,'file'):
            url?'<a class="button" target="_blank" rel="noopener noreferrer" href="'+esc(url)+'">In Google Drive öffnen</a>':
            item.source.local?'<button type="button" class="button" data-evidence-local>Datei öffnen</button>':'')+
          '</article>';
      }).join(''):
      (loaded.some(item=>item.text?.trim() || item.pages?.length) ?
        '<p>Im durchsuchten Text habe ich keine passende Belegstelle gefunden. Stelle eine konkretere Frage oder wähle eine weitere Quelle.</p>' :
        '<p>Aus den ausgewählten Quellen konnte ich keinen Text für deine Frage lesen.</p>'))+
      coverageNotes(loaded)+
      (unavailable.length?'<p class="hint">Nicht lesbar: '+esc(unavailable.join(', '))+'.</p>':'')+'</div>';
  }

  form.addEventListener('click',async event=>{
    const control=event.target.closest('[data-evidence-file]');
    if (control) {
      const file=byId.get(control.dataset.evidenceFile)?.file;
      if (!file || control.disabled) return;
      control.disabled=true;
      try { await downloadOriginal(file); }
      catch { if(form.isConnected) ctx.notify('Die zitierte Originaldatei konnte nicht geladen werden.'); }
      finally { if(control.isConnected) control.disabled=false; }
      return;
    }
    if (!event.target.closest('[data-evidence-local]')) return;
    const source=listed.find(item=>item.local);
    if(source) downloadBlob(source.local,source.label);
  });
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    const control=event.submitter;
    const out=form.querySelector('[data-evidence-result]');
    const formData=new FormData(form);
    const asked=String(formData.get('question')??'').trim().slice(0,600);
    const picked=[...new Set(formData.getAll('source'))].map(id=>byId.get(id)).filter(source=>source&&available(source));
    if (!asked || !picked.length || picked.length>5) {
      errorAt(form,userError('Gib eine Frage ein und wähle ein bis fünf verfügbare Quellen.'));
      return;
    }
    form.querySelector('.form-error').hidden=true;
    control.disabled=true;
    out.textContent='Gewählte Quellen werden gelesen …';
    try { await run(picked,asked,out); }
    finally { if(form.isConnected) control.disabled=false; }
  });
}

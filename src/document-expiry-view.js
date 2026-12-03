import { editRecord, openDialog } from './editor.js';
import { monthBefore, showDate } from './model.js';
import { button, esc } from './ui.js';

export function reviewDocumentExpiry(expiry, { file, ctx, other, hasOther = false, afterSave }) {
  const title = expiry.section === 'Arztzeugnisse' ? 'Arztzeugnis' : 'Rezept';
  const evidence = expiry.evidence.map(hit => (hit.page ? 'Seite ' + hit.page + ': ' : '') + hit.evidence);
  const body = '<p>' + (expiry.date ? 'Im Dokument steht ein Gültigkeitsende am <strong>' +
    esc(showDate(expiry.date)) + '</strong>. Die Erinnerung beginnt am ' + esc(showDate(monthBefore(expiry.date))) + '.' :
    'Das Ablaufdatum ist nicht eindeutig. Bitte prüfe es im Original und trage es selbst ein.') + '</p>' +
    (expiry.incomplete ? '<p class="hint">Ein Teil des PDFs konnte nicht gelesen werden.</p>' : '') +
    evidence.map(line => '<blockquote class="mail-content">' + esc(line) + '</blockquote>').join('') +
    '<div class="actions">' + (expiry.section ? button(title + ' prüfen', 'expiry-capture', expiry.section, 'check', 'primary') :
      button('Als Arztzeugnis erfassen', 'expiry-capture', 'Arztzeugnisse', 'badge') +
      button('Als Rezept erfassen', 'expiry-capture', 'Rezepte', 'file')) + '</div>';
  const dialog = openDialog('Gültigkeitsende im Dokument', body, button(hasOther ? 'Termine und Fristen prüfen' : 'Dokument anders ablegen', 'expiry-other') + button('Abbrechen', 'close'));
  const panel = dialog.querySelector('.dialog-body');
  panel.addEventListener('click', event => {
    const section = event.target.closest('[data-expiry-capture]')?.dataset.expiryCapture;
    if (!['Arztzeugnisse','Rezepte'].includes(section)) return;
    editRecord(section, null, ctx, {
      title: section === 'Arztzeugnisse' ? 'Arztzeugnis' : 'Rezept', validFrom: '', validUntil: expiry.date,
      notes: evidence.join('\n\n'),
    }, { originals: file ? [file] : [], afterSave });
  });
  dialog.querySelector('[data-expiry-other]').addEventListener('click',other);
}

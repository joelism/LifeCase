import { documentExpiry, selectedPdfText } from './document-expiry.js';
import { reviewDocumentExpiry } from './document-expiry-view.js';
import { connection } from './connections-api.js';
import { message, saveImportedMail, storeImportedOriginal, userError } from './backend.js';
import { editRecord, errorAt, openDialog, openRecord } from './editor.js';
import { icon } from './icons.js';
import { driveEvidence, localEvidence, openDocumentQuestion } from './document-question.js';
import { isActive, nameOf, sectionOf, sha256, showDate, today } from './model.js';
import { button, empty, esc, options, tag } from './ui.js';
import { heading, panel } from './views.js';

const initial = () => ({ stack: [], rows: [], query: '', scope: 'folder', next: '', loading: false, loaded: false, error: '' });
const filenameKey = name => String(name ?? '').normalize('NFKC').toLocaleLowerCase('de-CH');
const acceptedSections = ['Fälle','Arztzeugnisse','Rezepte','Beweismittel','Gesundheit'];

export function makeDrive(ctx, accounts, updateAccounts) {
  const state = initial();
  let sequence = 0;
  let chosenFile = null;
  function reset() { ++sequence; chosenFile=null; Object.assign(state, initial()); }
  function update() { if (ctx.view() === 'Google Drive') ctx.render(); }
  async function load(append = false) {
    if (!accounts()?.drive?.connected) return;
    const serial = ++sequence;
    state.loading = true;
    state.error = '';
    update();
    try {
      const wholeDrive = state.scope === 'drive' && !!state.query;
      const response = await connection('drive-list', { provider: 'drive', folder: wholeDrive ? '' : state.stack.at(-1)?.id || '',
        query: wholeDrive ? state.query : '', cursor: append ? state.next : '' });
      if (serial !== sequence) return;
      state.rows = append ? [...state.rows, ...response.rows.filter(row => !state.rows.some(original => original.id === row.id))] : response.rows;
      state.next = response.next;
    } catch (error) {
      if (serial === sequence) state.error = message(error);
    } finally {
      if (serial === sequence) {
        state.loading = false;
        state.loaded = true;
        update();
      }
    }
  }
  function activate() { if (ctx.view() === 'Google Drive' && !state.loaded && !state.loading) load(); }
  const localPicker = (compact = false) => '<section class="panel document-file-card' + (compact ? ' document-file-card-compact' : '') + '">' +
    '<div class="document-file-intro"><span class="tile-icon">' + icon('file',20) + '</span><div><span class="document-eyebrow">Einzelne Datei</span><h2>Vom Gerät auswählen</h2>' +
    '<p>Öffne ein PDF, Bild oder eine Textdatei. Auf dem iPhone kannst du in «Dateien» auch Google Drive wählen.</p></div></div>' +
    '<form class="document-file-form" id="drive-local"><label class="input-wrap wide">Datei über «Dateien» wählen' +
    '<input name="file" type="file" accept="application/pdf,image/png,image/jpeg,image/webp,image/bmp,image/gif,image/tiff,text/plain,text/markdown" required></label>' +
    '<button class="button ' + (compact ? '' : 'primary') + '" type="submit">Datei öffnen</button></form></section>';
  function view() {
    const info = accounts()?.drive;
    const title = heading('Google Drive');
    const loading = !accounts();
    const stateText = info?.connected ? 'Verbunden' : info?.available ? 'Nicht verbunden' : loading ? 'Status wird geladen' : 'Nicht eingerichtet';
    const card = '<section class="panel document-drive-connection"><div class="document-file-intro"><span class="tile-icon">' + icon('folder',20) +
      '</span><div><span class="document-eyebrow">Direkte Verbindung</span><h2>Google Drive durchsuchen</h2>' +
      '<p>' + (info?.connected ? 'LifeCase durchsucht Dateinamen. Dateiinhalt wird erst gelesen, wenn du eine Datei zum Prüfen oder Importieren auswählst.' :
        info?.available ? 'Verbinde Google, um Google-Dokumente, PDFs und Bilder direkt auszuwählen.' :
        loading ? 'LifeCase prüft, ob Google Drive verbunden werden kann.' :
        'Die direkte Verbindung ist noch nicht eingerichtet. Du kannst stattdessen einzelne Dateien öffnen.') +
      '</p></div></div><div class="document-drive-actions">' + tag(stateText, info?.connected ? 'positive' : '') +
      (info?.connected ? button('Drive trennen','drive-disconnect','','close') : info?.available ?
        button('Mit Google verbinden','connect','drive','link','primary') : '') + '</div></section>';
    if (!info?.connected) return title + '<div class="document-page document-drive-page">' + card + localPicker() + '</div>';
    const localFilter = state.scope === 'folder' && state.query;
    const visible = localFilter ? state.rows.filter(file => filenameKey(file.name).includes(filenameKey(state.query))) : state.rows;
    const files = visible.map(file => '<button type="button" class="row drive-row" data-drive-open="' + esc(file.id) + '">' +
      '<span class="tile-icon">' + icon(file.folder ? 'folder' : 'file', 18) + '</span><span class="row-info"><span class="row-title">' +
      esc(file.name) + '</span><span class="row-sub">' + esc(file.folder ? 'Ordner' : [showDate(file.date), file.size ? new Intl.NumberFormat('de-CH', { maximumFractionDigits: 1 }).format(file.size / 1024 / 1024) + ' MB' : ''].filter(Boolean).join(' · ')) +
      '</span></span>' + icon('right', 16) + '</button>').join('');
    const crumbs = state.stack.length ? state.stack.map(item => item.name).join(' / ') : 'Meine Ablage';
    return title + '<div class="document-page document-drive-page">' + card + '<section class="panel document-drive-browser">' +
      '<form class="document-drive-search" id="drive-search"><label class="input-wrap wide">Dateiname suchen<input name="query" type="search" maxlength="160" value="' +
      esc(state.query) + '" placeholder="z. B. Arztzeugnis"></label><label class="input-wrap">Suchbereich<select name="scope">' +
      options([['folder','Im aktuellen Ordner (Teil des Namens)'],['drive','In ganz Drive (Namensanfang)']],state.scope) +
      '</select></label><button class="button primary" type="submit">' + icon('search',17) + 'Suchen</button></form>' +
      (state.error ? '<p class="banner" role="alert">' + esc(state.error) + '</p>' : '') +
      '<div class="panel-head document-drive-folder"><h3>' + esc(state.query ?
        (state.scope === 'drive' ? 'Suchergebnisse in ganz Drive' : 'Treffer in «' + crumbs + '»') : crumbs) + '</h3>' +
      (state.loading ? tag('Lädt …') : state.stack.length || state.query ? button('Zurück','drive-up','','left') : '') +
      '</div><div aria-busy="' + state.loading + '">' + (files || empty('folder',state.loading ? 'Dateien werden geladen …' :
        state.query ? (state.next ? 'Noch kein Treffer unter den geladenen Dateien' : 'Keine passenden Dateinamen gefunden') :
          'Keine Google-Dokumente, Bilder oder PDFs')) + '</div>' +
      (state.next && !state.loading ? '<div class="mail-more">' +
        button(localFilter ? 'Weitere Dateien im Ordner prüfen' : 'Mehr laden','drive-more','','plus') + '</div>' : '') + '</section>' + localPicker(true) + '</div>';
  }
  function fileActions(file) {
    if (!file || file.folder) return;
    chosenFile = file;
    const source = file.local ? localEvidence(file.local) : driveEvidence(file);
    openDialog(file.local ? 'Ausgewählte Datei' : 'Google-Drive-Datei', '<p class="mail-content">'+esc(file.name)+'</p><div class="actions">'+
      button('In LifeCase ablegen','drive-import-selected',file.id,'download')+
      ((file.mime === 'application/pdf' || /\.pdf$/i.test(file.name) || file.nativeDoc) && file.canDownload &&
        file.size <= 10 * 1024 * 1024 ? button('Ablaufdatum prüfen','drive-expiry',file.id,'calendar') : '') +
      (source ? button('Frage zum Dokument','drive-question',file.id,'search','primary') : '')+
      '</div>',button('Schliessen','close'));
  }
  function importFile(file) {
    if (!file.canDownload || file.size > 20 * 1024 * 1024) {
      ctx.notify(file.canDownload ? 'Diese Datei ist grösser als 20 MB.' : 'Google Drive erlaubt den Download dieser Datei nicht.');
      return;
    }
    const candidates = ctx.rows().filter(row => isActive(row) && acceptedSections.includes(sectionOf(row))).sort((a,b) => nameOf(a).localeCompare(nameOf(b), 'de-CH'));
    const form = openDialog('Aus Google Drive ablegen', '<p class="mail-content">' + esc(file.name) + '</p><label class="input-wrap">Ziel in LifeCase<select name="target">' +
      options([['', 'Neues Dokument'], ...candidates.map(row => [row.id, sectionOf(row) + ' · ' + nameOf(row)])], '') +
      '</select></label><p class="form-error" hidden role="alert"></p>', button('Abbrechen', 'close') +
      '<button type="submit" class="button primary">' + icon('download', 17) + 'Importieren</button>', true).querySelector('form');
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const control = event.submitter;
      control.disabled = true;
      const epoch = ctx.epoch();
      try {
        const chosen = form.elements.target.value;
        const existing = chosen ? candidates.find(row => row.id === chosen) : null;
        const blob = file.local ?? await connection('drive-file', { provider: 'drive', id: file.id }, true);
        if (epoch !== ctx.epoch()) return;
        const rawName = file.nativeDoc && !/\.pdf$/i.test(file.name) ? file.name + '.pdf' : file.name;
        const safeName = rawName.replace(/[\u0000-\u001f/\\]/g, '_').slice(0, 220) || 'Drive-Datei';
        const original = new File([blob], safeName, { type: file.mime });
        const fingerprint = await sha256(new Blob([file.id + ':' + await sha256(original)]));
        if (epoch !== ctx.epoch()) return;
        const row = existing ?? await saveImportedMail({ title: safeName, source: file.local ? 'Dateiauswahl' : file.nativeDoc ? 'Google Docs · PDF-Kopie' : 'Google Drive', date: today(), kind: file.mime === 'application/pdf' ? 'PDF' : file.mime?.startsWith('image/') ? 'Foto' : 'Dokument',
          externalKey: (file.local ? 'selected-file:' : 'drive:') + fingerprint });
        if (epoch !== ctx.epoch()) return;
        const saved = await storeImportedOriginal(row, original);
        if (epoch !== ctx.epoch()) return;
        ctx.addFile(saved);
        ctx.addRecord(row);
        ctx.notify(file.local ? 'Original in LifeCase abgelegt.' : file.nativeDoc ? 'PDF-Kopie aus Google Docs abgelegt.' : 'Original aus Google Drive abgelegt.');
        if (!form.isConnected) return;
        if (existing) openRecord(row.id, ctx);
        else openDialog('Dokument abgelegt', '<p>' + esc(nameOf(row)) + '</p><div class="actions">' +
          button('Dokument öffnen','open',row.id,'file') + button('Arztzeugnis erfassen','drive-certificate',row.id,'plus') +
          button('Rezept erfassen','drive-prescription',row.id,'plus') + '</div>', button('Schliessen','close'));
      } catch (error) { if (epoch === ctx.epoch()) errorAt(form, error); }
      finally { control.disabled = false; }
    });
  }
  async function click(data) {
    if ('driveOpen' in data) {
      const selected = state.rows.find(row => row.id === data.driveOpen);
      if (!selected) return;
      if (selected.folder) { state.stack.push(selected); state.rows = []; state.next = ''; state.query = ''; state.scope = 'folder'; await load(); }
      else fileActions(selected);
    } else if ('driveImportSelected' in data) {
      if (chosenFile?.id===data.driveImportSelected) importFile(chosenFile);
    } else if ('driveExpiry' in data) {
      const file = chosenFile;
      if (file?.id !== data.driveExpiry || (!file.local && !accounts()?.drive?.connected)) return;
      const epoch = ctx.epoch();
      const dialog = openDialog('Ablaufdatum prüfen','<p class="hint" role="status">PDF wird gelesen …</p>', button('Abbrechen','close'));
      const panel = dialog.querySelector('.dialog-body');
      const active = () => epoch === ctx.epoch() && panel.isConnected && dialog.open;
      try {
        const blob = file.local ?? await connection('drive-file', { provider:'drive', id:file.id }, true);
        if (!active()) return;
        const {pages,coverage} = await selectedPdfText(blob);
        if (!active()) return;
        const expiry = documentExpiry(pages,{filename:file.name,coverage});
        if (!expiry) {
          panel.textContent = pages.length ? 'Kein ausdrücklich bezeichnetes Gültigkeitsende gefunden. Du kannst das Dokument ablegen und die Angaben von Hand erfassen.' :
            'Das PDF enthält keinen lesbaren Text. Fotografiere die relevante Seite oder erfasse die Angaben von Hand.';
          dialog.querySelector('.dialog-foot').insertAdjacentHTML('afterbegin', button('Dokument ablegen','drive-import-selected',file.id,'download'));
          return;
        }
        const base = file.name.replace(/[\u0000-\u001f/\\]/g,'_').slice(0,220) || 'Drive-Datei';
        const original = file.local ?? new File([blob], /\.pdf$/i.test(base) ? base : base + '.pdf', {type:'application/pdf'});
        reviewDocumentExpiry(expiry,{ file:original,ctx,other:()=>importFile(file) });
      } catch {
        if (active()) {
          panel.textContent = 'Der PDF-Text konnte nicht gelesen werden. Du kannst das Dokument ablegen und die Angaben von Hand erfassen.';
          dialog.querySelector('.dialog-foot').insertAdjacentHTML('afterbegin', button('Dokument ablegen','drive-import-selected',file.id,'download'));
        }
      }
    } else if ('driveQuestion' in data) {
      if (chosenFile?.id!==data.driveQuestion || (!chosenFile.local&&!accounts()?.drive?.connected)) return;
      const source=chosenFile.local ? localEvidence(chosenFile.local) : driveEvidence(chosenFile);
      if (source) openDocumentQuestion(ctx,[source],{scope:chosenFile.local?'Ausgewählte Datei':'Ausgewählte Datei aus Google Drive'});
    } else if ('driveUp' in data) {
      if (state.query && state.scope === 'folder') {
        state.query = '';
        update();
        return;
      }
      if (!state.query) state.stack.pop();
      state.query = '';
      state.scope = 'folder';
      state.rows = [];
      state.next = '';
      await load();
    } else if ('driveMore' in data) await load(true);
    else if ('driveDisconnect' in data) {
      const epoch = ctx.epoch();
      await connection('disconnect', { provider: 'drive' });
      if (epoch !== ctx.epoch()) return;
      reset();
      await updateAccounts();
      ctx.notify('Google Drive getrennt.');
    } else if ('driveCertificate' in data || 'drivePrescription' in data) {
      editRecord('driveCertificate' in data ? 'Arztzeugnisse' : 'Rezepte', null, ctx,
        { documentIds: [data.driveCertificate ?? data.drivePrescription] });
    }
  }
  function handle(data) {
    if (!Object.keys(data).some(name => /^drive[A-Z]/.test(name))) return false;
    click(data).catch(error => ctx.notify(message(error)));
    return true;
  }
  function submit(event) {
    if (event.target.id==='drive-local') {
      event.preventDefault();
      const picked=new FormData(event.target).get('file');
      if (!picked?.size||!localEvidence(picked)) {ctx.notify('Wähle ein lesbares PDF, Bild oder eine Textdatei.');return;}
      if(picked.size>20*1024*1024) {ctx.notify('Diese Datei ist grösser als 20 MB.');return;}
      fileActions({id:'local-file',name:picked.name,mime:picked.type,size:picked.size,canDownload:true,local:picked});
      return;
    }
    if (event.target.id !== 'drive-search') return;
    event.preventDefault();
    const data = new FormData(event.target);
    const query = String(data.get('query') ?? '').trim().slice(0,160);
    const scope = query && data.get('scope') === 'drive' ? 'drive' : 'folder';
    const reuseFolder = scope === 'folder' && state.scope === 'folder' && state.loaded && !state.error;
    state.query = query;
    state.scope = scope;
    if (reuseFolder) { update(); return; }
    state.rows = [];
    state.next = '';
    load();
  }
  return { view, activate, reset, handle, submit, importFile };
}

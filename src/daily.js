import { archive, findRecord, message, saveImportedMail, saveIntakeRecord, saveRecord, shiftRecords, storeImportedOriginal, userError } from './backend.js';
import { connection } from './connections-api.js';
import { dailyData, decideSuggestion, setDailyRules } from './daily-api.js';
import { documentExpiry, selectedPdfText } from './document-expiry.js';
import { reviewDocumentExpiry } from './document-expiry-view.js';
import { buildDecisionInbox, exactMailEvent } from './decision-inbox-model.js';
import { itemsOf } from './daily-views.js';
import { closeDialog, errorAt, openDialog, openRecord } from './editor.js';
import { icon } from './icons.js';
import { isActive, MAX_FILE, nameOf, sectionOf, sha256, shiftDate, showDate, today } from './model.js';
import { button, esc, options } from './ui.js';
import { scanDocumentDates, scanDossiers, scanPlanMode, scanShifts } from './scan-intake.js';
import { lunchLabel, shiftWorkdays } from './workday.js';

const initial = () => ({ listId: '', showDone: false, rules: null, runs: [], suggestions: [], error: '', loading: false, checking: false });
const failureBox = '<p class="form-error wide" role="alert" hidden></p>';
const submit = (title, symbol = 'check') => '<button type="submit" class="button primary">' + icon(symbol, 18) + esc(title) + '</button>';
const input = (name, label, value = '', attributes = '', type = 'text') => '<label class="input-wrap">' + esc(label) + '<input name="' +
  name + '" type="' + type + '" value="' + esc(value) + '" ' + attributes + '></label>';
const clock = /^([01]\d|2[0-3]):[0-5]\d$/;
const activePlanShifts = rows => rows.filter(row => isActive(row) && sectionOf(row) === 'Kalender' &&
  row.fields.kind === 'Schicht' && (!row.fields.status || row.fields.status === 'Offen'));
const sameShift = (row, shift) => row.fields.date === shift.date && row.fields.time === shift.time &&
  row.fields.endTime === shift.endTime && (row.fields.endDate || shift.date) === (shift.endDate || shift.date);
const shiftChoices = (rows, next) => rows.filter(row => row.fields.date === next.date).sort((a, b) =>
  String(a.fields.time).localeCompare(String(b.fields.time)) || a.id.localeCompare(b.id));
const revisionKey = rows => JSON.stringify(rows.map(row => [row.id,row.revision,row.fields.date,row.fields.time,row.fields.endTime,row.fields.endDate]));
const timeSpan = row => [row.time || 'Beginn offen', row.endTime || 'Ende offen'].join('–') +
  (row.endDate && row.endDate !== row.date ? ' (' + showDate(row.endDate) + ')' : '');
const endDateFor = shift => shift.endTime && shift.time && shift.endTime < shift.time ? shiftDate(shift.date, 1) : '';
const hasRealDate = date => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;

export function makeDaily(ctx, getAccounts) {
  const state = initial();
  let lastLoad = 0;
  let pendingLoad = null;
  let listBusy = false;
  const activeLists = () => ctx.rows().filter(row => sectionOf(row) === 'Einkaufen' && isActive(row));
  const currentList = () => activeLists().find(row => row.id === state.listId) ?? activeLists()[0];
  const refreshView = () => { if (['Terminprüfung','Übersicht','Tagesbrief'].includes(ctx.view())) ctx.render(); };
  function reset() { lastLoad = 0; pendingLoad = null; listBusy = false; Object.assign(state, initial()); }
  function load(force = false) {
    if (pendingLoad) return pendingLoad;
    if (!force && Date.now() - lastLoad < 120000) return Promise.resolve();
    const epoch = ctx.epoch();
    state.loading = true;
    pendingLoad = (async () => {
      try {
        const data = await dailyData();
        if (epoch !== ctx.epoch()) return;
        Object.assign(state, data, { error: '' });
        lastLoad = Date.now();
      } catch (error) {
        if (epoch === ctx.epoch()) state.error = message(error);
      } finally {
        if (epoch === ctx.epoch()) {
          state.loading = false;
          pendingLoad = null;
          refreshView();
        }
      }
    })();
    return pendingLoad;
  }
  async function runForm(form, action) {
    if (form.dataset.busy) return;
    const control = form.querySelector('[type="submit"]');
    form.dataset.busy = 'true';
    control.disabled = true;
    try { await action(); } catch (error) {
      if (form.querySelector('.form-error')) errorAt(form, error);
      else ctx.notify(message(error));
    } finally { control.disabled = false; delete form.dataset.busy; }
  }
  function onSubmit(form, action) {
    form.addEventListener('submit', event => {
      event.preventDefault();
      const fields = new FormData(form);
      runForm(form, () => action(fields));
    });
  }
  async function changeList(listId, change) {
    if (listBusy || !listId) return;
    const epoch = ctx.epoch();
    listBusy = true;
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const current = await findRecord(listId);
        if (epoch !== ctx.epoch()) return;
        if (!isActive(current) || sectionOf(current) !== 'Einkaufen') throw userError('Diese Einkaufsliste ist nicht mehr aktiv.');
        try {
          const updated = await saveRecord('Einkaufen', change(current), current);
          if (epoch === ctx.epoch()) ctx.addRecord(updated);
          return updated;
        } catch (error) {
          if (attempt || !error.userMessage?.includes('anderen Gerät')) throw error;
        }
      }
    } finally { if (epoch === ctx.epoch()) listBusy = false; }
  }
  function shoppingEditor(existing = null) {
    const form = openDialog(existing ? 'Einkaufsliste benennen' : 'Einkaufsliste anlegen',
      input('title', 'Name', existing ? nameOf(existing) : '', 'maxlength="80" required autofocus') + failureBox,
      button('Abbrechen', 'close') + submit('Speichern'), true).querySelector('form');
    onSubmit(form, async fields => {
      const title = String(fields.get('title') ?? '').trim();
      if (!title) throw userError('Gib der Einkaufsliste einen Namen.');
      const epoch = ctx.epoch();
      if (existing) await changeList(existing.id, row => ({ ...row.fields, title }));
      else {
        const created = await saveRecord('Einkaufen', { title, items: [] });
        if (epoch !== ctx.epoch()) return;
        state.listId = created.id;
        ctx.addRecord(created);
      }
      if (epoch === ctx.epoch()) closeDialog();
    });
  }
  function shopItemEditor(itemId) {
    const list = currentList();
    const item = itemsOf(list).find(value => value.id === itemId);
    if (!item) return;
    const form = openDialog('Artikel bearbeiten', '<div class="form-grid">' + input('name', 'Artikel', item.name, 'maxlength="120" required autofocus') +
      input('quantity', 'Menge', item.quantity, 'maxlength="40"') + failureBox + '</div>',
      button('Abbrechen', 'close') + submit('Speichern'), true).querySelector('form');
    onSubmit(form, async fields => {
      const name = String(fields.get('name') ?? '').trim();
      if (!name) throw userError('Gib einen Artikel ein.');
      const quantity = String(fields.get('quantity') ?? '').trim();
      const epoch = ctx.epoch();
      await changeList(list.id, row => ({ ...row.fields, items: itemsOf(row).map(value => value.id === itemId ? { ...value, name, quantity } : value) }));
      if (epoch === ctx.epoch()) closeDialog();
    });
  }
  async function shopAction(action, id) {
    const list = currentList();
    const knownItem = itemsOf(list).find(item => item.id === id);
    if (action === 'toggle' && knownItem?.done) state.showDone = true;
    await changeList(list?.id, row => ({ ...row.fields, items: itemsOf(row).flatMap(item => {
      if ((action === 'remove' && item.id === id) || (action === 'clear' && item.done)) return [];
      return [{ ...item, done: action === 'toggle' && item.id === id && knownItem ? !knownItem.done : item.done }];
    }) }));
  }
  async function archiveList(id, archived) {
    const epoch = ctx.epoch();
    const list = id ? ctx.rows().find(row => row.id === id) : currentList();
    if (!list || sectionOf(list) !== 'Einkaufen') return;
    const updated = await archive(list, archived);
    if (epoch !== ctx.epoch()) return;
    if (!archived) state.listId = updated.id;
    ctx.addRecord(updated);
    ctx.notify(archived ? 'Einkaufsliste archiviert.' : 'Einkaufsliste wiederhergestellt.');
  }
  async function addShopping(form, fields) {
    const name = String(fields.get('name') ?? '').trim();
    const quantity = String(fields.get('quantity') ?? '').trim();
    if (!name) throw userError('Gib einen Artikel ein.');
    const item = { id: crypto.randomUUID(), name, quantity, done: false };
    const changed = await changeList(currentList()?.id, row => {
      if (itemsOf(row).length >= 300) throw userError('Diese Liste hat bereits 300 Artikel.');
      return { ...row.fields, items: [...itemsOf(row), item] };
    });
    if (changed) document.querySelector('#shop-add-form input[name="name"]')?.focus();
    else form.elements.name.value = name;
  }
  function beginScan(mode) {
    const plan = mode === 'plan';
    const body = '<div class="form-grid"><label class="input-wrap wide">Foto aufnehmen<input name="camera" type="file" accept="image/*" capture="environment"></label>' +
      '<label class="input-wrap wide">Foto oder Screenshot auswählen<input name="image" type="file" accept="image/*"></label>' +
      (plan ? '' : '<label class="input-wrap wide">PDF aus Dateien auswählen<input name="pdf" type="file" accept="application/pdf,.pdf"></label>') +
      input('reference', 'Bezugsdatum', today(), 'required', 'date') +
      (plan ? '<label class="input-wrap">Art des Plans<select name="team"><option value="">Meine Schichten</option><option value="team">Teamplan</option></select></label>' +
        input('employee', 'Name im Teamplan', '', 'maxlength="80" placeholder="Vor- oder Nachname wie im Plan"') : '') +
      '<label class="input-wrap wide">Text einfügen<textarea name="text" rows="3" maxlength="24000" placeholder="Optional, wenn du den Text bereits hast"></textarea></label></div>' +
      '<p class="hint">Das Foto wird auf diesem Gerät gelesen. Beim Speichern wird es deinem privaten Dokumentenspeicher hinzugefügt.</p>' +
      '<p class="scan-progress hint" role="status"></p>' + failureBox;
    const form = openDialog(plan ? 'Arbeitsplan hochladen' : 'Dokument scannen', body, button('Abbrechen', 'close') +
      submit(plan ? 'Schichten erkennen und übernehmen' : 'Texterkennung starten', 'camera'), true).querySelector('form');
    onSubmit(form, async fields => {
      const camera = fields.get('camera');
      const image = fields.get('image');
      const pdf = fields.get('pdf');
      if ([camera,image,pdf].filter(item=>item?.size).length > 1) throw userError('Wähle pro Scan nur eine Datei aus.');
      const file = camera?.size ? camera : image?.size ? image : pdf?.size ? pdf : null;
      const text = String(fields.get('text') ?? '').trim();
      if (!file && !text) throw userError('Wähle eine Datei aus oder füge den Text ein.');
      if (file && file.size > MAX_FILE) throw userError('Die Datei darf höchstens 25 MB gross sein.');
      const reference = String(fields.get('reference') ?? '');
      if (!hasRealDate(reference)) throw userError('Wähle ein gültiges Bezugsdatum.');
      const team = fields.get('team') === 'team';
      const employee = String(fields.get('employee') ?? '').trim();
      if (team && !employee) throw userError('Gib den Namen ein, der im Plan bei deinen Schichten steht.');
      const epoch = ctx.epoch();
      const progress = form.querySelector('.scan-progress');
      let warned = '';
      let result = { text, lines: [] };
      let pdfText;
      if (pdf?.size && !text) {
        progress.textContent = 'PDF wird auf diesem Gerät gelesen …';
        try {
          pdfText = await selectedPdfText(pdf);
          result.text = pdfText.pages.map(page=>page.text).join('\n');
          if (!result.text.trim()) warned = 'Das PDF enthält keinen lesbaren Text. Erfasse die Angaben von Hand oder fotografiere die relevante Seite.';
        } catch {
          warned = 'Der PDF-Text konnte nicht gelesen werden. Füge den Text ein oder ergänze die Angaben von Hand.';
        }
      } else if (file && !text) {
        progress.textContent = 'Texterkennung wird geladen …';
        try {
          const { readPhoto } = await import('./ocr.js');
          result = await readPhoto(file, plan, fraction => {
            progress.textContent = 'Foto wird gelesen · ' + Math.round(fraction * 100) + ' %';
          });
        } catch {
          warned = 'Die Texterkennung konnte das Foto nicht lesen. Du kannst die Angaben von Hand ergänzen und das Original anhängen.';
        }
      }
      if (epoch !== ctx.epoch() || !form.isConnected || !form.closest('dialog').open) return;
      const base = new Date(reference + 'T12:00:00Z');
      const routePlan = plan || scanPlanMode(result, file?.name);
      if (routePlan) {
        const match = scanShifts(result, base, { explicit:plan, team, employee:employee || ctx.name(), today:today() });
        const scan = { plan:true, file, reference, candidates:match.candidates, warned, epoch, result, base, team, employee,
          needsIdentity:match.needsIdentity || !match.candidates.length };
        const existing = activePlanShifts(await shiftRecords());
        if (epoch !== ctx.epoch() || !form.isConnected || !form.closest('dialog').open) return;
        scan.existing = existing;
        const incoming = match.candidates.map(row => ({ ...row, endDate: endDateFor(row) }));
        const conflict = incoming.some(c => {
          const sameDay = shiftChoices(existing,c);
          return sameDay.length && !sameDay.some(e => sameShift(e,c));
        });
        if (!warned && !conflict && match.automatic && !pdfText) {
          const shifts = incoming.filter(c => !existing.some(e => sameShift(e,c))).map(c => ({
            ...c, title:'Schicht', kind:'Schicht', status:'Offen', location:'',
          }));
          if (!shifts.length) { closeDialog(); ctx.notify('Diese Schichten stehen bereits im Kalender.'); return; }
          progress.textContent = 'Eindeutige Schichten werden eingetragen …';
          await persistScan(scan, shifts, false, '');
          return;
        }
        if (conflict && !scan.warned) scan.warned = 'An mindestens einem Tag gibt es schon eine andere Schicht. Entscheide, ob du die Zeiten ändern oder beide behalten möchtest.';
        if (scan.needsIdentity && !scan.warned) scan.warned = 'Welche Zeile im Arbeitsplan ist deine? Gib deinen Namen wie im Plan ein oder ergänze die Schichten von Hand.';
        await showScanReview(scan);
        return;
      }
      const expiry = documentExpiry(pdfText?.pages ?? [{text:result.text}], {
        filename:file?.name, reference:base, coverage:pdfText?.coverage,
      });
      const {candidates,unresolved} = scanDocumentDates(pdfText?.pages ?? [{text:result.text}],base);
      const other = (saved) => showScanReview({ plan:false, file:saved ? null : file, sourceFile:file, sourceRow:saved,
        reference, candidates, unresolved, warned, epoch, result, expiry,
        dossier:scanDossiers(ctx.rows(), result.text, file?.name) });
      if (expiry) reviewDocumentExpiry(expiry,{file,ctx,other:()=>other(),hasOther:candidates.length > 0 || unresolved.length > 0,
        afterSave:candidates.length || unresolved.length ? other : undefined});
      else await other();
    });
  }
  async function showScanReview(scan) {
    const title = scan.plan ? 'Migros · Schicht' : 'Termin aus Dokument';
    const details = scan.dossier;
    const folder = details?.pool.length ? '<label class="input-wrap wide">' +
      (details.suggested ? 'Vorgeschlagenes Dossier prüfen' : 'Welches Dossier passt zu diesem Dokument?') +
      '<select name="caseId" required>' + options([['','Bitte auswählen'],['none','Ohne Dossier ablegen'],
        ...[...details.pool].sort((a,b) => Number(details.matches.includes(b))-Number(details.matches.includes(a)))
          .map(row=>[row.id,nameOf(row)])], details.suggested) + '</select></label>' : '';
    const who = scan.needsIdentity ? '<div class="form-grid">' + input('scanEmployee','Dein Name im Arbeitsplan',scan.employee || ctx.name(),
      'maxlength="80"') + button('Meine Zeile suchen','scan-find-employee','','search') + '</div>' : '';
    const sourceQuestions = scan.unresolved?.length ? '<p class="banner">Gehört eines dieser Daten zu einem Termin oder einer Frist? Bitte prüfe die Textstelle und füge den Eintrag von Hand hinzu.</p>' +
      scan.unresolved.map(line=>'<blockquote class="mail-content">' + esc(line) + '</blockquote>').join('') : '';
    const body = (scan.sourceRow ? '<p class="hint">Das Ablaufdatum ist gespeichert. Termine und Fristen übernimmst du hier separat.</p>' : '') +
      sourceQuestions + (scan.warned ? '<p class="banner">' + esc(scan.warned) + '</p>' : '') +
      '<p>' + (scan.candidates.length ? 'Prüfe die erkannten Angaben und entferne Einträge, die du nicht übernehmen möchtest.' :
        'Es wurden keine eindeutigen Angaben erkannt. Du kannst einen Eintrag ergänzen oder die Originaldatei ablegen.') + '</p>' +
      input('location', scan.plan ? 'Filiale / Ort' : 'Ort', scan.candidates.find(row => row.location)?.location ?? '', 'maxlength="120"') +
      folder + who + '<div id="scan-rows"></div>' + (scan.plan ? '<div id="scan-breaks" aria-live="polite"></div>' : '') +
      '<div class="actions">' + button(scan.plan ? 'Schicht hinzufügen' : 'Termin hinzufügen', 'scan-add-line', '', 'plus') +
      (scan.plan ? '' : button('Frist hinzufügen','scan-add-deadline','','plus')) + '</div>' +
      (scan.file ? '<label class="check"><input type="checkbox" name="keepOriginal" checked> Original im privaten Dokumentenspeicher ablegen</label>' : '') + failureBox;
    const form = openDialog(scan.plan ? 'Schichten prüfen' : 'Dokument und Angaben prüfen', body, button('Abbrechen', 'close') + (scan.plan || scan.sourceRow ? '' : button('Später in Entscheidungen prüfen','scan-defer','','calendar')) +
      submit('In LifeCase speichern'), true).querySelector('form');
    const rows = form.querySelector('#scan-rows');
    const add = (row = {}) => {
      if (rows.children.length >= 31) return;
      const card = document.createElement('fieldset');
      card.className = 'scan-line form-grid';
      const due = row.kind === 'Frist';
      card.dataset.scanKind = scan.plan ? 'Schicht' : due ? 'Frist' : 'Termin';
      card.dataset.evidence = row.evidence || '';
      card.innerHTML = '<legend>' + card.dataset.scanKind + '</legend>' +
        (row.evidence ? '<blockquote class="mail-content wide">' + esc(row.evidence) + '</blockquote>' : '') +
        (due && !row.date ? '<p class="hint wide">Das Fristdatum ist nicht eindeutig. Welches Datum gilt?</p>' : '') +
        input('title', 'Titel', row.title || (due ? 'Frist aus Schreiben' : title), 'maxlength="160" required') +
        input('date', due ? 'Fristdatum' : 'Datum', row.date || (due ? '' : scan.reference), 'required', 'date') +
        (due ? '' : input('time', 'Von', row.time, scan.plan ? 'required' : '', 'time') +
          input('endTime', 'Bis', row.endTime, scan.plan ? 'required' : '', 'time')) +
        (scan.plan ? '<div class="scan-shift-compare wide"></div>' : '') +
        '<button type="button" class="text-button" data-scan-remove-line>' + icon('close', 16) + 'Eintrag entfernen</button>';
      rows.append(card);
    };
    function valuesOf(card) {
      const get = name => card.querySelector('[name="' + name + '"]')?.value.trim() ?? '';
      return { title: get('title'), date: get('date'), time: get('time'), endTime: get('endTime') };
    }
    const workdayPreview = form.querySelector('#scan-breaks');
    function showBreaks() {
      if (!workdayPreview) return;
      const shifts = [...rows.children].map((card, i) => {
        const fields = valuesOf(card);
        return { ...fields, row: { id: i, fields }, kind: 'Schicht', state: 'Offen' };
      }).filter(item => item.title && hasRealDate(item.date));
      workdayPreview.innerHTML = shiftWorkdays(shifts).map(item => '<p><span class="workday-break">' +
        icon('sun', 14) + esc(showDate(item.date) + ' · ' + lunchLabel(item.lunch)) + '</span></p>').join('');
    }
    function showShiftChoices() {
      if (!scan.plan) return;
      for (const card of rows.children) {
        const box = card.querySelector('.scan-shift-compare');
        const next = valuesOf(card);
        if (hasRealDate(next.date)) next.endDate = endDateFor(next);
        const existing = shiftChoices(scan.existing || [], next);
        const same = existing.some(row => sameShift(row,next));
        const key = JSON.stringify([revisionKey(existing),next.date,next.time,next.endTime]);
        if (box.dataset.key === key) continue;
        box.dataset.key = key;
        box.innerHTML = same ? '<p class="hint">Steht mit denselben Zeiten bereits im Kalender.</p>' :
          existing.length ? '<p><strong>Im Kalender</strong></p><ul>' + existing.map(row =>
            '<li>' + esc(nameOf(row) + ' · ' + timeSpan(row.fields)) + '</li>').join('') + '</ul>' +
            '<p><strong>Im neuen Scan:</strong> ' + esc(timeSpan(next)) + '</p><label class="input-wrap">Was soll mit dieser Schicht passieren?' +
            '<select data-shift-choice required>' + options([['','Bitte entscheiden'],['keep','Zusätzliche Schicht eintragen'],
              ...existing.map(row => [row.id, 'Bestehende Schicht ändern: ' + nameOf(row) + ' · ' + timeSpan(row.fields)])], '') +
            '</select></label>' : '';
      }
    }
    scan.candidates.forEach(add);
    if (!scan.candidates.length && !scan.file && !scan.needsIdentity && !scan.expiry) add();
    rows.addEventListener('change', () => { showBreaks(); showShiftChoices(); });
    showBreaks();
    showShiftChoices();
    form.addEventListener('click', event => {
      const control = event.target.closest('button');
      if (control?.hasAttribute('data-scan-add-line')) add();
      if (control?.hasAttribute('data-scan-add-deadline')) add({kind:'Frist'});
      if (control?.hasAttribute('data-scan-find-employee')) {
        const employee = form.elements.scanEmployee.value.trim();
        const found = scanShifts(scan.result,scan.base,{employee,team:true,today:today()});
        if (!found.candidates.length) { ctx.notify('Ich kann diesen Namen und die Daten nicht sicher zuordnen. Prüfe die Schreibweise oder ergänze deine Schichten.'); return; }
        rows.replaceChildren();
        found.candidates.forEach(add);
      }
      if (control?.hasAttribute('data-scan-remove-line')) control.closest('fieldset').remove();
      if (control?.hasAttribute('data-scan-defer')) {
        const choices = [...rows.querySelectorAll('fieldset')].slice(0,8).map(card => ({
          ...valuesOf(card), kind:card.dataset.scanKind, evidence:(card.dataset.evidence || '').slice(0,600),
        }));
        const save = form.querySelector('[type="submit"]');
        if (control.disabled || save.disabled) return;
        control.disabled = true;
        save.disabled = true;
        preserveScanDecision(scan, choices, Boolean(form.elements.keepOriginal?.checked), form.elements.caseId?.value || '')
          .catch(error => { if (form.isConnected) errorAt(form,error); })
          .finally(() => { if (form.isConnected) { control.disabled = false; save.disabled = false; } });
      }
      showBreaks();
      showShiftChoices();
    });
    onSubmit(form, async fields => {
      const location = String(fields.get('location') ?? '').trim();
      const keepOriginal = scan.file && fields.has('keepOriginal');
      const records = [...rows.querySelectorAll('fieldset')].map(card => {
        const { title, time, endTime, date } = valuesOf(card);
        if (!title || !hasRealDate(date) || (time && !clock.test(time)) || (endTime && (!time || !clock.test(endTime))) ||
            (scan.plan && (!time || !endTime || time === endTime)) || (!scan.plan && endTime && endTime <= time)) {
          throw userError('Prüfe Titel, Datum und Uhrzeit in den gewählten Einträgen.');
        }
        const endDate = endTime && endTime < time ? shiftDate(date, 1) : '';
        return { title, date, time, endTime, endDate, location, kind:card.dataset.scanKind, status:'Offen', notes:card.dataset.evidence || '' };
      });
      if (!records.length && !keepOriginal) throw userError('Füge einen Eintrag hinzu oder lege das Original ab.');
      const caseId = String(fields.get('caseId') ?? '').replace(/^none$/,'');
      if (caseId && !ctx.rows().some(row=>row.id===caseId && isActive(row) && sectionOf(row)==='Fälle'))
        throw userError('Dieses Dossier ist nicht mehr verfügbar. Wähle ein anderes Dossier.');
      let additions = records;
      const replacements = [];
      if (scan.plan) {
        const latest = activePlanShifts(await shiftRecords());
        if (scan.epoch !== ctx.epoch() || !form.isConnected || !form.closest('dialog').open) return;
        const cards = [...rows.children];
        if (records.some(next => {
          const current = shiftChoices(latest,next);
          return !current.some(row=>sameShift(row,next)) &&
            revisionKey(current) !== revisionKey(shiftChoices(scan.existing || [], next));
        })) {
          scan.existing = latest;
          showShiftChoices();
          throw userError('Der Kalender hat sich geändert. Prüfe die angezeigten Schichten erneut.');
        }
        const used = new Set();
        additions = records.filter((next,i) => {
          const sameDay = shiftChoices(latest,next);
          if (sameDay.some(row => sameShift(row,next))) return false;
          if (!sameDay.length) return true;
          const choice = cards[i].querySelector('[data-shift-choice]')?.value;
          if (choice === 'keep') return true;
          const row = sameDay.find(item => item.id === choice);
          if (!row) throw userError('Wähle bei jeder abweichenden Schicht, welche Zeiten gelten.');
          if (used.has(row.id)) throw userError('Eine bestehende Schicht kann nur einmal geändert werden.');
          used.add(row.id);
          replacements.push({ row, next });
          return false;
        });
        if (!additions.length && !replacements.length && !keepOriginal) {
          closeDialog(); ctx.notify('Diese Schichten stehen bereits im Kalender.'); return;
        }
      }
      await persistScan(scan, additions, keepOriginal, caseId, replacements);
    });
  }
  async function preserveScanDecision(scan, items, keepOriginal, caseChoice) {
    if (!items.length && !keepOriginal) throw userError('Füge eine Angabe hinzu oder lege das Original ab, bevor du den Scan zurückstellst.');
    const epoch = ctx.epoch();
    const hash = await sha256(scan.sourceFile || scan.file || new Blob([JSON.stringify([items,scan.reference])]));
    if (epoch !== ctx.epoch()) return;
    const caseIds = caseChoice && caseChoice !== 'none' && ctx.rows().some(row=>row.id===caseChoice && isActive(row) && sectionOf(row)==='Fälle') ? [caseChoice] : [];
    const notes = items.map(item => item.evidence).filter(Boolean).join('\n').slice(0,2400);
    const record = await saveImportedMail({title:'Scan zur Prüfung · ' + (scan.file?.name || items[0]?.title || 'Dokument').slice(0,180),
      kind:'Dokument', date:scan.reference, source:'Kamera-Scan', scanType:'document', externalKey:'scan-entscheidung:'+hash,
      decisionState:'Fällig',pendingScan:items,caseIds,notes});
    if (epoch !== ctx.epoch()) return;
    if (record.fields.decisionState !== 'Fällig') throw userError('Dieser Scan wurde bereits geprüft.');
    if (keepOriginal && scan.file) {
      const item = await storeImportedOriginal(record, new File([scan.file],scan.file.name.slice(0,245) || 'Scan.jpg',{type:scan.file.type}));
      if (epoch !== ctx.epoch()) return;
      ctx.addFile(item);
    }
    ctx.addRecord(record);
    closeDialog();
    ctx.go('Entscheidungen');
    ctx.notify('Der Scan liegt in Entscheidungen. Es wurde noch kein Termin eingetragen.');
  }
  async function persistScan(scan, records, keepOriginal, caseId, replacements = []) {
      const fingerprint = (scan.sourceFile || scan.file) ? await sha256(scan.sourceFile || scan.file) : await sha256(new Blob([JSON.stringify(records)]));
      if (scan.epoch !== ctx.epoch()) return;
      let documentRow = scan.sourceRow;
      if (keepOriginal) {
        documentRow = await saveImportedMail({ title: (scan.plan ? 'Arbeitsplan · ' : 'Dokument · ') + scan.file.name.slice(0, 180),
          kind: 'Dokument', date: scan.reference, source: scan.plan ? 'Arbeitsplan' : 'Kamera-Scan', scanType: scan.plan ? 'plan' : 'document',
          externalKey: 'scan:' + fingerprint + ':' + (scan.plan ? 'plan' : 'document'), ...(caseId ? {caseIds:[caseId]} : {}) });
        if (scan.epoch !== ctx.epoch()) return;
        const priorCases = Array.isArray(documentRow.fields?.caseIds) ? documentRow.fields.caseIds : [];
        if (caseId && !priorCases.includes(caseId)) {
          documentRow = await saveRecord('Beweismittel',{...documentRow.fields,caseIds:[...priorCases,caseId]},documentRow);
          if (scan.epoch !== ctx.epoch()) return;
        }
        const originalName = scan.file.name.slice(0, 245) || 'Scan.jpg';
        const original = new File([scan.file], originalName, { type: scan.file.type });
        const item = await storeImportedOriginal(documentRow, original);
        if (scan.epoch !== ctx.epoch()) return;
        ctx.addFile(item);
        ctx.addRecord(documentRow);
      }
      let saved = 0;
      for (const { row, next } of replacements) {
        const links = Array.isArray(row.fields.relatedIds) ? row.fields.relatedIds : [];
        const changed = await saveRecord('Kalender', {
          ...row.fields, date:next.date, time:next.time, endTime:next.endTime, endDate:next.endDate,
          ...(documentRow ? {relatedIds:[...new Set([...links,documentRow.id])]} : {}),
        }, row);
        if (scan.epoch !== ctx.epoch()) return;
        ctx.addRecord(changed);
        saved++;
      }
      for (const record of records) {
        const type = record.kind === 'Frist' ? 'frist:' + await sha256(new Blob([record.title, record.notes])) : scan.plan ? 'plan' : 'document';
        const intakeKey = ['scan', type, fingerprint, record.date, record.time, record.endTime].join(':');
        const created = await saveIntakeRecord({ ...record, ...(caseId ? {caseIds:[caseId]} : {}), intakeKey, intakeSource: scan.plan ? 'Arbeitsplan' : 'Kamera-Scan',
          relatedIds: documentRow ? [documentRow.id] : [] });
        if (scan.epoch !== ctx.epoch()) return;
        ctx.addRecord(created);
        saved++;
      }
      closeDialog();
      ctx.notify(!records.length && replacements.length === 1 ? 'Bestehende Schicht aktualisiert.' :
        saved ? (saved === 1 ? 'Ein Eintrag wurde' : saved + ' Einträge wurden') + ' im Kalender gespeichert.' : 'Original im privaten Dokumentenspeicher abgelegt.');
      if (saved) ctx.showCalendarDate(records[0]?.date || replacements[0].next.date, scan.plan ? 'Schicht' : '');
      else if (documentRow) openRecord(documentRow.id, ctx);
  }
  const describeDecisionEvent = item => item.title + ' · ' + showDate(item.date) +
    (item.time ? ' ' + item.time : '') + (item.endTime ? ' bis ' + item.endTime : '') + ' · ' + item.source;
  const isReviewedLocalEvent = event => event.row && sectionOf(event.row) === 'Kalender';
  const mailDecision = (item, update = {}) => buildDecisionInbox({
    rows: ctx.rows(), external: ctx.externalEvents?.() || [],
    suggestions: [{...item,details:{...item.details,...update}}],
  }).mail[0];
  function openSuggestion(id, correctedTime = '') {
    const item = state.suggestions.find(row => row.id === id);
    if (!item) return false;
    const data = item.details;
    const time = clock.test(correctedTime) ? correctedTime : data.time;
    const endTime = time === data.time ? data.endTime : '';
    const decision = mailDecision(item, {time,endTime});
    if (!decision) return false;
    const { matches, collisions } = decision;
    const cancellation = /absage|abgesagt|storniert/i.test(data.reason || '');
    const local = matches.filter(isReviewedLocalEvent);
    const canSubmit = !cancellation && (!matches.length || local.length);
    const eventRows = matches.map(event => '<li>' + esc(describeDecisionEvent(event)) + (!isReviewedLocalEvent(event) ?
      '<span class="hint"> In dieser Quelle ändern.</span>' : '') + '</li>').join('');
    const choose = local.length ? '<label class="input-wrap wide">Welchen bestehenden Termin ändern?<select name="targetId" required>' +
      options([['','Bitte ausdrücklich wählen'],...local.map(event => [event.row.id,describeDecisionEvent(event)])],'') +
      '</select></label><p class="hint wide">Nur der gewählte LifeCase-Termin wird aktualisiert. Es entsteht kein zweiter Eintrag.</p>' : '';
    const comparison = (eventRows ? '<strong>Möglicherweise derselbe Termin</strong><ul>' + eventRows + '</ul>' : '') +
      (collisions.length ? '<strong>Mögliche Überschneidung</strong><ul>' +
        collisions.map(event => '<li>' + esc(describeDecisionEvent(event)) + '</li>').join('') + '</ul>' : '');
    const editor = canSubmit ? '<div class="form-grid">' + choose + input('title', 'Titel', data.title, 'maxlength="250" required') +
      input('date', 'Datum', data.date, 'required', 'date') + input('time', 'Um', time, '', 'time') +
      input('endTime', 'Bis', endTime, '', 'time') + input('location', 'Ort', data.location, 'maxlength="250"') + '</div>' :
      '<p class="hint">LifeCase erstellt keinen Ersatztermin. Prüfe den bestehenden Eintrag direkt in seinem Kalender.</p>';
    const form = openDialog('Terminvorschlag prüfen', (data.reason ? '<p class="banner">' + esc(data.reason) + '</p>' : '') +
      '<p class="hint">Quelle: ' + esc(decision.source) + '</p><p class="mail-content">' + esc(data.evidence) + '</p>' +
      comparison + editor + failureBox,
      button('Vorschlag verwerfen', 'suggestion-dismiss', item.id, 'close') +
      (canSubmit ? submit(local.length ? 'Bestehenden Termin bestätigen oder ändern' : 'Im Kalender speichern') :
        button('Tag im Kalender öffnen', 'decision-day', data.date, 'calendar')), true).querySelector('form');
    if (canSubmit) onSubmit(form, async fields => {
      const { targetId = '', ...entered } = Object.fromEntries(fields);
      const record = { ...entered, kind:'Termin', status:'Offen', intakeSource:item.provider, intakeKey:item.intake_key, notes:data.evidence };
      if (!record.title.trim() || !hasRealDate(record.date) || (record.endTime && (!record.time || record.endTime <= record.time))) {
        throw userError('Prüfe Titel, Datum und Uhrzeit.');
      }
      const epoch = ctx.epoch();
      const current = mailDecision(item);
      const appeared = mailDecision(item,{title:record.title,date:record.date,time:record.time,endTime:record.endTime});
      const selected = local.find(event => event.row.id === targetId);
      if (targetId && (!selected || !current.matches.some(e => e.row?.id === targetId && e.row.revision === selected.row.revision))) {
        throw userError('Der Termin hat sich geändert. Öffne den Vorschlag erneut.');
      }
      if (!targetId && (current.matches.length || appeared.matches.length)) {
        throw userError('Ein passender Termin existiert bereits. Prüfe zuerst, ob es derselbe Eintrag ist.');
      }
      let updated;
      if (selected) {
        if (!record.time) throw userError('Ergänze zuerst die bestätigte Uhrzeit aus der Mail.');
        const unchanged = exactMailEvent(selected, record) &&
          (!record.endTime || record.endTime === selected.endTime) &&
          (!record.location || record.location === selected.row.fields.location);
        if (!unchanged) {
          const fields = selected.row.fields;
          const sameDate = selected.date === record.date && selected.time === record.time;
          const next = {...fields,date:record.date,time:record.time,
            endTime:record.endTime || (sameDate ? fields.endTime || '' : ''),
            endDate:sameDate && !record.endTime ? fields.endDate || '' : '',
            ...(record.location ? {location:record.location} : {})};
          if (record.notes && !String(fields.notes || '').includes(record.notes)) {
            next.notes = [fields.notes,'Mailquelle (' + decision.source + '): ' + record.notes].filter(Boolean).join('\n\n').slice(0,24000);
          }
          updated = await saveRecord('Kalender',next,selected.row);
        }
      } else updated = await saveIntakeRecord(record);
      if (epoch !== ctx.epoch()) return;
      if (updated) ctx.addRecord(updated);
      try { await decideSuggestion(item.id,'accepted'); }
      catch (error) {
        if (epoch === ctx.epoch()) await load(true);
        if (updated) throw userError('Der Kalendereintrag wurde gespeichert. Der Mailvorschlag konnte nicht abgeschlossen werden. Prüfe die Vorschläge erneut.');
        throw error;
      }
      if (epoch !== ctx.epoch()) return;
      closeDialog();
      ctx.notify(selected ? (updated ? 'Bestehender Termin aktualisiert.' : 'Bestehender Termin bestätigt. Kein zweiter Eintrag erstellt.') :
        'Termin im Kalender gespeichert.');
      await load(true);
    });
    return true;
  }
  async function reviewSuggestion(id, time) {
    const epoch = ctx.epoch();
    await load(true);
    return epoch === ctx.epoch() && !state.error && openSuggestion(id, time);
  }
  async function checkMail() {
    if (state.checking) return;
    const epoch = ctx.epoch();
    state.checking = true;
    refreshView();
    try {
      const result = await connection('check-mail');
      if (epoch !== ctx.epoch()) return;
      ctx.notify(result.failed ? 'Mailprüfung teilweise abgeschlossen. Die Details stehen bei «Terminprüfung».' :
        result.checked + ' Nachrichten geprüft · ' + result.saved + ' gespeichert · ' + result.suggested + ' zur Prüfung');
      await Promise.all([ctx.sync(false), load(true)]);
    } catch (error) { if (epoch === ctx.epoch()) ctx.notify(message(error)); }
    finally {
      if (epoch === ctx.epoch()) {
        state.checking = false;
        refreshView();
      }
    }
  }
  function click(data) {
    const action = async () => {
      if ('shopCreate' in data) shoppingEditor();
      else if ('shoppingList' in data) { state.listId = data.shoppingList; state.showDone = false; ctx.render(); }
      else if ('shopRename' in data) { if (currentList()) shoppingEditor(currentList()); }
      else if ('shopEdit' in data) shopItemEditor(data.shopEdit);
      else if ('shopToggle' in data) await shopAction('toggle', data.shopToggle);
      else if ('shopRemove' in data) await shopAction('remove', data.shopRemove);
      else if ('shopClear' in data) await shopAction('clear');
      else if ('shopArchive' in data) await archiveList(null, true);
      else if ('shopRestore' in data) await archiveList(data.shopRestore, false);
      else if ('scanStart' in data) beginScan(data.scanStart);
      else if ('checkMail' in data) await checkMail();
      else if ('suggestion' in data) openSuggestion(data.suggestion);
      else if ('suggestionDismiss' in data) {
        const epoch = ctx.epoch();
        await decideSuggestion(data.suggestionDismiss, 'dismissed');
        if (epoch !== ctx.epoch()) return;
        closeDialog();
        await load(true);
      }
    };
    if (!Object.keys(data).some(key => /^(shop|scanStart$|checkMail$|suggestion)/.test(key))) return false;
    action().catch(error => ctx.notify(message(error)));
    return true;
  }
  function submitPage(event) {
    const form = event.target;
    if (!['shop-add-form','daily-rules-form'].includes(form.id)) return;
    event.preventDefault();
    const fields = new FormData(form);
    runForm(form, async () => {
      if (form.id === 'shop-add-form') return addShopping(form, fields);
      const enabled = fields.has('enabled');
      if (enabled && !['microsoft','google'].some(key => getAccounts()?.[key]?.connected)) throw userError('Verbinde zuerst Outlook oder Gmail.');
      const epoch = ctx.epoch();
      const rules = await setDailyRules({ enabled, automatic: fields.has('automatic') });
      if (epoch !== ctx.epoch()) return;
      state.rules = rules;
      refreshView();
      ctx.notify(enabled ? 'Mailprüfung aktiviert.' : 'Mailprüfung pausiert.');
    });
  }
  return { state, reset, load, reviewSuggestion, click, submitPage, changeList };
}

import { archive, findRecord, message, records, saveImportedMail, saveIntakeRecord, saveRecord, storeImportedOriginal, userError } from './backend.js';
import { connection } from './connections-api.js';
import { expandEvents, providers } from './connected-model.js';
import { dailyData, decideSuggestion, setDailyRules } from './daily-api.js';
import { buildDecisionInbox, exactMailEvent } from './decision-inbox-model.js';
import { itemsOf } from './daily-views.js';
import { closeDialog, errorAt, openDialog, openRecord } from './editor.js';
import { icon } from './icons.js';
import { isActive, MAX_FILE, nameOf, sectionOf, sha256, shiftDate, showDate, today } from './model.js';
import { button, esc, options } from './ui.js';
import { detectAppointments } from '../supabase/functions/lifecase-connect/appointment-intake.js';
import { documentDeadlines, scanDossiers, scanPlanMode, scanShifts } from './scan-intake.js';
import { isDeadlineOnlyLine } from './deadline-drafts.js';
import { lunchLabel, shiftWorkdays } from './workday.js';

const initial = () => ({ listId: '', showDone: false, rules: null, runs: [], suggestions: [], error: '', loading: false, checking: false });
const failureBox = '<p class="form-error wide" role="alert" hidden></p>';
const submit = (title, symbol = 'check') => '<button type="submit" class="button primary">' + icon(symbol, 18) + esc(title) + '</button>';
const input = (name, label, value = '', attributes = '', type = 'text') => '<label class="input-wrap">' + esc(label) + '<input name="' +
  name + '" type="' + type + '" value="' + esc(value) + '" ' + attributes + '></label>';
const clock = /^([01]\d|2[0-3]):[0-5]\d$/;
const hasRealDate = date => /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;

export function makeDaily(ctx, getAccounts) {
  const state = initial();
  let lastLoad = 0;
  let pendingLoad = null;
  let listBusy = false;
  let reviewing = false;
  const activeLists = () => ctx.rows().filter(row => sectionOf(row) === 'Einkaufen' && isActive(row));
  const currentList = () => activeLists().find(row => row.id === state.listId) ?? activeLists()[0];
  const refreshView = () => { if (['Terminprüfung','Übersicht','Tagesbrief','Entscheidungen'].includes(ctx.view())) ctx.render(); };
  function reset() { lastLoad = 0; pendingLoad = null; listBusy = false; reviewing = false; Object.assign(state, initial()); }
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
      const file = camera?.size ? camera : image?.size ? image : null;
      const text = String(fields.get('text') ?? '').trim();
      if (!file && !text) throw userError('Wähle ein Foto aus oder füge den Text ein.');
      if (file && file.size > MAX_FILE) throw userError('Das Foto darf höchstens 25 MB gross sein.');
      const reference = String(fields.get('reference') ?? '');
      if (!hasRealDate(reference)) throw userError('Wähle ein gültiges Bezugsdatum.');
      const team = fields.get('team') === 'team';
      const employee = String(fields.get('employee') ?? '').trim();
      if (team && !employee) throw userError('Gib den Namen ein, der im Plan bei deinen Schichten steht.');
      const epoch = ctx.epoch();
      const progress = form.querySelector('.scan-progress');
      let warned = '';
      let result = { text, lines: [] };
      if (file && !text) {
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
        const existing = ctx.rows().filter(row => isActive(row) && sectionOf(row) === 'Kalender' && row.fields.kind === 'Schicht');
        const same = (e, c) => e.fields.date === c.date && e.fields.time === c.time && e.fields.endTime === c.endTime;
        const conflict = match.candidates.some(c => existing.some(e => e.fields.date === c.date && !same(e,c)));
        if (!warned && !conflict && match.automatic) {
          const shifts = match.candidates.filter(c => !existing.some(e => same(e,c))).map(c => ({
            ...c, title:'Schicht', endDate:c.endTime < c.time ? shiftDate(c.date,1) : '', kind:'Schicht', status:'Offen', location:'',
          }));
          if (!shifts.length) { closeDialog(); ctx.notify('Diese Schichten stehen bereits im Kalender.'); return; }
          progress.textContent = 'Eindeutige Schichten werden eingetragen …';
          await persistScan(scan, shifts, false, '');
          return;
        }
        if (conflict && !scan.warned) scan.warned = 'An mindestens einem Tag gibt es schon eine andere Schicht. Prüfe zuerst, welche Zeiten gelten.';
        if (scan.needsIdentity && !scan.warned) scan.warned = 'Welche Zeile im Arbeitsplan ist deine? Gib deinen Namen wie im Plan ein oder ergänze die Schichten von Hand.';
        await showScanReview(scan);
        return;
      }
      const deadlines = documentDeadlines(result.text, base);
      const candidates = [...deadlines, ...detectAppointments({ body:result.text, mode:'scan', reference:base })
        .filter(item => {
          const line = item.evidence.split(' · ')[0];
          return !isDeadlineOnlyLine(line) && !deadlines.some(row => row.evidence === line.slice(0,400) &&
            row.date && row.date === item.date && !item.time);
        })].slice(0,16);
      await showScanReview({ plan:false, file, reference, candidates, warned, epoch, result,
        dossier:scanDossiers(ctx.rows(), result.text, file?.name) });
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
    const contextHint = details?.suggested && details.reason ? '<p class="hint">' + esc(details.reason + ' Prüfe die Auswahl vor dem Speichern.') + '</p>' :
      details?.ambiguous ? '<p class="hint">Mehrere Dossiers kommen infrage. Wähle das passende selbst.</p>' :
      details?.closedOnly ? '<p class="hint">Das passende Dossier ist abgeschlossen. Wähle bewusst, ob du es weiter verwendest.</p>' : '';
    const who = scan.needsIdentity ? '<div class="form-grid">' + input('scanEmployee','Dein Name im Arbeitsplan',scan.employee || ctx.name(),
      'maxlength="80"') + button('Meine Zeile suchen','scan-find-employee','','search') + '</div>' : '';
    const body = (scan.warned ? '<p class="banner">' + esc(scan.warned) + '</p>' : '') +
      '<p>' + (scan.candidates.length ? 'Prüfe die erkannten Angaben und entferne Einträge, die du nicht übernehmen möchtest.' :
        'Es wurden keine eindeutigen Angaben erkannt. Du kannst einen Eintrag ergänzen oder das Foto als Dokument ablegen.') + '</p>' +
      input('location', scan.plan ? 'Filiale / Ort' : 'Ort', scan.candidates.find(row => row.location)?.location ?? '', 'maxlength="120"') +
      folder + contextHint + who + '<div id="scan-rows"></div>' + (scan.plan ? '<div id="scan-breaks" aria-live="polite"></div>' : '') +
      '<div class="actions">' + button(scan.plan ? 'Schicht hinzufügen' : 'Termin hinzufügen', 'scan-add-line', '', 'plus') +
      (scan.plan ? '' : button('Frist hinzufügen','scan-add-deadline','','plus')) + '</div>' +
      (scan.file ? '<label class="check"><input type="checkbox" name="keepOriginal" checked> Foto im privaten Dokumentenspeicher ablegen</label>' : '') + failureBox;
    const form = openDialog(scan.plan ? 'Schichten prüfen' : 'Dokument und Angaben prüfen', body, button('Abbrechen', 'close') + (scan.plan ? '' : button('Später in Entscheidungen prüfen','scan-defer','','calendar')) +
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
    scan.candidates.forEach(add);
    if (!scan.candidates.length && !scan.file && !scan.needsIdentity) add();
    rows.addEventListener('change', showBreaks);
    showBreaks();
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
      if (!records.length && !keepOriginal) throw userError('Füge einen Eintrag hinzu oder lege das Foto ab.');
      const caseId = String(fields.get('caseId') ?? '').replace(/^none$/,'');
      if (caseId && !ctx.rows().some(row=>row.id===caseId && isActive(row) && sectionOf(row)==='Fälle'))
        throw userError('Dieses Dossier ist nicht mehr verfügbar. Wähle ein anderes Dossier.');
      await persistScan(scan, records, keepOriginal, caseId);
    });
  }
  async function preserveScanDecision(scan, items, keepOriginal, caseChoice) {
    if (!items.length && !keepOriginal) throw userError('Füge eine Angabe hinzu oder lege das Original ab, bevor du den Scan zurückstellst.');
    const epoch = ctx.epoch();
    const hash = await sha256(scan.file || new Blob([JSON.stringify([items,scan.reference])]));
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
  async function persistScan(scan, records, keepOriginal, caseId) {
      const fingerprint = scan.file ? await sha256(scan.file) : await sha256(new Blob([JSON.stringify(records)]));
      if (scan.epoch !== ctx.epoch()) return;
      let documentRow;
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
      ctx.notify(saved ? (saved === 1 ? 'Ein Eintrag wurde' : saved + ' Einträge wurden') + ' im Kalender gespeichert.' : 'Foto im privaten Dokumentenspeicher abgelegt.');
      if (saved) ctx.showCalendarDate(records[0].date, scan.plan ? 'Schicht' : '');
      else if (documentRow) openRecord(documentRow.id, ctx);
  }
  const decisionClock = item => showDate(item.date) +
    (item.time ? ' ' + item.time : ' (Uhrzeit offen)') + (item.endTime ? ' bis ' + item.endTime : '');
  const describeDecisionEvent = item => item.title + ' · ' + decisionClock(item) + ' · ' + item.source +
    (item.location ? ' · ' + item.location : '');
  const isReviewedLocalEvent = event => event.row && sectionOf(event.row) === 'Kalender';
  const mailDecision = (item, update = {}, external = ctx.externalEvents?.() || [], currentRows = ctx.rows()) => buildDecisionInbox({
    rows: currentRows, external,
    suggestions: [{...item,details:{...item.details,...update}}],
  }).mail[0];
  const snapshotMatches = decision => JSON.stringify((decision?.matches || []).map(event =>
    [event.key,event.row?.revision,event.date,event.time,event.endTime,event.location,event.linked]).sort((a,b)=>a[0].localeCompare(b[0])));
  const canKeepSeparate = decision => decision?.matches?.every(event => !event.linked &&
    !exactMailEvent(event,decision.proposal));

  // The overview's month/90-day cache is not necessarily the proposal date.
  // Fetch only the relevant weeks, in Swiss calendar dates, before showing or
  // confirming an appointment. A failed connected source must be visible.
  async function mailCalendars(...dates) {
    if (!getAccounts()) await ctx.refreshCalendar();
    if (!getAccounts()) return {events:ctx.externalEvents?.() || [], incomplete:true};
    const wanted = Object.keys(providers).filter(provider => getAccounts()[provider]?.connected);
    const days = [...new Set(dates.filter(hasRealDate))];
    const ranges = days.map(day => ({from:shiftDate(day,-7),through:shiftDate(day,7)}));
    const responses = await Promise.allSettled(wanted.flatMap(provider => ranges.map(async range => {
      const result = await connection('calendar',{provider,...range});
      if (!Array.isArray(result.events)) throw userError('Kalenderantwort unvollständig.');
      return expandEvents(result.events,range.from,range.through);
    })));
    const events = [...new Map(responses.flatMap(result => result.status === 'fulfilled' ? result.value : [])
      .map(event => [[event.provider,event.id,event.date].join(':'),event])).values()];
    return {events,incomplete:responses.some(result => result.status !== 'fulfilled')};
  }
  async function openSuggestion(id, correctedTime = '') {
    if (reviewing) return false;
    const epoch = ctx.epoch();
    const item = state.suggestions.find(row => row.id === id);
    if (!item) return false;
    const data = item.details;
    const time = clock.test(correctedTime) ? correctedTime : data.time;
    const endTime = time === data.time ? data.endTime : '';
    reviewing = true;
    let sources;
    try { sources = await mailCalendars(data.date); }
    finally { if (epoch === ctx.epoch()) reviewing = false; }
    if (epoch !== ctx.epoch()) return false;
    const decision = mailDecision(item, {time,endTime},sources.events);
    if (!decision) return false;
    const { matches, collisions, intent } = decision;
    // An unclear cancellation/rescheduling mail is not grounds for mutating a date.
    const noWrite = intent === 'cancel' || intent === 'ambiguous';
    const local = matches.filter(isReviewedLocalEvent);
    const canSubmit = !noWrite && !sources.incomplete && (!matches.length || local.length);
    const separate = canKeepSeparate(decision);
    const eventRows = matches.map(event => '<li><strong>Vorhanden: ' + esc(describeDecisionEvent(event)) +
      '</strong><br><span class="hint">' + esc(event.matchReason) + '</span>' + (!isReviewedLocalEvent(event) ?
      '<span class="hint"> In dieser Quelle ändern.</span>' : '') + '</li>').join('');
    const choose = local.length ? '<label class="input-wrap wide">Welchen Termin betrifft diese E-Mail?<select name="targetId" required>' +
      options([['','Bitte ausdrücklich wählen'],...local.map(event => [event.row.id,describeDecisionEvent(event)]),
        ...(separate ? [['__new__','Anderer, eigenständiger Termin']] : [])],'') +
      '</select></label><p class="hint wide">Nur den ausdrücklich gewählten Eintrag ändern. Bestehender Titel, Dossier, Kontakte und andere Angaben bleiben erhalten.' +
      (separate ? ' Wähle «Anderer, eigenständiger Termin» nur, wenn es tatsächlich ein zweiter Termin ist.' : '') + '</p>' : '';
    const comparison = (eventRows ? '<div class="decision-grid"><div><strong>Neu laut E-Mail (' + esc(decision.source) +
      ')</strong><p>' + esc(decision.title + ' · ' + decisionClock(decision.proposal) + (data.location ? ' · ' + data.location : '')) +
      '</p></div></div><strong>Möglicherweise derselbe Termin</strong><ul>' + eventRows + '</ul>' : '') +
      (collisions.length ? '<strong>Mögliche Überschneidung</strong><ul>' +
        collisions.map(event => '<li>' + esc(describeDecisionEvent(event)) + '</li>').join('') + '</ul>' : '');
    const editor = canSubmit ? '<div class="form-grid">' + choose + input('title', local.length ? 'Titel (nur neuer Eintrag)' : 'Titel', data.title, 'maxlength="250" required') +
      input('date', 'Datum', data.date, 'required', 'date') + input('time', 'Um', time, '', 'time') +
      input('endTime', 'Bis', endTime, '', 'time') + input('location', 'Ort', data.location, 'maxlength="250"') + '</div>' :
      '<p class="hint">' + (sources.incomplete ? 'Mindestens ein verbundener Kalender konnte nicht abgeglichen werden. Aktualisiere die Vorschläge und versuche es erneut.' : noWrite ? 'Absage oder Änderung ist nicht eindeutig bestätigt. LifeCase ändert oder löscht keinen Termin. Prüfe die E-Mail und den Kalender.' :
      'LifeCase erstellt keinen Ersatztermin. Prüfe den bestehenden Eintrag direkt in seinem Kalender.') + '</p>';
    const form = openDialog('Terminvorschlag prüfen', (decision.changed ? '<p class="banner">Mögliche Terminänderung. Bis zu deiner Bestätigung bleibt der bisherige Termin unverändert.</p>' : '') +
      (data.reason ? '<p class="hint">' + esc(data.reason) + '</p>' : '') +
      '<p class="hint">Quelle: ' + esc(decision.source) + (/zeitzone/i.test(data.reason || '') ? ' · Zeitzone nicht eindeutig, bitte die Schweizer Ortszeit prüfen' : ' · Zeitangaben in Schweizer Ortszeit') + '</p><p class="mail-content">' + esc(data.evidence) + '</p>' +
      comparison + editor + failureBox,
      button('Vorschlag verwerfen', 'suggestion-dismiss', item.id, 'close') +
      (canSubmit ? submit(local.length ? 'Ausgewählte Entscheidung bestätigen' : 'Im Kalender speichern') :
        button('Tag im Kalender öffnen', 'decision-day', data.date, 'calendar')), true).querySelector('form');
    if (canSubmit) onSubmit(form, async fields => {
      const { targetId = '', ...record } = Object.fromEntries(fields);
      if (!record.title.trim() || !hasRealDate(record.date) || (record.time && !clock.test(record.time)) ||
          (record.endTime && (!clock.test(record.endTime) || !record.time || record.endTime <= record.time))) {
        throw userError('Prüfe Titel, Datum und Uhrzeit.');
      }
      const epoch = ctx.epoch();
      // Refresh both sources before writing. The RPC additionally locks the pending
      // proposal and exact target revision, so a concurrently declined mail cannot mutate a date.
      const [,freshRows,calendarRefresh] = await Promise.all([load(true),records(),mailCalendars(data.date,record.date)]);
      if (epoch !== ctx.epoch()) return;
      const pending = state.suggestions.find(row => row.id === id);
      if (!pending || state.error) throw userError('Der Vorschlag ist nicht mehr offen oder konnte nicht geprüft werden.');
      if (calendarRefresh.incomplete) throw userError('Der verbundene Kalender konnte nicht geprüft werden. Versuche es erneut.');
      if (JSON.stringify(pending.details) !== JSON.stringify(item.details)) throw userError('Der Mailvorschlag wurde aktualisiert. Öffne ihn erneut.');
      const current = mailDecision(pending,{time,endTime},calendarRefresh.events,freshRows);
      const appeared = mailDecision(pending,{title:record.title,date:record.date,time:record.time,endTime:record.endTime,location:record.location},calendarRefresh.events,freshRows);
      const selected = local.find(event => event.row.id === targetId);
      if (!current || !appeared || snapshotMatches(current) !== snapshotMatches(decision)) {
        throw userError('Die vorhandenen Termine haben sich geändert. Öffne den Vorschlag erneut.');
      }
      if (selected) {
        if (!record.time) throw userError('Ergänze zuerst die bestätigte Uhrzeit aus der Mail.');
        if (!current.matches.some(event => event.row?.id === selected.row.id && event.row.revision === selected.row.revision)) {
          throw userError('Der Termin hat sich geändert. Öffne den Vorschlag erneut.');
        }
        if (appeared.matches.some(event => event.key !== selected.key && event.linked)) {
          throw userError('Ein anderer Termin ist bereits mit dem Vorschlag verknüpft.');
        }
      } else {
        const explicitNew = targetId === '__new__' && separate && canKeepSeparate(current) && canKeepSeparate(appeared);
        if ((matches.length || current.matches.length || appeared.matches.length) && !explicitNew) {
          throw userError('Ein passender Termin existiert bereits. Prüfe zuerst, ob es derselbe Eintrag ist.');
        }
        if (explicitNew && appeared.matches.some(event => !current.matches.some(previous => previous.key === event.key))) {
          throw userError('Durch deine Änderungen gibt es einen weiteren passenden Termin. Öffne den Vorschlag erneut.');
        }
      }
      const result = await decideSuggestion(id, selected ? 'update' : 'create', record, selected?.row);
      if (epoch !== ctx.epoch()) return;
      ctx.addRecord(result.record);
      closeDialog();
      ctx.notify(selected ? 'Bestehender Termin abgeglichen. Kein zweiter Eintrag erstellt.' : 'Termin im Kalender gespeichert.');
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
      else if ('suggestion' in data) await openSuggestion(data.suggestion);
      else if ('suggestionDismiss' in data) {
        const epoch = ctx.epoch();
        await decideSuggestion(data.suggestionDismiss, 'dismiss');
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

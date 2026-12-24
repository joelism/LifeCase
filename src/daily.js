import { archive, findRecord, message, records, saveImportedMail, saveIntakeRecordOutcome, findIntakeRecord, saveRecord, storeImportedOriginal, userError } from './backend.js';
import { connection } from './connections-api.js';
import { expandEvents, providers } from './connected-model.js';
import { dailyData, decideSuggestion, reviewedMailKeys, setDailyRules } from './daily-api.js';
import { activeMailSuggestions, automaticMailAppointments, buildDecisionInbox, exactMailEvent, recentMailAppointments } from './decision-inbox-model.js';
import { itemsOf } from './daily-views.js';
import { closeDialog, errorAt, openDialog, openRecord } from './editor.js';
import { icon } from './icons.js';
import { isActive, MAX_FILE, nameOf, sectionOf, sha256, shiftDate, showDate, today } from './model.js';
import { button, esc, options } from './ui.js';
import { appointmentSuggestionLocation, detectAppointments } from '../supabase/functions/lifecase-connect/appointment-intake.js';
import { documentDeadlines, scanDossiers, scanPlanMode, scanShifts, planMatches, planSlotKey, planDuration } from './scan-intake.js';
import { isDeadlineOnlyLine } from './deadline-drafts.js';
import { scanIdentity, resolveLegacyScanReplay, intakeReplayMessage } from './persistence-model.js';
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
  const activeSuggestions = () => activeMailSuggestions(state.suggestions,today());
  let verifiedAutoKeys=new Set(), autoSignature='', autoPending='', autoSerial=0, autoChecked=0;
  const automaticImports = () => recentMailAppointments(ctx.rows()).filter(row=>verifiedAutoKeys.has(row.fields.intakeKey));
  async function refreshAutomaticImports(rows=ctx.rows()) {
    const recent=recentMailAppointments(rows);
    const keys=[...new Set(recent.map(row=>row.fields.intakeKey))].sort();
    const signature=keys.join('|');
    // Most synchronizations have no new imports. Do not rerender an empty
    // notification or issue any request; the normal sync renders the page.
    if(!keys.length){++autoSerial;verifiedAutoKeys=new Set();autoSignature='';autoPending='';autoChecked=Date.now();return;}
    if(autoPending===signature || signature===autoSignature && Date.now()-autoChecked<120000) return;
    const oldSignature=[...verifiedAutoKeys].sort().join('|');
    const serial=++autoSerial, epoch=ctx.epoch();
    autoPending=signature;
    // Do not mislabel a manual acceptance while its exact key is being checked.
    verifiedAutoKeys=new Set([...verifiedAutoKeys].filter(key=>keys.includes(key)));
    try {
      const reviewed=await reviewedMailKeys(keys);
      if(epoch!==ctx.epoch() || serial!==autoSerial)return;
      verifiedAutoKeys=new Set(automaticMailAppointments(recent,reviewed).map(row=>row.fields.intakeKey));
      autoSignature=signature;autoChecked=Date.now();
    } catch {
      if(epoch!==ctx.epoch() || serial!==autoSerial)return;
      verifiedAutoKeys=new Set();autoSignature='';autoChecked=0;
    } finally {
      if(epoch===ctx.epoch() && serial===autoSerial){
        autoPending='';
        if(oldSignature!==[...verifiedAutoKeys].sort().join('|') && ['Übersicht','Tagesbrief'].includes(ctx.view())) ctx.render();
      }
    }
  }
  let lastLoad = 0;
  let pendingLoad = null;
  let listBusy = false;
  let reviewing = false;
  const activeLists = () => ctx.rows().filter(row => sectionOf(row) === 'Einkaufen' && isActive(row));
  const currentList = () => activeLists().find(row => row.id === state.listId) ?? activeLists()[0];
  const refreshView = () => { if (['Terminprüfung','Übersicht','Tagesbrief','Entscheidungen'].includes(ctx.view())) ctx.render(); };
  function reset() { ++autoSerial;verifiedAutoKeys=new Set();autoSignature='';autoPending='';autoChecked=0;lastLoad = 0; pendingLoad = null; listBusy = false; reviewing = false; Object.assign(state, initial()); }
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
    const creationId=existing?undefined:crypto.randomUUID();
    const form = openDialog(existing ? 'Einkaufsliste benennen' : 'Einkaufsliste anlegen',
      input('title', 'Name', existing ? nameOf(existing) : '', 'maxlength="80" required autofocus') + failureBox,
      button('Abbrechen', 'close') + submit('Speichern'), true).querySelector('form');
    onSubmit(form, async fields => {
      const title = String(fields.get('title') ?? '').trim();
      if (!title) throw userError('Gib der Einkaufsliste einen Namen.');
      const epoch = ctx.epoch();
      if (existing) await changeList(existing.id, row => ({ ...row.fields, title }));
      else {
        const created = await saveRecord('Einkaufen', { title, items: [] },null,creationId);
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
  const planReviewSnapshot = (current, fields) => {
    const match=planMatches(current,fields);
    return JSON.stringify([match.same,match.alternatives,match.inactiveSame].map(group=>group.map(row=>[row.id,row.revision]).sort((a,b)=>a[0].localeCompare(b[0]))));
  };
  const planFields = row => ({
    title:row.title || 'Schicht',date:row.date,time:row.time,endTime:row.endTime,
    endDate:row.endTime && row.endTime<row.time ? shiftDate(row.date,1) : '',
    kind:row.kind || 'Schicht',status:'Offen',location:row.location || '',notes:row.evidence || '',
  });
  function beginScan(mode) {
    const plan = mode === 'plan';
    const body = '<div class="form-grid"><label class="input-wrap wide">Foto aufnehmen<input name="camera" type="file" accept="image/*" capture="environment"></label>' +
      (plan ? '<label class="input-wrap wide">Foto, Screenshot oder PDF mit Text auswählen<input name="image" type="file" accept="image/*,application/pdf,.pdf"></label>' : '<label class="input-wrap wide">Foto oder Screenshot auswählen<input name="image" type="file" accept="image/*"></label>') +
      input('reference', 'Bezugsdatum', today(), 'required', 'date') +
      (plan ? '<label class="input-wrap">Art des Plans<select name="team"><option value="">Meine Schichten</option><option value="team">Teamplan</option></select></label>' +
        input('employee', 'Name im Teamplan', '', 'maxlength="80" placeholder="Vor- oder Nachname wie im Plan"') : '') +
      '<label class="input-wrap wide">Text einfügen<textarea name="text" rows="3" maxlength="24000" placeholder="Optional, wenn du den Text bereits hast"></textarea></label></div>' +
      '<p class="hint">'+(plan ? 'Fotos und PDFs mit vorhandener Textschicht werden lokal gelesen. Bilder in PDFs werden nicht automatisch erkannt. Im Prüfbereich kannst du die Originaldatei optional ablegen.' : 'Das Foto wird auf diesem Gerät gelesen. Beim Speichern wird es deinem privaten Dokumentenspeicher hinzugefügt.')+'</p>' +
      '<p class="scan-progress hint" role="status"></p>' + failureBox;
    const form = openDialog(plan ? 'Arbeitsplan hochladen' : 'Dokument scannen', body, button('Abbrechen', 'close') +
      submit(plan ? 'Schichten erkennen und übernehmen' : 'Texterkennung starten', 'camera'), true).querySelector('form');
    onSubmit(form, async fields => {
      const camera = fields.get('camera');
      const image = fields.get('image');
      const file = camera?.size ? camera : image?.size ? image : null;
      const text = String(fields.get('text') ?? '').trim();
      if (!file && !text) throw userError('Wähle eine Datei aus oder füge den Text ein.');
      if (file && file.size > MAX_FILE) throw userError('Die Datei darf höchstens 25 MB gross sein.');
      const isPDF=Boolean(plan && file && (file.type==='application/pdf'||/\.pdf$/i.test(file.name)));
      if(isPDF && file.size>10*1024*1024) throw userError('Ein Arbeitsplan als PDF darf für das Lesen höchstens 10 MB gross sein.');
      const reference = String(fields.get('reference') ?? '');
      if (!hasRealDate(reference)) throw userError('Wähle ein gültiges Bezugsdatum.');
      const team = fields.get('team') === 'team';
      const employee = String(fields.get('employee') ?? '').trim();
      if (team && !employee) throw userError('Gib den Namen ein, der im Plan bei deinen Schichten steht.');
      const epoch = ctx.epoch();
      const progress = form.querySelector('.scan-progress');
      let warned = '';
      let result = { text, lines: [] };
      if (isPDF && !text) {
        progress.textContent='PDF-Text wird lokal gelesen …';
        try {
          const { pdfEvidence }=await import('./document-pdf.js');
          const extracted=await pdfEvidence(file);
          const fullText=extracted.pages.map(page=>page.text).join('\n');
          result={text:fullText.slice(0,24000),lines:[]};
          warned=result.text.trim()
            ? 'Der PDF-Text kann bei Tabellen Spalten verschieben. Prüfe alle Angaben und die Vollständigkeit.'+
              (extracted.limited?' Es wurden höchstens 25 Seiten gelesen.':'')+(fullText.length>24000?' Der Text wurde auf 24’000 Zeichen begrenzt.':'')
            : 'Dieses PDF enthält keinen lesbaren Text. Wähle die Seite als Bild oder ergänze die Schichten von Hand.';
        } catch {
          warned='Das PDF konnte nicht lokal gelesen werden. Wähle die Seite als Bild oder ergänze die Schichten von Hand.';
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
        const scan = { plan:true,file,reference,candidates:match.candidates,warned,isPDF,epoch,result,base,team,employee,
          needsIdentity:match.needsIdentity,issues:match.issues,activeForm:form };
        const existing=await records();
        if(epoch!==ctx.epoch()||!form.isConnected||!form.closest('dialog').open) return;
        scan.existing=existing;
        const conflict=match.candidates.some(c=>{const found=planMatches(existing,planFields(c));return found.alternatives.length||found.inactiveSame.length;});
        if(!warned&&!conflict&&!isPDF&&match.automatic) {
          const shifts=match.candidates.map(c=>({...planFields(c),planSnapshot:planReviewSnapshot(existing,planFields(c))}));
          if(shifts.every(c=>planMatches(existing,c).same.length)) { closeDialog();ctx.notify('Diese Schichten stehen bereits im Kalender.');return; }
          progress.textContent='Eindeutige Schichten werden eingetragen …';
          await persistPlan(scan,shifts,false);
          return;
        }
        if(conflict&&!scan.warned) scan.warned='Zu diesem Plan gibt es bereits Einträge. Prüfe, welche Schichten gelten; archivierte oder nicht offene Einträge werden nicht automatisch neu angelegt.';
        if(scan.needsIdentity&&!scan.warned) scan.warned='Welche Zeile im Arbeitsplan ist deine? Gib deinen Namen wie im Plan ein oder ergänze die Schichten von Hand.';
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
    const title = scan.plan ? 'Schicht' : 'Termin aus Dokument';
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
    const issuesBlock=scan.plan ? '<div id="scan-issues" aria-live="polite"></div>' : '';
    const body = (scan.warned ? '<p class="banner">' + esc(scan.warned) + '</p>' : '') + issuesBlock +
      '<p>' + (scan.candidates.length ? 'Prüfe die erkannten Angaben und entferne Einträge, die du nicht übernehmen möchtest.' :
        'Es wurden keine eindeutigen Angaben erkannt. Du kannst einen Eintrag ergänzen oder das Foto als Dokument ablegen.') + '</p>' +
      input('location', scan.plan ? 'Filiale / Ort der Schichten' : 'Ort', scan.candidates.find(row => row.location)?.location ?? '', 'maxlength="120"') +
      folder + contextHint + who + '<div id="scan-rows"></div>' + (scan.plan ? '<div id="scan-breaks" aria-live="polite"></div>' : '') +
      '<div class="actions">' + button(scan.plan ? 'Schicht hinzufügen' : 'Termin hinzufügen', 'scan-add-line', '', 'plus') +
      (scan.plan ? button('Pause hinzufügen','scan-add-pause','','plus') + button('Termin hinzufügen','scan-add-appointment','','plus') : button('Frist hinzufügen','scan-add-deadline','','plus')) + '</div>' +
      (scan.file ? '<label class="check"><input type="checkbox" name="keepOriginal" checked> Originaldatei im privaten Dokumentenspeicher ablegen</label>' : '') + failureBox;
    const form = openDialog(scan.plan ? 'Schichten prüfen' : 'Dokument und Angaben prüfen', body, button('Abbrechen', 'close') + (scan.plan ? '' : button('Später in Entscheidungen prüfen','scan-defer','','calendar')) +
      submit('In LifeCase speichern'), true).querySelector('form');
    if(scan.plan) scan.activeForm=form;
    const rows = form.querySelector('#scan-rows');
    const add = (row = {}) => {
      if (rows.children.length >= 31) return;
      const card = document.createElement('fieldset');
      card.className = 'scan-line form-grid';
      const due = row.kind === 'Frist';
      card.dataset.scanKind = scan.plan ? (['Schicht','Pause','Termin'].includes(row.kind) ? row.kind : 'Schicht') : due ? 'Frist' : 'Termin';
      card.dataset.evidence = row.evidence || '';
      card.innerHTML = '<legend>' + card.dataset.scanKind + '</legend>' +
        (scan.plan ? '<label class="input-wrap wide">Art des Eintrags<select name="planKind">'+
          options([['Schicht','Schicht'],['Pause','Pause'],['Termin','Termin']],card.dataset.scanKind)+'</select></label>' : '') +
        (row.evidence ? '<blockquote class="mail-content wide">' + esc(row.evidence) + '</blockquote>' : '') +
        (due && !row.date ? '<p class="hint wide">Das Fristdatum ist nicht eindeutig. Welches Datum gilt?</p>' : '') +
        input('title', 'Titel', row.title || (due ? 'Frist aus Schreiben' : scan.plan && card.dataset.scanKind==='Pause' ? 'Pause' : scan.plan && card.dataset.scanKind==='Termin' ? 'Termin aus Arbeitsplan' : title), 'maxlength="160" required') +
        input('date', due ? 'Fristdatum' : 'Datum', row.date || (due ? '' : scan.reference), 'required', 'date') +
        (due ? '' : input('time', 'Von', row.time, scan.plan ? 'required' : '', 'time') +
          input('endTime', 'Bis', row.endTime, scan.plan ? 'required' : '', 'time')) +
        (scan.plan ? '<div data-plan-choice class="wide"></div>'+
          '<div data-plan-location class="wide"'+(card.dataset.scanKind==='Termin'?'':' hidden')+'>'+
          input('planLocation','Ort des Termins (optional)',row.location||'','maxlength="120"')+'</div>' : '') + '<button type="button" class="text-button" data-scan-remove-line>' + icon('close', 16) + 'Eintrag entfernen</button>';
      rows.append(card);
      showPlanChoice(card);
    };
    function valuesOf(card) {
      const get = name => card.querySelector('[name="' + name + '"]')?.value.trim() ?? '';
      return { title: get('title'), date: get('date'), time: get('time'), endTime: get('endTime') };
    }
    function showPlanChoice(card) {
      if(!scan.plan) return;
      const target=card.querySelector('[data-plan-choice]');
      const {title,date,time,endTime}=valuesOf(card);
      if(!hasRealDate(date)||!clock.test(time)||!clock.test(endTime)||time===endTime) {
        delete card.dataset.planKey;delete card.dataset.planSnapshot;target.innerHTML='';return;
      }
      const fields={title,date,time,endTime,kind:card.dataset.scanKind};
      const match=planMatches(scan.existing || [],fields);
      const snapshot=planReviewSnapshot(scan.existing || [],fields);
      const key=planSlotKey(fields);
      if(card.dataset.planKey===key&&card.dataset.planSnapshot===snapshot) return;
      card.dataset.planKey=key;card.dataset.planSnapshot=snapshot;
      const display=row=>nameOf(row)+' · '+row.fields.time+'–'+row.fields.endTime+
        (row.fields.location?' · '+row.fields.location:'');
      if(match.same.length){
        target.innerHTML='<p class="hint">Bereits eingetragen: '+esc(display(match.same[0]))+'. Wird nicht erneut angelegt.</p>';
      } else if(match.inactiveSame.length){
        target.innerHTML='<p class="hint">Ein passender Eintrag ist archiviert, abgesagt oder nicht mehr offen: '+esc(display(match.inactiveSame[0]))+'. Wird nicht neu angelegt. Bei Bedarf den bestehenden Eintrag im Kalender prüfen.</p>';
      } else if(match.alternatives.length){
        target.innerHTML='<label class="input-wrap wide">Bestehende Schicht an diesem Datum – was soll geschehen?'+
          '<select name="planAction" required>'+options([['','Bitte Entscheidung wählen'],
            ...match.alternatives.map(row=>['replace:'+row.id,'Ersetzen: '+display(row)]),
            ['separate','Als separate Schicht hinzufügen'],['skip','Nicht übernehmen']], '')+'</select></label>';
      } else target.innerHTML='';
    }
    function showIssues(){
      const target=form.querySelector('#scan-issues');
      if(!target) return;
      target.innerHTML=(scan.issues||[]).map(issue=>'<p class="hint">'+esc(issue.reason)+(issue.line?'<br>'+esc(issue.line):'')+'</p>').join('');
    }
    const workdayPreview = form.querySelector('#scan-breaks');
    function showBreaks() {
      if (!workdayPreview) return;
      const shifts = [...rows.children].map((card, i) => {
        const fields = valuesOf(card);
        return { ...fields,row:{id:i,fields},kind:card.dataset.scanKind,state:'Offen',
          endDate:hasRealDate(fields.date)&&clock.test(fields.endTime)&&clock.test(fields.time)&&fields.endTime<fields.time?shiftDate(fields.date,1):'' };
      }).filter(item => item.title && hasRealDate(item.date));
      workdayPreview.innerHTML = shiftWorkdays(shifts).map(item => '<p><span class="workday-break">' +
        icon('sun', 14) + esc(showDate(item.date) + ' · ' + lunchLabel(item.lunch)) + '</span></p>').join('');
    }
    scan.candidates.forEach(add);
    if (!scan.candidates.length && !scan.file && !scan.needsIdentity && !scan.plan) add();
    rows.addEventListener('change',event=>{
      const card=event.target.closest('.scan-line');
      if(card && scan.plan && event.target.name==='planKind'){
        const defaults={Schicht:'Schicht',Pause:'Pause',Termin:'Termin aus Arbeitsplan'};
        const next=event.target.value;
        if(Object.hasOwn(defaults,next)){
          const title=card.querySelector('[name="title"]');
          if(title.value===defaults[card.dataset.scanKind])title.value=defaults[next];
          card.dataset.scanKind=next;
          card.querySelector('legend').textContent=next;
          card.querySelector('[data-plan-location]').hidden=next!=='Termin';
        }
      }
      if(card)showPlanChoice(card);showBreaks();
    });
    showBreaks();showIssues();
    form.addEventListener('click', event => {
      const control = event.target.closest('button');
      if (control?.hasAttribute('data-scan-add-line')) add();
      if (control?.hasAttribute('data-scan-add-pause')) add({kind:'Pause'});
      if (control?.hasAttribute('data-scan-add-appointment')) add({kind:'Termin'});
      if (control?.hasAttribute('data-scan-add-deadline')) add({kind:'Frist'});
      if (control?.hasAttribute('data-scan-find-employee')) {
        const employee = form.elements.scanEmployee.value.trim();
        const found = scanShifts(scan.result,scan.base,{employee,team:true,today:today()});
        if (!found.candidates.length) { ctx.notify('Ich kann diesen Namen und die Daten nicht sicher zuordnen. Prüfe die Schreibweise oder ergänze deine Schichten.'); return; }
        rows.replaceChildren();
        scan.issues=found.issues;showIssues();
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
        const duration=scan.plan?planDuration({date,time,endTime,endDate}):null;
        if(scan.plan && duration===null) throw userError('Diese Uhrzeit ist nicht eindeutig (z.B. aufgrund der Zeitumstellung). Wähle eine eindeutige Start- und Endzeit.');
        if(scan.plan && card.dataset.scanKind==='Schicht' && duration>16*60) throw userError('Eine Schicht über 16 Stunden bitte manuell im Kalender prüfen.');
        if(scan.plan && card.dataset.scanKind!=='Schicht' && endDate) throw userError('Prüfe die Endzeit für Pause oder Termin. Nur eine Arbeitsschicht kann hier über Mitternacht laufen.');
        const record={title,date,time,endTime,endDate,
          location:scan.plan&&card.dataset.scanKind==='Termin'?(card.querySelector('[name="planLocation"]')?.value.trim()||''):location,
          kind:card.dataset.scanKind,status:'Offen',notes:card.dataset.evidence || ''};
        if(scan.plan){
          showPlanChoice(card);
          record.planSnapshot=card.dataset.planSnapshot;
          record.planAction=card.querySelector('[name="planAction"]')?.value || '';
        }
        return record;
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
  async function persistPlan(scan,candidates,keepOriginal){
    // Recheck all intended actions before saving any. A changed calendar on
    // another device must reopen review rather than create an accidental shift.
    const active=()=>scan.epoch===ctx.epoch()&&scan.activeForm?.isConnected&&scan.activeForm.closest('dialog')?.open;
    const fresh=await records();
    if(!active()) return;
    const operations=[],seen=new Map(),targets=new Set();
    let existing=0,inactive=0;
    for(const candidate of candidates){
      const {planAction='',planSnapshot,...record}=candidate;
      const key=planSlotKey(record);
      if(seen.has(key)){
        if(seen.get(key)!==planAction) throw userError('Derselbe Zeitabschnitt hat unterschiedliche Entscheidungen. Prüfe die Einträge.');
        existing++;continue;
      }
      seen.set(key,planAction);
      if(planAction==='skip') continue;
      const match=planMatches(fresh,record);
      if(planSnapshot!==planReviewSnapshot(fresh,record)) throw userError('Dein Kalender hat sich geändert. Öffne den Arbeitsplan erneut, bevor du etwas übernimmst.');
      if(match.same.length){existing++;continue;}
      if(match.inactiveSame.length){inactive++;continue;}
      let target=null;
      if(planAction.startsWith('replace:')){
        target=match.alternatives.find(row=>row.id===planAction.slice(8));
        if(!target) throw userError('Die gewählte Schicht ist nicht mehr zum Ersetzen verfügbar.');
        if(targets.has(target.id)) throw userError('Du kannst dieselbe Schicht nicht zweimal ersetzen.');
        targets.add(target.id);
      } else if(match.alternatives.length && planAction!=='separate'){
        throw userError('Wähle für jede abweichende Schicht ausdrücklich Ersetzen, separat hinzufügen oder nicht übernehmen.');
      }
      operations.push({record,key,target});
    }
    let documentRow;
    if(keepOriginal&&scan.file){
      const fingerprint=await sha256(scan.file);
      if(!active()) return;
      documentRow=await saveImportedMail({title:'Arbeitsplan · '+scan.file.name.slice(0,180),kind:'Dokument',date:scan.reference,
        source:'Arbeitsplan',scanType:'plan',externalKey:'scan:'+fingerprint+':plan'});
      if(!active()) return;
      const item=await storeImportedOriginal(documentRow,new File([scan.file],scan.file.name.slice(0,245)||'Arbeitsplan',{type:scan.file.type}));
      if(scan.epoch!==ctx.epoch()) return;
      ctx.addFile(item);ctx.addRecord(documentRow);
    }
    let saved=0,changed=0;
    try{
      for(const {record,key,target} of operations){
        const intakeKey='plan-v2:'+await sha256(new Blob([key]));
        const linked=documentRow?[documentRow.id]:[];
        if(!active()) return;
        let row;
        if(target){
          const previous=target.fields;
          const relatedIds=[...new Set([...(Array.isArray(previous.relatedIds)?previous.relatedIds:[]),...linked])];
          const notes=record.notes&&!String(previous.notes||'').includes(record.notes)
            ? [previous.notes,'Arbeitsplan: '+record.notes].filter(Boolean).join('\n').slice(0,24000)
            : previous.notes;
          // Retain existing title/location unless the reviewer explicitly typed
          // replacements, and preserve all other fields/links and source lineage.
          row=await saveRecord('Kalender',{...previous,date:record.date,time:record.time,endTime:record.endTime,endDate:record.endDate,
            ...(record.title!=='Schicht'?{title:record.title}:{}),...(record.location?{location:record.location}:{}),
            ...(notes?{notes}:{}),relatedIds},target);
          changed++;
        } else {
          const outcome=await saveIntakeRecordOutcome({...record,intakeKey,intakeSource:'Arbeitsplan',relatedIds:linked});
          row=outcome.record;
          // New key is independent of the screenshot. Old, archived or edited
          // replays must not silently appear as a successful new insertion.
          if(!isActive(row)||planSlotKey(row.fields)!==key||(row.fields.status||'Offen')!=='Offen')
            throw userError('Dieser Zeitabschnitt gehört zu einem früheren, inzwischen geänderten oder archivierten Eintrag. Prüfe den Kalender.');
          if(outcome.created)saved++;else existing++;
        }
        if(scan.epoch!==ctx.epoch()) return;
        ctx.addRecord(row);
      }
    } catch(error){
      if(scan.epoch===ctx.epoch()&&(saved||changed)) ctx.notify('Bis zum Fehler übernommen: '+saved+' neu, '+changed+' aktualisiert. Prüfe den Kalender vor einem erneuten Import.');
      throw error;
    }
    if(!active()) return;
    closeDialog();
    const counts=[saved?saved+(saved===1?' neuer Eintrag':' neue Einträge'):'',changed?changed+(changed===1?' aktualisierte Schicht':' aktualisierte Schichten'):'',existing?existing+' bereits vorhanden':'',inactive?inactive+(inactive===1?' nicht offener Eintrag unverändert':' nicht offene Einträge unverändert'):''].filter(Boolean);
    ctx.notify(saved===1&&!changed&&!existing&&!inactive?'Ein Eintrag wurde im Kalender gespeichert.':counts.length?counts.join(' · ')+'.':documentRow?'Originaldatei abgelegt.':'Keine Einträge geändert.');
    if(saved||changed)ctx.showCalendarDate(operations[0].record.date,operations.every(op=>op.record.kind==='Schicht')?'Schicht':'');
    else if(documentRow)openRecord(documentRow.id,ctx);
  }
  async function persistScan(scan, records, keepOriginal, caseId) {
      if(scan.plan) return persistPlan(scan,records,keepOriginal);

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
      let saved = 0, replayed=0;
      const prepared=[];
      for (const record of records) {
        const type = record.kind === 'Frist' ? 'frist:' + await sha256(new Blob([record.title, record.notes])) : scan.plan ? 'plan' : 'document';
        const legacyKey = ['scan', type, fingerprint, record.date, record.time, record.endTime].join(':');
        const intakeKey='scan-v2:'+await sha256(new Blob([scanIdentity(record,fingerprint,scan.plan)]));
        if (scan.epoch !== ctx.epoch()) return;
        prepared.push({legacyKey,fields:{...record,...(caseId?{caseIds:[caseId]}:{}),intakeKey,
          intakeSource:scan.plan?'Arbeitsplan':'Kamera-Scan',relatedIds:documentRow?[documentRow.id]:[]}});
      }
      // Look up each old key once. An existing old key with different details
      // must not suppress this item or create another appointment without review.
      const legacyRows=new Map();
      for (const item of prepared) {
        if (scan.epoch !== ctx.epoch()) return;
        if (!legacyRows.has(item.legacyKey)) legacyRows.set(item.legacyKey,await findIntakeRecord(item.legacyKey));
      }
      for (const item of prepared) {
        const old=legacyRows.get(item.legacyKey);
        const disposition=resolveLegacyScanReplay(old,item.fields,prepared.filter(x=>x.legacyKey===item.legacyKey).map(x=>x.fields));
        if (disposition==='conflict') throw userError(intakeReplayMessage(old));
      }
      for (const item of prepared) {
        if (scan.epoch !== ctx.epoch()) return;
        const old=legacyRows.get(item.legacyKey);
        const disposition=resolveLegacyScanReplay(old,item.fields,prepared.filter(x=>x.legacyKey===item.legacyKey).map(x=>x.fields));
        if (disposition==='replay') { ctx.addRecord(old); replayed++; continue; }
        const outcome=await saveIntakeRecordOutcome(item.fields);
        if (scan.epoch !== ctx.epoch()) return;
        ctx.addRecord(outcome.record);
        if (outcome.created) saved++; else replayed++;
      }
      closeDialog();
      const counts=replayed?[saved?saved+' neu gespeichert.':'',replayed+' waren bereits vorhanden; nicht doppelt angelegt.'].filter(Boolean).join(' '):saved?(saved===1?'Ein Eintrag wurde':saved+' Einträge wurden')+' im Kalender gespeichert.':'';
      ctx.notify(counts || 'Foto im privaten Dokumentenspeicher abgelegt.');
      if (saved||replayed) ctx.showCalendarDate(records[0].date, scan.plan ? 'Schicht' : '');
      else if (documentRow) openRecord(documentRow.id, ctx);
  }
  const decisionClock = item => showDate(item.date) +
    (item.time ? ' ' + item.time : ' (Uhrzeit offen)') + (item.endTime ? ' bis ' + item.endTime : '');
  const describeDecisionEvent = item => item.title + ' · ' + decisionClock(item) + ' · ' + item.source +
    (item.location ? ' · ' + item.location : '');
  const isReviewedLocalEvent = event => event.row && sectionOf(event.row) === 'Kalender';
  const mailDecision = (item, update = {}, external = ctx.externalEvents?.() || [], currentRows = ctx.rows()) => buildDecisionInbox({
    rows: currentRows, external,
    suggestions: [{...item,details:{...item.details,...update}}],today:today(),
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
    const item = activeSuggestions().find(row => row.id === id);
    if (!item) { ctx.notify('Dieser Terminvorschlag ist nicht mehr offen.'); return false; }
    const data = {...item.details,location:appointmentSuggestionLocation(item.details)};
    const time = clock.test(correctedTime) ? correctedTime : data.time;
    const endTime = time === data.time ? data.endTime : '';
    reviewing = true;
    let sources;
    try { sources = await mailCalendars(data.date); }
    finally { if (epoch === ctx.epoch()) reviewing = false; }
    if (epoch !== ctx.epoch()) return false;
    const decision = mailDecision(item, {time,endTime,location:data.location},sources.events);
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
    const editor = canSubmit ? '<div class="form-grid appointment-mail-editor">' + input('title', local.length ? 'Titel (nur neuer Eintrag)' : 'Titel', data.title, 'maxlength="250" required') +
      input('date', 'Datum', data.date, 'required', 'date') + input('time', 'Um', time, '', 'time') +
      input('endTime', 'Bis', endTime, '', 'time') + '<label class="input-wrap wide">Ort oder Adresse<textarea name="location" rows="2" maxlength="250">' + esc(data.location) + '</textarea></label>' + (data.location && !item.details.location ? '<p class="hint wide">Adresse aus der E-Mail übernommen.</p>' : '') + '</div>' :
      '<p class="hint">' + (sources.incomplete ? 'Mindestens ein verbundener Kalender konnte nicht abgeglichen werden. Aktualisiere die Vorschläge und versuche es erneut.' : noWrite ? 'Absage oder Änderung ist nicht eindeutig bestätigt. LifeCase ändert oder löscht keinen Termin. Prüfe die E-Mail und den Kalender.' :
      'LifeCase erstellt keinen Ersatztermin. Prüfe den bestehenden Eintrag direkt in seinem Kalender.') + '</p>';
    const form = openDialog('Terminvorschlag prüfen', (decision.changed ? '<p class="banner">Mögliche Terminänderung. Bis zu deiner Bestätigung bleibt der bisherige Termin unverändert.</p>' : '') +
      (data.reason && !decision.changed ? '<p class="hint">' + esc(data.reason) + '</p>' : '') +
      '<p class="hint">Quelle: ' + esc(decision.source) + (/zeitzone/i.test(data.reason || '') ? ' · Zeitzone nicht eindeutig, bitte die Schweizer Ortszeit prüfen' : ' · Zeitangaben in Schweizer Ortszeit') + '</p><p class="mail-content">' + esc(data.evidence) + '</p>' +
      (choose && canSubmit ? '<div class="form-grid">' + choose + '</div>' : '') + comparison + editor + failureBox,
      button('Vorschlag verwerfen', 'suggestion-dismiss', item.id, 'close') +
      (canSubmit ? submit(local.length ? 'Ausgewählte Entscheidung bestätigen' : 'Im Kalender speichern') :
        button('Tag im Kalender öffnen', 'decision-day', data.date, 'calendar')), true).querySelector('form');
    if (canSubmit && local.length) {
      const select = form.elements.targetId, confirm = form.querySelector('[type=submit]');
      const syncChoice = () => { confirm.disabled = !select.value; };
      syncChoice();
      select.addEventListener('change', syncChoice);
      select.addEventListener('invalid', () => { select.scrollIntoView({block:'center'}); select.focus({preventScroll:true}); });
      select.scrollIntoView({block:'nearest'});
    }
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
      const pending = activeSuggestions().find(row => row.id === id);
      if (!pending || state.error) throw userError('Der Vorschlag ist nicht mehr offen oder konnte nicht geprüft werden.');
      if (calendarRefresh.incomplete) throw userError('Der verbundene Kalender konnte nicht geprüft werden. Versuche es erneut.');
      if (JSON.stringify(pending.details) !== JSON.stringify(item.details)) throw userError('Der Mailvorschlag wurde aktualisiert. Öffne ihn erneut.');
      const current = mailDecision(pending,{time,endTime,location:data.location},calendarRefresh.events,freshRows);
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
  return { state, activeSuggestions, automaticImports, refreshAutomaticImports, reset, load, reviewSuggestion, click, submitPage, changeList };
}

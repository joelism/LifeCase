import { archive, findRecord, message, records, saveRecord, userError } from './backend.js';
import { calendarRecordTitle } from './calendar-assistant.js';
import { providers } from './connected-model.js';
import { lunchLabel } from './workday.js';
import { linkedMeetingTasks, matchingMeetingTasks, meetingContext, meetingDraft, meetingTaskIdentity, validMeetingDate } from './meeting-review.js';
import { meetingProtocolId, persistMeetingReview } from './meeting-save.js';
import { closeDialog, editRecord, errorAt, openDialog } from './editor.js';
import { icon } from './icons.js';
import { CH_ZONE, isActive, nameOf, sectionOf, shiftDate, showDate, today, value } from './model.js';
import { preparationCases } from './preparation-links.js';
import { followUpDefaults, isOpenTask, isPlanningTask, preparationContext, preparationForRow, preparationSource, weekPlan } from './planning.js';
import { button, empty, esc, jump, options, tag } from './ui.js';
import { heading } from './views.js';

const listOf = row => Array.isArray(row?.fields?.items) ? row.fields.items : [];
const itemName = entry => entry.external?.title ?? calendarRecordTitle(entry.row);
const eventKey = event => [event.provider, event.id, event.date].join('|');
const weekdays = new Intl.DateTimeFormat('de-CH', { weekday: 'short', timeZone: CH_ZONE });
const calendarSymbols = { Schicht: 'clock', Pause: 'sun', Frist: 'flag', Wiedervorlage: 'flag', Aufgabe: 'tasks', Arztzeugnis: 'badge', Rezept: 'file', Erinnerung: 'bell' };
const dateLabel = day => weekdays.format(new Date(day + 'T12:00:00Z'));

const shortDate = new Intl.DateTimeFormat('de-CH',{day:'numeric',month:'short',timeZone:CH_ZONE});
const headingDate = date => shortDate.format(new Date(date + 'T12:00:00Z'));
const workCategories = new Set(['Arbeit','Ausbildung']);
const laneLabels = { work:'Arbeit', appointments:'Termine', tasks:'Aufgaben' };
function weekLane(item, dossiers) {
  if (['Aufgabe','Frist','Wiedervorlage','Erinnerung','Arztzeugnis','Rezept'].includes(item.kind)) return 'tasks';
  if (item.kind === 'Schicht' || item.kind === 'Pause' ||
      item.row?.fields?.caseIds?.some?.(id=>workCategories.has(dossiers.get(id)))) return 'work';
  return 'appointments';
}
export function renderWeek(plan, state, allRows, connected) {
  const current = today();
  const dossiers = new Map(allRows.filter(row=>isActive(row)&&sectionOf(row)==='Fälle').map(row=>[row.id,value(row,'category')]));
  const lane = item=>weekLane(item,dossiers);
  const filter = state.filter || 'all';
  const rangeText = headingDate(plan.start) + ' – ' + headingDate(plan.end) +
    (plan.start.slice(0,4) === plan.end.slice(0,4) ? ' ' + plan.end.slice(0,4) : ' ' + plan.start.slice(0,4) + '/' + plan.end.slice(0,4));
  const include = item=>filter==='all'||lane(item)===filter;
  const entry = (item, showDay = false) => {
    const row = item.row;
    const type = lane(item);
    const result = item.shifts ? null : preparationSource(item);
    const prep = result && allRows.find(item => sectionOf(item) === 'Vorbereitung' && isActive(item) && value(item, 'subjectKey') === result.key);
    const action = item.shifts ? 'workday' : row ? 'open' : 'external-open';
    const key = row ? row.id : eventKey(item.external);
    const isTask = row && isOpenTask(row);
    const timeline = item.continuation ? 'Seit ' + showDate(item.continuation.fromDate) + ', ' + item.continuation.fromTime +
      (item.continuation.until ? ' bis ' + item.continuation.until : '') :
      item.time ? [item.time,item.endTime].filter(Boolean).join('–') : '';
    const kind = item.external ? providers[item.external.provider]?.calendar || 'Kalender' : item.kind;
    const info = [showDay && item.date ? showDate(item.date) : '', timeline, kind].filter(Boolean).join(' · ');
    const check = isTask ? '<button type="button" class="planner-check" data-planner-done="' + esc(row.id) + '" aria-label="' +
      esc(nameOf(row) + ' erledigen') + '">' + icon('check', 16) + '</button>' :
      '<span class="planner-entry-icon" aria-hidden="true">' + icon(calendarSymbols[item.kind] || 'calendar', 17) + '</span>';
    const prepareLabel = prep ? (value(prep, 'status') === 'Bereit' ? 'Vorbereitet' : 'Vorbereitung') : 'Vorbereiten';
    return '<article class="planner-entry" data-week-lane="' + type + '">' + check +
      '<button type="button" class="planner-entry-main" data-' + action + '="' + esc(key) +
      '"><strong>' + esc(itemName(item)) + '</strong><small>' + esc(info) + '</small>' +
      (item.lunch ? '<span class="workday-break">' + icon('sun', 14) + esc(lunchLabel(item.lunch)) + '</span>' : '') + '</button>' +
      '<div class="planner-entry-actions">' +
      (item.spacing ? tag(item.spacing, item.spacing === 'Knapp' ? 'amber' : 'rose') : '') +
      (result ? button(prepareLabel, row ? 'planner-prepare' : 'planner-external', key, value(prep || { fields: {} }, 'status') === 'Bereit' ? 'check' : 'tasks') : '') +
      '</div></article>';
  };
  const strip = '<nav class="planner-strip" aria-label="Tage im Wochenblick">' + plan.days.map(day => {
    const visible = day.entries.filter(include);
    const kinds = [...new Set(visible.map(lane))];
    return '<button type="button" data-planner-day="' + day.date + '" aria-label="' + esc(showDate(day.date) + ', ' + visible.length + ' Einträge') +
      '"' + (day.date === current ? ' aria-current="date"' : '') + ' aria-pressed="' + (state.selected === day.date) + '"><span>' +
      esc(dateLabel(day.date)) + '</span><strong>' + Number(day.date.slice(-2)) + '</strong><span class="planner-date-marks" aria-hidden="true">' +
      kinds.map(type=>'<i data-week-lane="' + type + '"></i>').join('') + '</span></button>';
  }).join('') + '</nav>';
  const chosen = state.selected ? plan.days.filter(day=>day.date===state.selected) : plan.days.filter(day=>day.entries.some(include));
  const dayCards = chosen.map(day => {
    const entries = day.entries.filter(include);
    return '<section class="planner-day"><div class="planner-day-heading"><div><h2>' +
      esc(day.date === current ? 'Heute' : dateLabel(day.date) + ', ' + headingDate(day.date)) +
      '</h2>' + (day.date === current ? '<span>' + esc(headingDate(day.date)) + '</span>' : '') + '</div>' +
      jump('Kalender', 'planner-calendar', day.date, 'calendar') + '</div>' +
      (entries.length ? entries.map(item => entry(item)).join('') : empty('calendar', 'Keine passenden Einträge an diesem Tag')) + '</section>';
  }).join('');
  const inboxEntries = plan.inbox.map(row=>({row,kind:'Aufgabe'}));
  const priorityPanel = (title, items, iconName, urgent = false) => !items.length ? '' :
    '<section class="planner-priority' + (urgent ? ' is-overdue' : '') + '"><h2>' + icon(iconName,18) +
    esc(title) + '</h2>' + items.map(item=>entry(item,urgent)).join('') + '</section>';
  const priority = filter==='work'||filter==='appointments' ? '' :
    priorityPanel('Überfällig',plan.late,'flag',true) + priorityPanel('Aufgaben ohne Datum',inboxEntries,'tasks');
  const undo = state.completed ? '<div class="week-undo" role="status"><span>Erledigt · ' + esc(nameOf(state.completed)) + '</span>' +
    button('Rückgängig', 'planner-undo', state.completed.id, 'refresh') + '</div>' : '';
  const filters = [['all','Alles'],...Object.entries(laneLabels)].map(([key,label])=>
    '<button type="button" data-planner-filter="' + key + '" aria-pressed="' + (key === filter) + '">' +
    (key==='all' ? '' : '<i class="planner-lane-dot" data-week-lane="' + key + '" aria-hidden="true"></i>') + esc(label) + '</button>').join('');
  const status = (connected.calendarErrors ?? []).map(error => '<div class="banner" role="status">' + esc(error) + '</div>').join('') +
    (connected.calendarLoading ? '<p class="hint" role="status">Externe Kalender werden geladen …</p>' : '');
  return '<div class="planner-page">' + heading('Meine Woche', button('Aufgabe erfassen', 'planner-new', '', 'plus', 'primary')) +
    '<section class="planner-overview" aria-label="Wochenübersicht"><div class="planner-week-top"><button class="icon-btn" data-planner-step="-7" type="button" aria-label="Vorherige sieben Tage">' +
    icon('left') + '</button><div><small>7-Tage-Übersicht</small><strong>' + esc(rangeText) +
    '</strong></div><button class="icon-btn" data-planner-step="7" type="button" aria-label="Nächste sieben Tage">' + icon('right') +
    '</button></div>' + strip + '<p class="planner-week-summary">' +
    esc(plan.appointments + (plan.appointments === 1 ? ' Termin' : ' Termine') + ' · ' +
      plan.shiftCount + (plan.shiftCount === 1 ? ' Schicht' : ' Schichten') + ' · ' +
      plan.taskCount + (plan.taskCount === 1 ? ' Aufgabe oder Frist' : ' Aufgaben und Fristen')) +
    '</p><div class="planner-shortcuts">' +
    button('Ab heute', 'planner-reset', '', 'left') + button('Monatskalender', 'planner-calendar', state.selected || plan.start, 'calendar') +
    button('Tagesbrief', 'view', 'Tagesbrief', 'sun') + '</div></section>' + status + undo +
    '<div class="planner-filters" aria-label="Einträge filtern">' + filters +
    (state.selected ? '<button class="planner-all-days" type="button" data-planner-day="">Alle Tage</button>' : '') + '</div>' +
    '<div class="planner-layout' + (priority ? ' has-priority' : '') + '">' +
    '<div class="planner-agenda" aria-label="Agenda">' + (dayCards || '<section class="planner-day">' +
      empty('week', 'Keine passenden Einträge in diesen sieben Tagen') + '</section>') +
    '</div>' + (priority ? '<aside class="planner-priorities" aria-label="Aufgaben im Blick">' + priority + '</aside>' : '') + '</div></div>';
}

export function makePlanner(ctx) {
  const state = { start: today(), selected: '', filter: 'all', completed: null, custom: false };
  const saving = new Set();
  function reset() { state.start = today(); state.selected = ''; state.filter = 'all'; state.completed = null; state.custom = false; saving.clear(); }

  async function openMeeting(source, caseId) {
    if (!validMeetingDate(source?.date) || source.date > today()) return;
    const owner = ctx.owner();
    if (!owner) return;
    const epoch = ctx.epoch();
    const opener = document.querySelector('#dialog form');
    const id = await meetingProtocolId(owner,source);
    if (epoch !== ctx.epoch() || (opener && !opener.isConnected)) return;
    const previous = ctx.rows().find(row => row.id === id && sectionOf(row) === 'Gespräche');
    if (previous?.archived_at || (previous && value(previous,'status') === 'Abgesagt')) {
      ctx.notify('Dieses Gespräch ist nicht mehr aktiv.'); return;
    }
    const caseOptions = ctx.rows().filter(row=>sectionOf(row)==='Fälle' && isActive(row));
    const linked = preparationCases(ctx.rows(),source,previous);
    const selected = caseId ?? (linked.length===1 ? linked[0].id : linked.length>1 ? '__choose__' : '');
    const existingTasks=linkedMeetingTasks(ctx.rows(),id);
    let draft = previous ? {notes:value(previous,'notes'), agreements:value(previous,'agreements'),tasks:[]} : null;
    const body = '<div class="prep-subtitle"><strong>' + esc(source.title) + '</strong><p>' + esc(showDate(source.date)) +
      '</p></div><div class="form-grid"><label class="input-wrap wide">Notizen zum Gespräch<textarea name="raw" rows="5" maxlength="12000" placeholder="Notizen: Was wurde besprochen?\nVereinbarung: Was steht fest?\nAufgabe: Wer erledigt was bis wann?"></textarea>' +
      '<span class="hint">Du kannst hier schreiben oder über die Mikrofontaste deiner Tastatur diktieren. LifeCase nimmt selbst nichts auf.</span></label>' +
      '<div class="actions wide">' + button('Entwurf erstellen','meeting-draft','','tasks') + '</div>' +
      '<label class="input-wrap wide">Dossier<select name="caseId">' +
      options([...(selected==='__choose__'?[['__choose__','Bitte Dossier auswählen']]:[]),['','Kein Dossier'],...caseOptions.map(row=>[row.id,nameOf(row)])],selected) +
      '</select></label><div id="meeting-review-body" class="wide"></div>' +
      '<p class="form-error wide" role="alert" hidden></p></div>';
    const footer = button('Schliessen','close') + '<button type="submit" class="button primary" name="saveMeeting">' +
      icon('check',18) + 'Protokoll und Aufgaben speichern</button>';
    const form = openDialog('Gespräch nachbereiten', body, footer, true).querySelector('form');
    const review = form.querySelector('#meeting-review-body');
    const save = form.elements.saveMeeting;
    let savingReview = false;
    const field = (name,label,txt) => '<label class="input-wrap wide">' + label + '<textarea name="' + name +
      '" rows="3" maxlength="12000">' + esc(txt) + '</textarea></label>';
    function renderDraft() {
      save.disabled = !draft;
      review.innerHTML = !draft ? '<p class="hint">Der Entwurf wird erst beim Speichern übernommen.</p>' :
        '<div class="form-grid">' + field('protocolNotes','Gesprächsprotokoll',draft.notes) +
        field('agreements','Vereinbarungen',draft.agreements) + '</div><fieldset class="links-control"><legend>Aufgaben zur Prüfung</legend>' +
        (existingTasks.length ? '<p class="hint">Bereits mit diesem Gespräch verknüpfte Aufgaben:</p><ul>' +
          existingTasks.map(item=>'<li>'+button(nameOf(item),'open',item.id,'tasks')+' · '+esc(value(item,'date')?showDate(value(item,'date')):'Ohne Datum')+' · '+esc(value(item,'status')||'Offen')+'</li>').join('')+'</ul>' : '') +
        '<div data-meeting-tasks></div><button type="button" class="button" data-meeting-task-add>' +
        icon('plus',17) + 'Aufgabe ergänzen</button></fieldset>';
      draft?.tasks.forEach(addTask);
    }
    function addTask(task = {}) {
      const rows = review.querySelector('[data-meeting-tasks]');
      if (!rows || rows.children.length >= 20) return;
      const row = document.createElement('fieldset');
      row.className = 'form-grid';
      row.dataset.meetingTask = '';
      row.dataset.evidence = task.source || '';
      row.innerHTML = '<label class="check wide"><input type="checkbox" name="meetingTaskSelected"'+(task.selected===false?'':' checked')+'> Aufgabe übernehmen</label>' +
        '<label class="input-wrap">Aufgabe<input name="meetingTaskTitle" maxlength="180" value="' + esc(task.title || '') + '"></label>' +
        '<label class="input-wrap">Frist (optional)<input type="date" name="meetingTaskDate" value="' + esc(task.due || '') + '"></label>' +
        (task.source ? '<p class="hint wide">Aus deiner Notiz: «' + esc(task.source) + '»</p>' : '') +
        (task.dateQuestion ? '<p class="hint wide">Die Frist ist nicht eindeutig. Ergänze das konkrete Datum oder lasse es frei.</p>' : '') +
        (task.reviewReason ? '<p class="hint wide">'+esc(task.reviewReason)+'</p>' : '')+
        '<div class="wide" data-meeting-duplicate></div>';
      const checkMatch=()=>{
        const matches=matchingMeetingTasks(existingTasks,id,row.querySelector('[name=meetingTaskTitle]').value,row.querySelector('[name=meetingTaskDate]').value);
        const panel=row.querySelector('[data-meeting-duplicate]');
        panel.innerHTML=matches.length?'<p class="hint">Eine gleichnamige Aufgabe besteht bereits: '+esc(matches.map(x=>value(x.row,'date')?showDate(value(x.row,'date')):'Ohne Datum').join(', '))+
          '. Bestehende Aufgaben werden nicht geändert.</p>'+
          (matches.some(x=>x.sameDate)?'<p class="hint">Die unveränderte Aufgabe wird nicht erneut gespeichert.</p>':
          '<label class="check"><input type="checkbox" name="meetingTaskDistinct"> Ich möchte ausdrücklich eine zusätzliche Aufgabe erstellen.</label>'):'';
        if(matches.length)row.querySelector('[name=meetingTaskSelected]').checked=false;
      };
      row.querySelector('[name=meetingTaskTitle]').addEventListener('input',checkMatch);
      row.querySelector('[name=meetingTaskDate]').addEventListener('change',checkMatch);
      checkMatch();
      rows.append(row);
    }
    renderDraft();
    form.elements.raw.addEventListener('input',() => { if (!savingReview) save.disabled = true; });
    form.addEventListener('click',event => {
      if (savingReview) return;
      const control = event.target.closest('button');
      if (control?.hasAttribute('data-meeting-draft')) {
        const raw = form.elements.raw.value.trim();
        if (!raw) return errorAt(form,userError('Schreibe zuerst auf, was besprochen wurde.'));
        form.querySelector('.form-error').hidden = true;
        draft = meetingDraft(raw,source.date);
        renderDraft();
      } else if (control?.hasAttribute('data-meeting-task-add')) addTask();
    });
    form.addEventListener('submit',async event => {
      event.preventDefault();
      if (save.disabled || !draft || epoch !== ctx.epoch()) return;
      save.disabled = true;
      savingReview = true;
      let editable = [];
      form.querySelector('.form-error').hidden = true;
      try {
        const data = new FormData(form);
        const notes = String(data.get('protocolNotes') ?? '').trim();
        const agreements = String(data.get('agreements') ?? '').trim();
        const caseId = String(data.get('caseId') ?? '');
        if (caseId && !ctx.rows().some(row => row.id === caseId && isActive(row) && sectionOf(row) === 'Fälle'))
          throw userError('Dieses Dossier ist nicht mehr verfügbar.');
        if (!notes && !agreements) throw userError('Ergänze einen Protokollpunkt oder eine Vereinbarung.');
        const tasks = [...review.querySelectorAll('[data-meeting-task]')].filter(row=>row.querySelector('[name=meetingTaskSelected]').checked).map(row=>{
          const title = row.querySelector('[name=meetingTaskTitle]').value.trim();
          const date = row.querySelector('[name=meetingTaskDate]').value;
          if (!title || (date && !validMeetingDate(date))) throw userError('Prüfe Titel und Frist der ausgewählten Aufgaben.');
          return {title,date,evidence:row.dataset.evidence,distinct:!!row.querySelector('[name=meetingTaskDistinct]')?.checked};
        });
        // Recheck owner-scoped current records; do not rely on a stale preview.
        // An exact duplicate is skipped; a changed deadline requires additional consent.
        const datesByAction=new Map();
        for(const task of tasks){
          const key=meetingTaskIdentity(task.title);
          if(datesByAction.has(key)&&datesByAction.get(key)!==task.date)
            throw userError('Eine Aufgabe hat zwei verschiedene Fristen. Wähle eine aus oder benenne die getrennten Aufgaben genauer.');
          datesByAction.set(key,task.date);
        }
        editable = [...form.querySelectorAll('input, textarea, select, button')].filter(el=>!el.disabled);
        editable.forEach(el=>{ el.disabled = true; });
        const latest = tasks.length ? await records() : [];
        if (epoch !== ctx.epoch() || !form.isConnected) return;
        const checkedTasks=tasks.filter(task=>{
          const matches=matchingMeetingTasks(latest,id,task.title,task.date);
          if(matches.some(x=>x.sameDate))return false;
          if(matches.length&&!task.distinct)throw userError('Eine gleichnamige Aufgabe besteht bereits mit anderer Frist. Öffne die Nachbereitung erneut oder bestätige ausdrücklich eine zusätzliche Aufgabe.');
          return true;
        });
        const base = previous?.fields ?? {};
        const fields = { ...base, title:source.title, date:source.date, time:source.time || '', notes, agreements,
          status:'Durchgeführt', caseIds:caseId ? [caseId] : [], meetingSourceKey:source.key,
          relatedIds:source.row && source.row.id !== id ? [...new Set([...(base.relatedIds ?? []),source.row.id])] : base.relatedIds ?? [],
        };
        const outcome = await persistMeetingReview(ctx,epoch,source,id,previous?.revision,fields,checkedTasks);
        if (epoch !== ctx.epoch() || !outcome) return;
        if (form.isConnected) closeDialog();
        ctx.notify('Protokoll gespeichert.' + (outcome.saved ? ' Aufgaben übernommen: ' + outcome.saved + '.' : ''));
      } catch(error) {
        if (epoch === ctx.epoch() && form.isConnected) errorAt(form,error);
      } finally {
        savingReview = false;
        if (form.isConnected) {
          editable.forEach(el=>{ el.disabled = false; });
          save.disabled = false;
        }
      }
    });
  }
  function openPreparation(source, existing) {
    if (!source) return;
    const rows = ctx.rows();
    const prior = existing ?? rows.find(row => sectionOf(row) === 'Vorbereitung' && value(row, 'subjectKey') === source.key);
    const activeSource = source;
    const linkedCases = preparationContext(rows, activeSource, prior);
    const caseOptions = rows.filter(row => sectionOf(row) === 'Fälle' && (isActive(row) || linkedCases.caseIds.includes(row.id)));
    const positions = '<div id="prepare-checklist"></div><button type="button" class="button" data-prep-add>' + icon('plus', 17) + 'Punkt hinzufügen</button>';
    const recordLink = source.row ? button('Termin öffnen', 'open', source.row.id, 'calendar') : '';
    const documents = (context = linkedCases) => context.documents.length ?
      '<div class="chips">' + context.documents.map(row => '<button type="button" class="chip" data-open="' +
        esc(row.id) + '">' + esc(nameOf(row)) + '</button>').join('') + '</div>'+
        (context.documentCount>context.documents.length?'<p class="hint">Weitere '+esc(context.documentCount-context.documents.length)+' verknüpfte Unterlagen im Dossier.</p>':'') :
      '<p class="hint">Im verknüpften Dossier sind keine passenden Unterlagen abgelegt.</p>';
    const snapshot = (selectedSource = source, prep = prior) => {
      const summary = meetingContext(ctx.rows(), selectedSource, prep);
      const link = row => button(row.title, 'open',row.id,'folder');
      const caseLine = summary.cases.map(row=>'<p><strong>' + esc(nameOf(row) + ' · ' + (value(row,'status') || 'Kein Status')) +
        '</strong>' + (value(row,'goal') || value(row,'notes') ? '<br>' + esc(String(value(row,'notes') || value(row,'goal')).slice(0,340)) : '') + '</p>').join('');
      const evidence = summary.evidence.map(row=>'<div>' + link(row) + '<p class="hint">' +
        esc([showDate(row.date),row.text].filter(Boolean).join(' · ')) + '</p>' +
        (row.open && row.open !== row.text ? '<p>Offen: ' + esc(row.open) + '</p>' : '') + '</div>').join('');
      const open = summary.open.map(row=>'<li>' + link({id:row.id,title:nameOf(row)}) +
        (value(row,'date') ? ' · ' + esc(showDate(value(row,'date'))) : '') + '</li>').join('');
      return caseLine || evidence || open ? caseLine + evidence +
        (open ? '<h4>Offene Fragen und Aufgaben</h4><ul>' + open + '</ul>' : '') :
        '<p class="hint">Wähle ein Dossier, um seinen letzten Stand und offene Aufgaben zu sehen.</p>';
    };
    const body = '<div class="prep-subtitle"><strong>' + esc(source.title) + '</strong><p>' + esc([showDate(source.date), source.time,
      source.source && providers[source.source]?.calendar].filter(Boolean).join(' · ')) + '</p></div><div class="form-grid">' +
      '<label class="input-wrap">Dossier<select name="caseId">' +
      options([...(linkedCases.caseIds.length>1?[['__choose__','Bitte Dossier auswählen']]:[]),['', 'Kein Dossier'], ...caseOptions.map(row => [row.id, nameOf(row)])], linkedCases.caseIds.length>1?'__choose__':linkedCases.caseIds[0] || '') +
      '</select></label><label class="input-wrap">Status<select name="status">' +
      options(['Offen','Bereit'], prior?.fields?.status || 'Offen') +
      '</select></label><section class="wide"><h3 class="subheading">Passende Unterlagen</h3><div id="prep-documents">' + documents() +
      '</div></section><section class="wide"><h3 class="subheading">Letzter Stand im Dossier</h3><div id="prep-context">' +
      snapshot(activeSource) + '</div></section>' +
      '<label class="input-wrap wide">Fragen und Stichpunkte<textarea name="notes" rows="4" maxlength="12000" placeholder="Was möchtest du besprechen?">' +
      esc(prior?.fields?.notes || '') + '</textarea></label><fieldset class="links-control wide"><legend>Mitnehmen oder vorher erledigen</legend>' +
      positions + '</fieldset><p class="form-error wide" role="alert" hidden></p></div>';
    const footer = recordLink + (source.date && source.date <= today() ? button('Gespräch nachbereiten','prep-review','','message') : '') +
      (prior && isActive(prior) ? button('Archivieren', 'prep-archive', prior.id, 'archive') : '') + button('Schliessen', 'close') +
      '<button type="submit" class="button primary">' + icon('check', 18) + 'Vorbereitung speichern</button>';
    const form = openDialog('Vorbereitung', body, footer, true).querySelector('form');
    const list = form.querySelector('#prepare-checklist');
    function add(item = {}, focus = false) {
      if (list.children.length >= 30) return;
      const line = document.createElement('div');
      line.className = 'prep-item';
      line.innerHTML = '<label class="check"><input type="checkbox" aria-label="Erledigt"' + (item.done ? ' checked' : '') +
        '></label><input type="text" maxlength="150" aria-label="Checklistenpunkt" placeholder="z. B. Arztzeugnis mitnehmen" value="' +
        esc(item.title || '') + '"><button type="button" class="icon-btn" data-prep-remove aria-label="Punkt entfernen">' + icon('close', 16) + '</button>';
      list.append(line);
      if (focus) line.querySelector('input[type="text"]').focus();
    }
    listOf(prior).forEach(item => add(item));
    form.addEventListener('click', event => {
      const control = event.target.closest('button');
      if (control?.hasAttribute('data-prep-add')) add({}, true);
      if (control?.hasAttribute('data-prep-remove')) control.closest('.prep-item').remove();
      if (control?.hasAttribute('data-prep-review')) {
        if(form.elements.caseId.value==='__choose__')return errorAt(form,userError('Wähle das passende Dossier oder «Kein Dossier».'));
        openMeeting(source,form.elements.caseId.value).catch(error=>ctx.notify(message(error)));
      }
    });
    form.elements.caseId.addEventListener('change', () => {
      const caseId = form.elements.caseId.value;
      const selected = caseId==='__choose__' ? null : { fields: { caseIds: caseId ? [caseId] : [] } };
      form.querySelector('#prep-documents').innerHTML = documents(preparationContext(ctx.rows(), source, selected));
      form.querySelector('#prep-context').innerHTML = snapshot(source,selected);
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (event.submitter.disabled) return;
      const control = event.submitter;
      control.disabled = true;
      const epoch = ctx.epoch();
      try {
        const data = new FormData(form);
        const items = [...list.children].map(line => ({
          title: line.querySelector('input[type="text"]').value.trim(),
          done: line.querySelector('input[type="checkbox"]').checked,
        })).filter(item => item.title);
        const caseId = data.get('caseId');
        if(caseId && !ctx.rows().some(row=>row.id===caseId && isActive(row) && sectionOf(row)==='Fälle'))
          throw userError('Wähle ein verfügbares Dossier oder «Kein Dossier».');
        const fields = { ...prior?.fields, title: source.title, subjectKey: source.key, source: source.source, date: source.date, time: source.time,
          notes: String(data.get('notes') ?? '').trim(), status: data.get('status') === 'Bereit' ? 'Bereit' : 'Offen',
          caseIds: caseId ? [caseId] : [], relatedIds: source.row && source.row.id !== prior?.id ? [source.row.id] : prior?.fields?.relatedIds ?? [], items };
        let saved = await saveRecord('Vorbereitung', fields, prior);
        if (epoch !== ctx.epoch()) return;
        if (saved.archived_at) saved = await archive(saved, false);
        if (epoch !== ctx.epoch()) return;
        ctx.addRecord(saved);
        closeDialog();
        ctx.notify('Vorbereitung gespeichert.');
      } catch (error) {
        if (epoch === ctx.epoch()) errorAt(form, error.code === '23505' ? userError('Diese Vorbereitung wurde auf einem anderen Gerät erstellt. Aktualisiere LifeCase und öffne sie erneut.') : error);
      } finally { control.disabled = false; }
    });
  }
  function openSaved(row) {
    const source = ctx.rows().map(item => preparationForRow(item)).find(item => item?.key === value(row, 'subjectKey'));
    openPreparation(source ?? { key: value(row, 'subjectKey'), title: nameOf(row), date: value(row, 'date'), time: value(row, 'time'),
      source: value(row, 'source'), row: null }, row);
  }
  async function complete(id, undo) {
    if (saving.has(id)) return;
    saving.add(id);
    const epoch = ctx.epoch();
    try {
      const row = await findRecord(id);
      if (epoch !== ctx.epoch() || !isPlanningTask(row) || !isActive(row)) return;
      const shouldChange = undo ? value(row, 'status') === 'Erledigt' : isOpenTask(row);
      if (!shouldChange) throw userError('Diese Aufgabe wurde bereits auf einem anderen Gerät geändert.');
      const saved = await saveRecord('Kalender', { ...row.fields, status: undo ? 'Offen' : 'Erledigt' }, row);
      if (epoch !== ctx.epoch()) return;
      state.completed = undo ? null : saved;
      ctx.addRecord(saved);
      ctx.notify(undo ? 'Aufgabe wieder geöffnet.' : 'Aufgabe erledigt.');
    } finally { saving.delete(id); }
  }
  function activate() { if (ctx.view() === 'Meine Woche' && !state.custom && state.start < today()) state.start = today(); }
  function click(data) {
    if (!Object.keys(data).some(key => /^planner[A-Z]|^prepArchive$/.test(key))) return false;
    const handle = async () => {
      if ('plannerStep' in data || 'plannerReset' in data) {
        state.start = 'plannerReset' in data ? today() : shiftDate(state.start, Number(data.plannerStep));
        state.custom = 'plannerStep' in data;
        state.selected = '';
        ctx.render();
        ctx.refreshCalendar();
      } else if ('plannerDay' in data) {
        if (data.plannerDay && !validMeetingDate(data.plannerDay)) return;
        state.selected = data.plannerDay === state.selected ? '' : data.plannerDay;
        ctx.render();
        const focusDay = state.selected || data.plannerDay || state.start;
        document.querySelector('[data-planner-day="' + focusDay + '"]')?.focus();
      } else if ('plannerFilter' in data) {
        const filter = data.plannerFilter;
        if (filter !== 'all' && !Object.hasOwn(laneLabels,filter)) return;
        state.filter = filter;
        ctx.render();
        document.querySelector('[data-planner-filter="' + filter + '"]')?.focus();
      } else if ('plannerCalendar' in data) ctx.showCalendarDate(data.plannerCalendar);
      else if ('plannerNew' in data) editRecord('Kalender', null, ctx, { kind: 'Aufgabe', date: state.selected || '' });
      else if ('plannerFollowup' in data) {
        const row = ctx.rows().find(row => row.id === data.plannerFollowup);
        if (row) editRecord('Kalender', null, ctx, followUpDefaults(row));
      } else if ('plannerDone' in data || 'plannerUndo' in data) await complete(data.plannerDone || data.plannerUndo, 'plannerUndo' in data);
      else if ('plannerPrepare' in data) {
        const row = ctx.rows().find(row => row.id === data.plannerPrepare);
        const source = preparationForRow(row);
        if (source) openPreparation(source);
      } else if ('plannerExternal' in data) {
        const event = ctx.externalEvents().find(event => eventKey(event) === data.plannerExternal);
        if (event) openPreparation(preparationSource({ external: event, kind: 'Termin' }));
      } else if ('prepArchive' in data) {
        const row = ctx.rows().find(row => row.id === data.prepArchive);
        if (row && sectionOf(row) === 'Vorbereitung') {
          const epoch = ctx.epoch();
          const updated = await archive(row, true);
          if (epoch !== ctx.epoch()) return;
          ctx.addRecord(updated);
          closeDialog();
          ctx.notify('Vorbereitung archiviert.');
        }
      }
    };
    handle().catch(error => ctx.notify(message(error)));
    return true;
  }
  function view(rows, connected) { return renderWeek(weekPlan(rows, connected.events, state.start), state, rows, connected); }
  function openExternal(event) {
    const source=preparationSource({external:event,kind:'Termin'});
    if(source)openPreparation(source);
  }
  return { state, reset, activate, click, view, openSaved, openExternal };
}

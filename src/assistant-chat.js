import { agendaOverlap, mailProposalReply, pendingAgenda, proposalQuestion } from './assistant-agenda.js';
import { makeWorkspace } from './assistant-workspace.js';
import { localExistingActionRequest } from './assistant-existing-action.js';
import { guardAssistantResult, isReadOnlyQuestion, localContextRequest, localTaskOverview, localCaseOverview, localAgendaSelection, careScopeLabel, localPreparationCandidates, uncertainInput, needsAccountFacts } from './assistant-context.js';
import { buildDecisionInbox } from './decision-inbox-model.js';
import { appointmentQuestion, careIdentity, suggestAppointment } from './appointment-care.js';
import { openAppointmentDraft, readAppointmentDraft } from './appointment-dialogs.js';
import { assistantChronicleFields, dossierEntries, findAssistantDossier, reviewChronicleDossier } from './assistant-dossiers.js';
import { records, saveIntakeRecord, saveIntakeRecordOutcome, saveRecord, message, userError } from './backend.js';
import { appointmentReplayMatches, intakeReplayMessage } from './persistence-model.js';
import { connection } from './connections-api.js';
import { appointmentDayQuestion, calendarRecordTitle, duplicateAppointment, interpretAppointment, interpretQuickAppointment, interpretTask, interpretWorkShift, isReminderCommand } from './calendar-assistant.js';
import { displayedAgenda, expandEvents, providers } from './connected-model.js';
import { preparationSource } from './planning.js';
import { calendarDayEntries, uniqueSwissInstant } from './calendar-conflicts.js';
import { timedPushStatus } from './push.js';
import { editRecord, errorAt, openDialog } from './editor.js';
import { icon } from './icons.js';
import { findLunchSlot, lunchRequest, lunchSlotIsFree, workdayGaps, directLunchRequest } from './lunch.js';
import { lunchLabel, shiftWorkdays } from './workday.js';
import { dateOf, nameOf, sectionOf, shiftDate, showDate, sha256, today, value } from './model.js';
import { readSleepReply } from './sleep-plan.js';
import { sleepCalendarNote, sleepQuestion } from './sleep-views.js';
import { button, esc, options } from './ui.js';

const prompts = {
  unsupported: 'Schreib mir einen Termin, eine Aufgabe oder frag nach einer Mittagspause.',
  missing_title: 'Wie soll der Termin heissen?',
  missing_day: 'An welchem Tag soll ich den Termin eintragen?',
  missing_time: 'Um welche Uhrzeit ist der Termin?',
  ambiguous: 'Ich erkenne mehrere Angaben. Nenne bitte einen Termin mit einem Datum und einer Startzeit.',
  past: 'Diese Uhrzeit liegt bereits in der Vergangenheit. An welchem Tag soll ich den Termin eintragen?',
  missing_task_title: 'Nenne die Aufgabe, zum Beispiel «Aufgabe: IV anrufen».',
  missing_task_day: 'Nenne die Aufgabe mit Datum, zum Beispiel «Bis Freitag IV anrufen».',
  past_task: 'Dieses Datum liegt in der Vergangenheit. Gib ein neues Datum für die Aufgabe an.',
  ambiguous_reminder_time: 'Die Uhrzeit ist nicht eindeutig. Nenne einen einzelnen, eindeutigen Zeitpunkt in Schweizer Zeit.',
  past_reminder_time: 'Die Uhrzeit liegt bereits in der Vergangenheit. Nenne einen zukünftigen Zeitpunkt.',
};
const isYes = text => /^(?:ja(?:[, ]+bitte)?|bitte blockieren|blockieren|mach das)[.! ]*$/i.test(text);
const isNo = text => /^(?:nein(?:[, ]+danke)?|abbrechen)[.! ]*$/i.test(text);

export function makeAssistant(ctx, currentAccounts) {
  let history = [];
  let draft = null;
  let proposal = null;
  let target = '';
  let busy = false;
  let lastDate = '';
  let pendingMessage = '';
  let aiAvailable = null;
  let pendingCase = null;
  let lastChronicleId = '';
  let pendingAppointment = null;
  let sleepEditingDay = '';
  let agendaDay = '';
  let lastAgendaDate = '';
  let lastLocalKind = '';
  let decisionProposalIds = [];
  let agendaEntries = [];
  let showOtherMailQuestions = false;
  let quickMessage = '';
  let quickBusy = false;
  let pendingReminder = null;
  const add = (side, text, record = '', label = 'Eintrag ansehen', modelText = '') => { history = [...history.slice(-11), { side, text, record, label, modelText }]; };
  const workspace = makeWorkspace(ctx,add);
  function reset() { workspace.reset(); history = []; draft = null; proposal = null; target = ''; busy = false; lastDate = ''; pendingMessage = ''; aiAvailable = null; pendingCase = null; pendingAppointment = null; lastChronicleId = ''; sleepEditingDay = ''; agendaDay = ''; lastAgendaDate = ''; lastLocalKind = ''; decisionProposalIds = []; agendaEntries = []; showOtherMailQuestions = false; quickMessage = ''; quickBusy = false; pendingReminder = null; }

  function openSleepQuestion() {
    const sleep = ctx.sleepCheckIn();
    if (!sleep) return null;
    if (sleep.plan.morning === sleepEditingDay) return sleep;
    return sleep.plan.status === 'question' && !proposal && !pendingAppointment && !pendingCase && !draft && !pendingReminder ? sleep : null;
  }
  function sleepMessage({ plan }) {
    return [sleepQuestion(plan, ctx.name()), sleepCalendarNote(plan)].filter(Boolean).join(' ');
  }
  function sleepBubble(sleep) {
    if (!sleep) return '';
    const suggested = sleep.calendarIncomplete ? '' : sleep.plan.suggestedWake;
    const usual = sleep.settings.wake;
    const choices = [button('Ausschlafen', 'sleep-reply', '', 'moon')];
    if (suggested) choices.push(button(suggested + ' Uhr · Kalendervorschlag', 'sleep-reply', suggested, 'clock'));
    if (usual && usual !== suggested) choices.push(button(usual + ' Uhr · Schnellantwort', 'sleep-reply', usual, 'clock'));
    return '<div class="assistant-bubble assistant"><p>' + esc(sleepMessage(sleep)) + '</p><div class="actions">' +
      choices.join('') + '</div></div>';
  }
  async function recordSleepReply(answer, text, epoch, question) {
    await ctx.saveSleepMorning(answer, epoch);
    if (epoch !== ctx.epoch()) return;
    const { date, wake } = answer;
    if (question?.plan.morning === date) {
      sleepEditingDay = '';
      if (text) add('assistant', sleepMessage(question));
    }
    if (text) add('user', text);
    add('assistant', wake ? 'Für den ' + showDate(date) + ' ist ' + wake + ' Uhr als Aufstehzeit gespeichert.' :
      'Gespeichert. Am ' + showDate(date) + ' kannst du ausschlafen.');
  }

  async function agendaFor(date, strict = false, horizon = 1) {
    const latest = currentAccounts() ?? (await connection('status').catch(() => ({}))).accounts;
    const keys = Object.keys(providers).filter(provider => latest?.[provider]?.connected);
    const from = shiftDate(date, -1);
    const through = shiftDate(date, horizon);
    const [originals, answers] = await Promise.all([records(), Promise.allSettled(keys.map(provider => connection('calendar', { provider, from, through })))]);
    const validEvent=(event,key)=>event&&event.provider===key&&typeof event.id==='string'&&typeof event.title==='string'&&
      /^\d{4}-\d{2}-\d{2}$/.test(event.date)&&/^\d{4}-\d{2}-\d{2}$/.test(event.endDate)&&event.date<=event.endDate;
    const incomplete = !latest || answers.some((answer,index) => answer.status === 'rejected'||!Array.isArray(answer.value?.events)||
      answer.value.events.some(event=>!validEvent(event,keys[index])));
    if (strict && incomplete) throw userError('Ein Kalender ist gerade nicht erreichbar. Versuche die Prüfung erneut.');
    const events = answers.flatMap((answer,index) => answer.status === 'fulfilled'&&Array.isArray(answer.value?.events) ?
      expandEvents(answer.value.events.filter(event=>validEvent(event,keys[index])), from, through) : []);
    const destinations = keys.filter(key => latest[key].calendarWrite);
    return { originals, events, destinations, entries: displayedAgenda(originals, events), incomplete };
  }
  async function suggestLunch(request, epoch, after = '') {
    if (request.duration < 15 || request.duration > 120) {
      add('assistant', 'Wähle für die Mittagspause eine Dauer zwischen 15 und 120 Minuten.');
      return;
    }
    const result = await agendaFor(request.date);
    if (epoch !== ctx.epoch()) return;
    const scheduled = shiftWorkdays(result.entries.filter(item => item.date === request.date));
    if (scheduled.length) {
      proposal = null;
      add('assistant', 'Laut Arbeitsplan am ' + showDate(request.date) + ': ' + scheduled.map(item => lunchLabel(item.lunch)).join(', ') + '.');
      return;
    }
    if (result.incomplete) throw userError('Ein Kalender ist gerade nicht erreichbar. Versuche die Prüfung erneut.');
    const gaps = workdayGaps(result.entries, request.date);
    if (gaps.length) {
      proposal = null;
      const times = gaps.map(gap => gap.time + '–' + gap.endTime).join(', ');
      add('assistant', 'Zwischen deinen Schichten am ' + showDate(request.date) + ' liegt diese Lücke: ' + times +
        '. Sie ist nicht ausdrücklich als Mittagspause eingetragen.' +
        (gaps.some(gap=>gap.busy) ? ' In der Lücke ist bereits ein Termin eingetragen.' : '') +
        (gaps.some(gap=>!gap.samePlace) ? ' Prüfe auch die Wege zwischen den Arbeitsorten.' : '') +
        ' Ich schlage keine zusätzliche Pause innerhalb deiner Schicht vor.');
      return;
    }
    const slot = findLunchSlot(result.entries, request.date, { duration: request.duration, after });
    if (!slot) {
      proposal = null;
      add('assistant', 'Zwischen 12:00 und 14:00 finde ich am ' + showDate(request.date) + ' keine weitere freie Pause von ' + request.duration + ' Minuten.');
      return;
    }
    if (!result.destinations.includes(target)) target = '';
    proposal = { ...slot, destinations: result.destinations };
    const time = slot.time + '–' + slot.endTime;
    const afterText = slot.following ? (slot.following === 1 ? ' Danach steht noch ein Termin an.' : ' Danach stehen noch ' + slot.following + ' Termine an.') : '';
    add('assistant', (slot.date === today() ? 'Heute ist ' : 'Am ' + showDate(slot.date) + ' ist ') + time + ' frei.' + afterText +
      ' Soll ich die Mittagspause blockieren?');
  }
  async function blockLunch(epoch) {
    const candidate = proposal;
    if (!candidate) return;
    const selected = target;
    const result = await agendaFor(candidate.date, true);
    if (epoch !== ctx.epoch()) return;
    const previous = result.entries.find(item => item.date === candidate.date && item.time === candidate.time &&
      item.endTime === candidate.endTime && (selected ? item.external?.provider === selected && item.external.lifeCasePause :
        item.kind === 'Pause' && item.row?.fields?.intakeSource === 'Terminassistent'));
    if (previous) {
      proposal = null;
      add('assistant', 'Diese Mittagspause ist bereits eingetragen.', previous.row?.id);
      return;
    }
    if (shiftWorkdays(result.entries.filter(item => item.date === candidate.date)).length || !lunchSlotIsFree(result.entries, candidate)) {
      proposal = null;
      add('assistant', 'Die Zeit ist inzwischen belegt oder bereits vorbei. Ich prüfe eine andere Lücke.');
      await suggestLunch({ date: candidate.date, duration: candidate.duration }, epoch);
      return;
    }
    if (selected) {
      if (!result.destinations.includes(selected)) throw userError('Die Schreibfreigabe für diesen Kalender fehlt.');
      await connection('block-lunch', { provider: selected, date: candidate.date, time: candidate.time, endTime: candidate.endTime });
      if (epoch !== ctx.epoch()) return;
      proposal = null;
      add('assistant', 'Mittagspause von ' + candidate.time + ' bis ' + candidate.endTime + ' ist im ' + providers[selected].calendar + ' als belegt eingetragen.');
      ctx.refreshCalendar();
      return;
    }
    const fingerprint = await sha256(new Blob([candidate.date + '|' + candidate.time + '|' + candidate.endTime]));
    if (epoch !== ctx.epoch()) return;
    let saved = await saveIntakeRecord({ title: 'Mittagspause', date: candidate.date, time: candidate.time, endTime: candidate.endTime,
      kind: 'Pause', status: 'Offen', intakeSource: 'Terminassistent', intakeKey: 'lunch:' + fingerprint });
    if (epoch !== ctx.epoch()) return;
    if (epoch !== ctx.epoch()) return;
    ctx.addRecord(saved);
    proposal = null;
    add('assistant', 'Mittagspause von ' + candidate.time + ' bis ' + candidate.endTime + ' ist in LifeCase eingetragen.', saved.id);
  }
  async function addAppointment(text, epoch) {
    const result = interpretAppointment(text, draft, new Date(), lastDate);
    draft = result.draft;
    if (result.status !== 'ready') {
      add('assistant', (result.status === 'ambiguous' && appointmentDayQuestion(text)) || prompts[result.status]);
      return;
    }
    await beginAppointment(result.draft, epoch);
  }
  async function beginAppointment(fields, epoch, dossier = null) {
    const { type, provider } = careIdentity(fields);
    if (!type && !provider) {
      await storeAppointment(fields, epoch, dossier);
      if (epoch === ctx.epoch()) pendingAppointment = null;
      return;
    }
    const source = await records();
    if (epoch !== ctx.epoch()) return;
    pendingAppointment = { ...suggestAppointment(fields, source), original: fields, dossier };
    add('assistant', appointmentQuestion(pendingAppointment, ctx.name?.()) +
      (fields.time ? '' : '\nUm welche Uhrzeit beginnt der Termin?'));
    draft = null;
  }

  function reviewAppointment() {
    if (!pendingAppointment || busy) return;
    const appointment = pendingAppointment;
    const form = openAppointmentDraft(appointment);
    form.querySelector('[data-care-back]').addEventListener('click', () => open());
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy || pendingAppointment !== appointment) return;
      const epoch = ctx.epoch();
      const controls = [...form.querySelectorAll('button, input, select')];
      let completed = false;
      busy = true;
      try {
        const candidate = readAppointmentDraft(form, appointment.fields);
        controls.forEach(control => { control.disabled = true; });
        await storeAppointment(candidate, epoch, appointment.dossier);
        if (epoch !== ctx.epoch()) return;
        pendingAppointment = null;
        completed = true;
      } catch (error) {
        if (epoch === ctx.epoch()) errorAt(form, error);
      } finally {
        if (epoch === ctx.epoch()) busy = false;
        controls.forEach(control => { control.disabled = false; });
        if (completed && form.isConnected && epoch === ctx.epoch()) open();
      }
    });
  }

  async function storeAppointment(candidate, epoch, dossier = null, quick = false) {
    const report = (reply, record = '', review = false) => {
      if (!quick) {
        lastDate = candidate.date;
        draft = null;
        add('assistant', reply, record,'Eintrag ansehen','LifeCase hat den lokal bestätigten Termin geprüft.');
      }
      return { reply, record, review };
    };
    const known = await agendaFor(candidate.date);
    if (epoch !== ctx.epoch()) return;
    const found = duplicateAppointment(known.entries, candidate);
    if (found) {
      const actual={title:found.external?.title ?? calendarRecordTitle(found.row),date:found.date,time:found.time,
        endTime:found.endTime,endDate:found.endDate,location:found.external?.location || (found.row?value(found.row,'location'):'')};
      if (!appointmentReplayMatches(actual,candidate)) {
        const details=[actual.date && showDate(actual.date),actual.time,actual.endTime?'bis '+actual.endTime:'',actual.location].filter(Boolean).join(' · ');
        return report('Ein gleichlautender Termin ist bereits vorhanden ('+details+'). Die weiteren Angaben unterscheiden sich. Bitte prüfe den bestehenden Termin; nichts wurde geändert.',found.row?.id,true);
      }
      const linked = dossier && found.row && Array.isArray(value(found.row, 'caseIds')) ? value(found.row, 'caseIds') : [];
      if (dossier && found.row && !linked.includes(dossier.id)) {
        const updated = await saveRecord('Kalender', { ...found.row.fields, caseIds: [...linked, dossier.id] }, found.row);
        if (epoch !== ctx.epoch()) return;
        ctx.addRecord(updated);
        return report('«' + candidate.title + '» ist mit «' + nameOf(dossier) + '» verknüpft.', updated.id);
      }
      return report('«' + candidate.title + '» steht am ' + showDate(candidate.date) + ' um ' + candidate.time + ' bereits im Kalender.', found.row?.id);
    }
    const hash = await sha256(new Blob([JSON.stringify([candidate.date, candidate.time, candidate.title.normalize('NFKC').toLocaleLowerCase('de-CH')])]));
    if (epoch !== ctx.epoch()) return;
    let result;
    try {
      result=await saveIntakeRecordOutcome({ ...candidate, chatVersion: 2, kind: 'Termin', status: 'Offen', intakeKey: 'chat:' + hash, intakeSource: 'Terminassistent' });
    } catch(error) {
      if (epoch!==ctx.epoch()) return;
      if (!error?.record?.id) throw error;
      ctx.addRecord(error.record);
      return report(intakeReplayMessage(error.record),error.record.id,true);
    }
    if (epoch !== ctx.epoch()) return;
    const saved=result.record;
    const actual=saved.fields;
    ctx.addRecord(saved);
    const spacing = displayedAgenda([saved, ...known.originals.filter(row => row.id !== saved.id)], known.events).find(row => row.row?.id === saved.id)?.spacing;
    const end = actual.endTime ? '–' + (actual.endDate ? showDate(actual.endDate) + ' ' : '') + actual.endTime : '';
    let reply = '«' + nameOf(saved) + '» '+(result.created?'eingetragen.':'war bereits gespeichert.')+'\n' + showDate(actual.date) + ' · ' + actual.time + end + ' Uhr.';
    if (actual.location && (actual.appointmentCheckIn || quick)) reply += '\n' + actual.location + '.';
    if (value(saved, 'appointmentCheckIn') === 'pending') reply += '\nIch frage nach dem Termin nochmals nach.';
    if (dossier) reply += '\nDossier «' + nameOf(dossier) + '».';
    if (spacing === 'Knapp') reply += ' Ein anderer Termin liegt knapp daneben.';
    if (spacing === 'Überschneidung') reply += ' Der Termin überschneidet sich mit einem anderen Eintrag.';
    if (known.incomplete) reply += ' Der Abgleich mit externen Kalendern war gerade nicht vollständig.';
    return report(reply, saved.id);
  }
  // This path does not depend on AI availability or disclose appointment text
  // to a model. Only a visible, unambiguous preview can be confirmed.
  function openQuickAppointment() {
    if (quickBusy) { ctx.notify('Der Termin wird gerade gespeichert.'); return; }
    const dialog = openDialog('Termin erfassen',
      '<label class="input-wrap">Termin in einem Satz<textarea name="quickAppointment" rows="2" maxlength="400" ' +
      'placeholder="Morgen um 15:30 Kontrolltermin" autocomplete="off" enterkeyhint="done" required>' + esc(quickMessage) +
      '</textarea></label><p class="hint" data-quick-preview role="status"></p>' +
      '<p class="form-error" role="alert" hidden></p>',
      button('Formular verwenden', 'quick-appointment-form', '', 'calendar') +
      button('Assistent öffnen', 'quick-appointment-chat', '', 'chat') +
      '<button type="submit" class="button primary" data-quick-save disabled>Termin speichern</button>', true);
    const form = dialog.querySelector('form');
    const field = form.elements.quickAppointment;
    const save = form.querySelector('[data-quick-save]');
    const preview = form.querySelector('[data-quick-preview]');
    const getResult = () => interpretQuickAppointment(field.value);
    let lastPreview = null;
    const draw = () => {
      quickMessage = field.value;
      const parsed = getResult();
      lastPreview = parsed.status === 'ready' ? JSON.stringify(parsed.draft) : null;
      save.disabled = quickBusy || parsed.status !== 'ready';
      if (!field.value.trim()) {
        preview.textContent = 'Name, Tag und Uhrzeit genügen.';
      } else if (parsed.status === 'ready') {
        const row = parsed.draft;
        preview.textContent = [row.title, showDate(row.date), row.time +
          (row.endTime ? '–' + (row.endDate ? showDate(row.endDate) + ' ' : '') + row.endTime : '') + ' Uhr', row.location].filter(Boolean).join(' · ');
      } else {
        preview.textContent = parsed.status === 'unsupported' ? 'Bitte gib einen einzelnen, neuen Termin mit eindeutiger Uhrzeit ein oder öffne den Assistenten.' :
          (parsed.status === 'ambiguous' && appointmentDayQuestion(field.value)) || prompts[parsed.status] || 'Bitte prüfe deine Angaben.';
      }
    };
    field.addEventListener('input', draw);
    form.querySelector('[data-quick-appointment-form]').addEventListener('click', () => {
      const parsed = getResult();
      const fields = parsed.status === 'ready' ? parsed.draft : { date: today() };
      editRecord('Kalender', null, ctx, { ...fields, kind: 'Termin' });
    });
    form.querySelector('[data-quick-appointment-chat]').addEventListener('click', () => {
      // Reuse the quick draft only when there is no unsent assistant draft.
      const text = field.value.trim();
      if (!pendingMessage && text) pendingMessage = text;
      open();
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (quickBusy) return;
      const parsed = getResult();
      if (parsed.status !== 'ready' || lastPreview !== JSON.stringify(parsed.draft)) { draw(); return; }
      const epoch = ctx.epoch();
      const { type, provider } = careIdentity(parsed.draft);
      // No inferred previous address or automatic health check-in: those are
      // still available via the separate assistant review workflow.
      const candidate = { ...parsed.draft, ...(type ? { appointmentType: type } : {}),
        ...(provider ? { appointmentProvider: provider } : {}) };
      const controls = [...form.querySelectorAll('button, textarea')];
      quickBusy = true;
      controls.forEach(control => { control.disabled = true; });
      preview.textContent = 'Termin wird gespeichert …';
      form.querySelector('.form-error').hidden = true;
      try {
        const result = await storeAppointment(candidate, epoch, null, true);
        if (epoch !== ctx.epoch() || !result) return;
        quickMessage = '';
        if (!form.isConnected || !dialog.open) { ctx.notify(result.reply); return; }
        openDialog(result.review?'Vorhandenen Termin prüfen':'Termin erfasst', '<p role="status">' + esc(result.reply) + '</p>',
          button('Weiterer Termin', 'capture-kind', 'Termin', 'plus') +
          (result.record ? button('Termin öffnen', 'open', result.record, 'calendar') : '') +
          button('Fertig', 'close', '', 'check', 'primary'));
      } catch (error) {
        if (epoch === ctx.epoch() && form.isConnected) errorAt(form, error);
        else if (epoch === ctx.epoch()) ctx.notify(message(error));
      } finally {
        if (epoch === ctx.epoch()) {
          quickBusy = false;
          if (form.isConnected) {
            controls.forEach(control => { control.disabled = false; });
            draw();
          }
        }
      }
    });
    draw();
    field.focus();
  }
  async function addTask(result, epoch, dossier = null, explicitReminder = false) {
    if (result.status !== 'ready') { add('assistant', prompts[result.status]); return; }
    const fields = { ...result.fields };
    // A model action never grants timed-device notification authority.
    if (!explicitReminder) delete fields.timedReminderRequested;
    if (fields.timedReminderRequested === true) {
      const due = uniqueSwissInstant(fields.date, fields.time);
      if (due == null || due <= Date.now()) { add('assistant', 'Die gewünschte Uhrzeit ist nicht mehr eindeutig oder liegt in der Vergangenheit. Bitte nenne einen neuen Zeitpunkt.'); return; }
    }
    const hash = await sha256(new Blob([JSON.stringify([fields.kind, fields.date, fields.time, fields.title.toLocaleLowerCase('de-CH'), ...(dossier ? [dossier.id] : [])])]));
    if (epoch !== ctx.epoch()) return;
    let resultSave;
    try { resultSave=await saveIntakeRecordOutcome({ ...fields, intakeKey: 'task-chat:' + hash, intakeSource: 'Terminassistent' }); }
    catch(error) {
      if (epoch!==ctx.epoch()) return;
      if (!error?.record?.id) throw error;
      ctx.addRecord(error.record);
      add('assistant',intakeReplayMessage(error.record),error.record.id,'Eintrag ansehen','Der bereits gespeicherte Eintrag muss ausdrücklich geprüft werden.');
      draft=null;
      return;
    }
    if (epoch !== ctx.epoch()) return;
    const saved=resultSave.record;
    const actual=saved.fields;
    ctx.addRecord(saved);
    if (saved.fields.status === 'Erledigt') add('assistant', '«' + nameOf(saved) + '» ist bereits als erledigt markiert.', saved.id,'Eintrag ansehen','LifeCase hat den Aufgabenstatus lokal geprüft.');
    else {
      let reminderNote = '';
      if (fields.timedReminderRequested === true) {
        const device = await timedPushStatus().catch(() => null);
        if (epoch !== ctx.epoch()) return;
        if (saved.fields.timedReminderRequested !== true) {
          reminderNote = '\nDieser gleichlautende Eintrag war bereits vorhanden. Es wurde keine neue zeitgesteuerte Push-Erinnerung angelegt.';
        } else if (device?.enabled && Number.isFinite(Date.parse(saved.created_at)) && Date.parse(saved.created_at) >= Date.parse(device.activatedAt)) {
          reminderNote = '\nFür dieses Gerät ist die Push-Erinnerung zur gewünschten Uhrzeit vorgemerkt. Die Zustellung kann sich verzögern.';
        } else if (device?.enabled) {
          reminderNote = '\nDieser Eintrag ist nicht als neue Erinnerung nach der Geräteaktivierung bestätigt; ich kann dafür keine Push-Zustellung zusagen.';
        } else {
          reminderNote = '\nNur in LifeCase gespeichert; eine Push-Zustellung auf diesem Gerät ist nicht aktiviert oder nicht bestätigt. Unter «Erinnerungen» kannst du zeitgesteuerte Pushs für künftig neu erstellte Erinnerungen aktivieren.';
        }
      }
      add('assistant', '«' + nameOf(saved) + '» steht ' + (actual.date ?
        'am ' + showDate(actual.date) + (actual.time ? ' um ' + actual.time + ' Uhr' : '') + ' in deiner Planung.' :
        'unter «Aufgaben ohne Datum» in «Meine Woche».') + (dossier ? '\nDossier «' + nameOf(dossier) + '».' : '') + reminderNote,
        saved.id,'Eintrag ansehen','LifeCase hat die ausdrücklich gewünschte Aufgabe lokal gespeichert.');
    }
    draft = null;
  }
  async function reviewReminder(result, epoch) {
    if (result.status !== 'ready') { add('assistant', prompts[result.status] || prompts.unsupported); return; }
    const fields = result.fields;
    const timed = fields.timedReminderRequested === true;
    const device = timed ? await timedPushStatus().catch(() => null) : null;
    if (epoch !== ctx.epoch()) return;
    pendingReminder = result;
    const detail = timed ? (device?.enabled ?
      'Zeitgesteuerte Push-Erinnerungen sind auf diesem Gerät aktiv. Bei einer neuen Erinnerung ist eine Zustellung zur angegebenen Zeit vorgesehen; sie kann sich verzögern.' :
      'Die Erinnerung wird in LifeCase gespeichert. Ein zeitgesteuerter Push auf diesem Gerät ist nicht aktiv oder nicht bestätigt. Unter «Erinnerungen» kannst du Pushs für künftig neu erstellte Erinnerungen aktivieren.') :
      'Ohne Uhrzeit bleibt dies eine Erinnerung in deiner Tagesplanung; es wird kein zeitgesteuerter Push angelegt.';
    add('assistant', 'Bitte prüfe die Erinnerung: «' + fields.title + '» am ' + showDate(fields.date) +
      (fields.time ? ' um ' + fields.time + ' Uhr' : '') + '.\n' + detail + '\nSoll ich sie speichern?');
  }
  async function confirmReminder(epoch) {
    const reminder = pendingReminder;
    if (!reminder) return;
    await addTask(reminder, epoch, null, true);
    if (epoch === ctx.epoch()) pendingReminder = null;
  }
  async function useOpenAI(epoch, question, fallback) {
    const pending = pendingAppointment?.original || draft;
    const context = pending ? [{ role: 'assistant', content: ('Offener Entwurf (noch nicht gespeichert): ' +
      [pending.title, pending.date, pending.time, pending.appointmentProvider, pending.location, pending.appointmentGoal, pending.appointmentExpected]
        .filter(Boolean).join(' · ')).slice(0, 600) }] : [];
    const transcript = history.map((row,i) => ({ role: row.side, content: (row.modelText || row.text).slice(0, i === history.length-1 ? 1800 : 600) }));
    const messages = [...transcript.slice(0, -1), ...context, transcript.at(-1)].slice(-8);
    let result;
    try {
      result = await connection('assistant', { messages, lastDate, intentVersion: 3, sleepDate: question?.plan.morning });
    } catch (error) {
      if (epoch !== ctx.epoch()) return;
      if (fallback) return recordSleepReply(fallback, '', epoch, question);
      throw error;
    }
    if (epoch !== ctx.epoch()) return;
    const latest = history.at(-1)?.text || transcript.at(-1).content;
    const earlier=history.slice(0,-1);
    const checked=guardAssistantResult(result,{input:latest,lastDate,pendingDraft:pending,
      priorUser:earlier.findLast(item=>item.side==='user')?.text,
      priorAssistant:earlier.at(-1)?.side==='assistant'?earlier.at(-1).text:''});
    result=checked.result;
    if (!result) throw userError('Die Antwort von OpenAI war nicht vollständig.');
    if (fallback || result.action === 'sleep') {
      const answer = fallback ?? { date: result.date, wake: result.time };
      return recordSleepReply(answer, '', epoch, question);
    }
    if (result.action === 'appointment') {
      const clarifyDay = appointmentDayQuestion(transcript.at(-1).content);
      if (clarifyDay) { add('assistant', clarifyDay); return; }
    }
    if (result.action === 'workspace') return workspace.execute(result, latest, epoch);
    if (checked.review && ['appointment','task'].includes(result.action)) {
      if (result.caseQuery) return resolveDossier({...result,reviewDraft:true},epoch);
      return reviewGuardedDraft(result,epoch);
    }
    if (result.action === 'chronicle' || result.action === 'case_overview' ||
        (result.caseQuery && ['appointment', 'task'].includes(result.action))) return resolveDossier(result, epoch);
    if (result.action === 'appointment') return beginAppointment(result.fields, epoch);
    if (result.action === 'task') return addTask({ status: 'ready', fields: result.fields }, epoch);
    if (result.action === 'lunch') return suggestLunch(result, epoch);
    if (result.action === 'agenda') return showAgenda(result.date, epoch);
    if (result.action !== 'answer' && result.action !== 'clarify') throw userError('Die Antwort von OpenAI war nicht vollständig.');
    if (result.action==='answer'&&needsAccountFacts(latest)) {
      add('assistant','Dazu möchte ich deine vorhandenen Angaben prüfen statt etwas zu vermuten. Nenne mir den Termin, das Dossier oder die konkrete E-Mail.');
      return;
    }
    add('assistant', result.reply);
  }
  async function reviewGuardedDraft(intent,epoch,dossier=null) {
    if (epoch!==ctx.epoch()) return;
    const fields={...intent.fields,...(dossier?{caseIds:[dossier.id]}:{})};
    if (intent.action==='appointment') {
      const identity=careIdentity(fields);
      if (identity.type||identity.provider) return beginAppointment(fields,epoch,dossier);
    }
    draft=null;
    add('assistant','Ich habe einen Entwurf erstellt. Prüfe die Angaben vor dem Speichern; noch wurde nichts eingetragen.');
    editRecord('Kalender',null,ctx,{...fields,kind:intent.action==='appointment'?'Termin':fields.kind||'Aufgabe',status:'Offen'});
  }
  async function resolveDossier(intent, epoch) {
    const latest = await records();
    if (epoch !== ctx.epoch()) return;
    const { match, choices, mayCreate } = findAssistantDossier(latest, intent.caseQuery);
    if (match && !intent.review) return useDossier(intent, match, epoch);
    if (intent.action === 'chronicle' && intent.review) {
      const review = reviewChronicleDossier(latest, intent.caseQuery, lastChronicleId);
      const preferred = review.choices.find(row => row.id === review.preferred);
      pendingCase = { intent, ...review, review: true };
      add('assistant', preferred ? 'Soll ich das als privaten Nachtrag in «' + nameOf(preferred) + '» festhalten?' :
        'In welchem Dossier soll ich den privaten Nachtrag festhalten?');
      return;
    }
    pendingCase = { intent, choices, mayCreate: mayCreate && !['case_overview','prepare_local','case_document'].includes(intent.action) };
    add('assistant', choices.length ?
      'Welches Dossier meinst du?' :
      mayCreate && !['case_overview','prepare_local','case_document'].includes(intent.action) ? 'Das Dossier wurde nicht gefunden. Du kannst es hier anlegen.' :
      'Ich finde hier kein passendes Dossier. Nenne mir den Dossiernamen.');
  }
  async function chooseDossier(id, epoch) {
    const selection = pendingCase;
    if (!selection) return;
    const latest = await records();
    if (epoch !== ctx.epoch()) return;
    const { intent, choices, mayCreate } = selection;
    const caseId = id === 'new' ? null : choices.find(row => row.id === id)?.id;
    let dossier = caseId ? latest.find(row => row.id === caseId && !row.archived_at && sectionOf(row) === 'Fälle') : null;
    if (id === 'new') {
      if (!mayCreate) return;
      const existing = findAssistantDossier(latest, intent.caseQuery);
      if (existing.match) dossier = existing.match;
      else if (existing.mayCreate) {
        dossier = await saveRecord('Fälle', { title: intent.caseQuery, status: 'Offen', category: 'Weitere' });
        if (epoch !== ctx.epoch()) return;
        ctx.addRecord(dossier);
      }
    }
    if (!dossier) throw userError('Dieses Dossier ist nicht mehr verfügbar.');
    await useDossier(intent, dossier, epoch);
  }
  async function useDossier(intent, dossier, epoch) {
    if (intent.action === 'prepare_local') {
      pendingCase=null;
      return showPreparation(intent.prepRequest,epoch,dossier);
    }
    if(intent.action==='case_document') {
      pendingCase=null;
      // The existing source chooser requires deliberate selection before
      // any linked note/file is read, and gives exact quotations and page labels.
      return workspace.execute({operation:'record_answer',query:nameOf(dossier),section:'Fälle',dossierId:dossier.id},intent.question,epoch);
    }
    if (intent.action === 'case_overview') {
      const latest = await records();
      if (epoch!==ctx.epoch()) return;
      add('assistant',localCaseOverview(latest,dossier),dossier.id,'Dossier öffnen','LifeCase hat die verknüpften Aufgaben, Termine und Dokumente des gewählten Dossiers lokal angezeigt.');
    }
    if (intent.reviewDraft && ['appointment','task'].includes(intent.action)) {
      pendingCase=null;
      return reviewGuardedDraft(intent,epoch,dossier);
    }
    if (intent.action === 'chronicle') {
      const key = await sha256(new Blob([JSON.stringify([dossier.id, intent.fields.date, intent.fields.original])]));
      if (epoch !== ctx.epoch()) return;
      const fields = assistantChronicleFields(intent.fields, dossier.id, key);
      const saved = await saveIntakeRecord(fields, 'Chronik');
      if (epoch !== ctx.epoch()) return;
      ctx.addRecord(saved);
      lastChronicleId = dossier.id;
      add('assistant', '«' + nameOf(saved) + '» ' + (saved.archived_at ? 'liegt im Archiv von' : 'steht in der Chronik von') +
        ' «' + nameOf(dossier) + '».\n' + showDate(fields.date) + ' · ' + fields.source, saved.id, 'Chronikeintrag öffnen','LifeCase hat einen ausdrücklich bestätigten Chronikeintrag lokal gespeichert.');
    }
    if (intent.action === 'appointment') await beginAppointment({ ...intent.fields, caseIds: [dossier.id] }, epoch, dossier);
    if (intent.action === 'task') await addTask({ status: 'ready', fields: { ...intent.fields, caseIds: [dossier.id] } }, epoch, dossier);
    if (epoch === ctx.epoch()) pendingCase = null;
  }
  async function showAgenda(date, epoch, request={kind:'agenda',day:date}) {
    const nextMode=request.mode==='next';
    const rangeMode=Boolean(request.through&&request.through>date);
    const horizon=nextMode?30:rangeMode?Math.round((Date.parse(request.through)-Date.parse(date))/86400000):1;
    const [result, mailOk] = await Promise.all([agendaFor(date,false,horizon), ctx.refreshMailSuggestions()]);
    if (epoch !== ctx.epoch()) return;
    const selection=localAgendaSelection(result.entries,request,new Date());
    const entries=selection.entries;
    const format = item => {
      const source = item.external ? providers[item.external.provider]?.calendar ?? 'Verbundener Kalender' :
        item.kind === 'Schicht' ? 'Schicht in LifeCase' : item.kind;
      const timing = item.continuation ? 'Seit ' + showDate(item.continuation.fromDate) + ', ' + item.continuation.fromTime +
        (item.continuation.until ? ' bis ' + item.continuation.until : '') :
        item.time ? item.time + (item.endTime ? ' bis ' + item.endTime : '') : item.external?.allDay?'Ganztägig':'Uhrzeit offen';
      return (nextMode||rangeMode ? showDate(item.displayDate||item.date)+' · ' : '') + timing + ' · ' +
        (item.external?.title ?? calendarRecordTitle(item.row)) + ' (' + source + ')' +
        (item.spacing ? ' · ' + item.spacing : '');
    };
    const max=rangeMode?20:8;
    const lines=entries.slice(0,max).map(format);
    if(entries.length>max)lines.push((entries.length-max)+' weitere Einträge in diesem Zeitraum findest du im Kalender.');
    const suffix=result.incomplete?' in den erreichbaren Daten':'';
    let lead=entries.length?'Im Kalender und Arbeitsplan'+suffix+':':'Keine Kalendereinträge'+suffix+' gefunden.';
    if(request.care)lead=entries.length?'Passende '+careScopeLabel(request.care)+'-Einträge'+suffix+':':'Keine passenden '+careScopeLabel(request.care)+'-Einträge'+suffix+' gefunden.';
    if(request.mode==='remaining')lead=entries.length?'Heute noch geplant oder offen'+suffix+':':'Keine weiteren geplanten oder offenen Einträge'+suffix+' gefunden.';
    if(request.mode==='work')lead=entries.length?'Deine eingetragenen Arbeitsschichten'+suffix+':':'Keine Arbeitsschicht'+suffix+' eingetragen. Das ist keine Bestätigung, dass du frei hast.';
    if(request.mode==='at'){
      lead=entries.length?'Um '+request.time+' Uhr passende Kalendereinträge'+suffix+':':
        'Um '+request.time+' Uhr keinen '+(request.care?'passenden '+careScopeLabel(request.care):request.medical?'eindeutigen Arzttermin':'passenden Termin')+suffix+' gefunden.';
      if(selection.alternatives?.length)lines.push('Andere Einträge um diese Uhrzeit:',...selection.alternatives.slice(0,3).map(format));
      if(selection.untimed)lines.push(selection.untimed+' weitere passende Termine haben keine eingetragene Uhrzeit.');
    }
    if(nextMode){
      const label=careScopeLabel(request.care)||'Termin';
      lead=entries.length?'Nächster bekannter '+label+' bis '+showDate(selection.through)+(selection.untimed?' (Uhrzeit mancher Termine offen)':'')+':':
        'Keinen weiteren '+label+' bis '+showDate(selection.through)+suffix+' gefunden.';
      if(selection.untimed)lines.push('Für '+selection.untimed+' frühere oder gleich datierte Termine fehlt die Uhrzeit. Ihre Reihenfolge ist nicht sicher.');
    }
    if(result.incomplete)lines.push('Ein Teil der externen Kalender ist gerade nicht erreichbar. Der Überblick ist unvollständig.');
    if(!mailOk)lines.push('Offene Mailvorschläge konnten gerade nicht aktualisiert werden.');
    if((!request.mode||request.mode==='remaining')&&!request.care&&!rangeMode){
      const taskContext=localTaskOverview(result.originals,date,true);
      if(taskContext.overdue.length)lines.push('Noch offen vor diesem Tag ('+taskContext.overdue.length+'): '+taskContext.overdue.slice(0,3).map(item=>calendarRecordTitle(item.row)).join(', ')+'.');
      if(taskContext.withoutDate.length)lines.push('Aufgaben ohne Datum ('+taskContext.withoutDate.length+'): '+taskContext.withoutDate.slice(0,3).map(nameOf).join(', ')+'.');
    }
    agendaDay=nextMode&&entries.length?entries[0].date:date;
    lastAgendaDate=agendaDay;
    add('assistant', (nextMode?'':showDate(date)+(rangeMode?' bis '+showDate(request.through):'')+'\n')+lead+'\n'+lines.join('\n'),
      '', '', 'LifeCase hat geprüfte Kalendereinträge lokal angezeigt.');
    // Only the app displays personal proposal data. It is not added to the model transcript.
    agendaEntries = result.entries.filter(item => item.state === 'Offen');
  }
  async function showPreparation(request,epoch,dossier=null){
    const day=request.day||today();
    const result=await agendaFor(day,false,request.day?1:30);
    if(epoch!==ctx.epoch())return;
    const candidates=localPreparationCandidates(result.originals,request,new Date(),dossier,result.events);
    const refreshExternal=async item=>{
      const current=await agendaFor(item.date,false,1);
      if(epoch!==ctx.epoch())return;
      const event=current.events.find(event=>{
        const src=preparationSource({external:event,kind:'Termin'});
        return src?.key===item.sourceKey && event.date===item.date;
      });
      if(!event||event.lifeCasePause||event.allDay||event.busy===false)throw userError('Der externe Termin konnte nicht erneut bestätigt werden. Prüfe den Kalender und frage erneut.');
      const src=preparationSource({external:event,kind:'Termin'});
      if(src.time!==item.time||src.title!==item.title)throw userError('Der externe Termin hat sich geändert. Frage noch einmal nach der Vorbereitung.');
      return event;
    };
    workspace.offerPreparations(candidates,epoch,{dossier,incomplete:result.incomplete,refreshExternal});
  }
  async function showLocalContext(request,epoch) {
    if(request.kind==='clarify') {add('assistant',request.reply);return;}
    if(request.kind==='agenda') return showAgenda(request.day,epoch,request);
    if(request.kind==='case') return resolveDossier({action:'case_overview',caseQuery:request.query},epoch);
    if(request.kind==='case_document') return resolveDossier({action:'case_document',caseQuery:request.query,question:request.question},epoch);
    if(request.kind==='prepare'){
      if(request.caseQuery)return resolveDossier({action:'prepare_local',caseQuery:request.caseQuery,prepRequest:request},epoch);
      return showPreparation(request,epoch);
    }
    if(request.kind==='tasks') {
      const rows=await records();
      if(epoch!==ctx.epoch())return;
      lastAgendaDate=request.day;
      add('assistant',localTaskOverview(rows,request.day,request.explicitDate,request.through).text,'','','LifeCase hat offene Aufgaben und Fristen lokal angezeigt.');
      return;
    }
    if(request.kind==='decision_appointments') {
      // Same pending rows and validation as the visible Decision Inbox. This
      // question requires no provider calendar fetch and no AI request.
      const ok=await ctx.refreshMailSuggestions(true).catch(()=>false);
      if(epoch!==ctx.epoch())return;
      const suggestions=ctx.mailSuggestions();
      const todayDate=today();
      const model=buildDecisionInbox({suggestions,today:todayDate});
      const entries=model.mail;
      const count=entries.length;
      const partial=!ok||suggestions.length>=100;
      const lines=[];
      if(request.reportedCount!==undefined){
        if(partial) lines.push('Die Zahl auf der Seite kann ich gerade nicht vollständig abgleichen.');
        else if(request.reportedCount===count) lines.push('Genau, die '+count+' beziehen sich auf die noch offenen Terminvorschläge, nicht auf deinen heutigen Kalender.');
        else lines.push('Nach der Aktualisierung sehe ich '+count+' statt '+request.reportedCount+' offene Terminvorschläge.');
      }
      lines.push(partial?'Mindestens '+count+' bekannte offene Terminvorschläge (Abruf möglicherweise unvollständig).':
        count===1?'1 offener Terminvorschlag zur Prüfung:':count+' offene Terminvorschläge zur Prüfung:');
      for (const [i,entry] of entries.entries()) {
        const when=[showDate(entry.proposal.date),entry.proposal.time&&entry.proposal.time+' Uhr'].filter(Boolean).join(' · ');
        lines.push((i+1)+'. '+entry.title+' · '+when+' · '+entry.source);
      }
      if(!count&&!partial)lines.push('Es wartet momentan kein Mailtermin auf deine Entscheidung.');
      if(count)lines.push('Das sind Vorschläge aus E-Mails, keine bestätigten Kalendereinträge. Ich habe nichts übernommen oder geändert.');
      decisionProposalIds=entries.map(({id,title})=>({id,title}));
      add('assistant',lines.join('\n'),'','','LifeCase hat die offenen Terminvorschläge lokal aus der Entscheidungsübersicht angezeigt.');
      return;
    }
    if(request.kind==='decisions') {
      const day=request.day||today();
      const through=request.through||shiftDate(day,30);
      const scoped=Boolean(request.through);
      const horizon=Math.max(1,Math.round((Date.parse(through)-Date.parse(day))/86400000));
      // The assistant's decision check is independent of the selected month
      // behind its dialog. Never reuse a past month's external events as today.
      const [result,mailOk]=await Promise.all([agendaFor(day,false,horizon),ctx.refreshMailSuggestions(true)]);
      if(epoch!==ctx.epoch())return;
      const model=buildDecisionInbox({rows:result.originals,external:result.events,suggestions:ctx.mailSuggestions().filter(item=>item.details?.date>=today()),today:day,...(scoped?{through}: {})});
      const prefix=(!mailOk||result.incomplete)?'Mindestens eine Quelle konnte nicht vollständig aktualisiert werden. Angezeigt werden nur bekannte Daten.\n':'';
      const collisions=model.collisions;
      const lines=[...(scoped?[showDate(day)+' bis '+showDate(through)]:[]),model.mail.length+' offene Mailvorschläge',...(scoped?[]:[model.deferred.length+' zurückgestellte Scans']),collisions.length+(collisions.length===30?'+':'')+' bekannte Zeitkonflikte (externe Kalender bis '+showDate(through)+')'];
      for(const entry of model.mail.slice(0,5)){
        const newer=[showDate(entry.proposal.date),entry.proposal.time].filter(Boolean).join(' ');
        const older=entry.matches.slice(0,3).map(event=>[showDate(event.date),event.time,event.source].filter(Boolean).join(' ')).join(' / ');
        lines.push(entry.title+' · '+entry.source+' · '+(older?'Vorhanden: '+older+' · Neu: ':'Vorgeschlagen: ')+newer);
      }
      const eventLabel=item=>[showDate(item.date),item.time,item.endTime&&'bis '+item.endTime,item.title,'('+item.source+')'].filter(Boolean).join(' ');
      for (const {first,other} of collisions.slice(0,6)) {
        lines.push('Überschneidung: '+eventLabel(first)+' / '+eventLabel(other));
      }
      if(collisions.length>6)lines.push('Weitere Überschneidungen findest du unter «Entscheidungen».');
      lines.push('Prüfe offene Vorschläge und Überschneidungen unter «Entscheidungen». Bis zu deiner Bestätigung bleibt der Kalender unverändert.');
      showOtherMailQuestions=true;
      add('assistant',prefix+lines.join('\n'),'','','LifeCase hat die offenen Entscheidungen lokal angezeigt.');
    }
  }
  function mailQuestions() {
    if (busy || pendingCase || pendingAppointment || proposal || draft || pendingReminder) return [];
    const date = agendaDay || today();
    return pendingAgenda(ctx.mailSuggestions(), date, agendaDay ? date : shiftDate(date, 7));
  }
  function mailQuestion() {
    const items = mailQuestions();
    if (!items.length || (history.length && !agendaDay && !showOtherMailQuestions)) return '';
    const shown = items.slice(0, (agendaDay || showOtherMailQuestions) ? 3 : 1);
    return '<div class="assistant-bubble assistant"><p>' + (agendaDay ? 'Noch nicht im Kalender:' : 'Ein Mailtermin braucht deine Prüfung:') + '</p>' +
      shown.map(item => '<p>' + esc(item.title + ' · ' + showDate(item.date) + ' · ' + item.source +
        (agendaDay && agendaOverlap(item, agendaEntries) ? ' · Mögliche Überschneidung' : '') + '\n' + proposalQuestion(item)) +
        '</p>' + button('Vorschlag und Quelle prüfen', 'assistant-mail-review', item.id, 'mail')).join('') +
      (items.length > shown.length ? '<p>Weitere offene Vorschläge findest du unter «Terminprüfung».</p>' : '') + '</div>';
  }
  function content(sleep) {
    const messages = history.length ? history.map(row => '<div class="assistant-bubble ' + row.side + '"><p>' + esc(row.text) + '</p>' +
      (row.record ? button(row.label,'open',row.record,row.label === 'Dossier öffnen' ? 'folder' : 'calendar') : '') + '</div>').join('') :
      '<div class="assistant-bubble assistant"><p>' + (aiAvailable ?
      'Was möchtest du erledigen? Du kannst mir zum Beispiel deine Einkaufsliste diktieren, nach einer E-Mail fragen oder einen Termin verschieben.' :
      'Erfasse einen Termin oder eine Aufgabe oder suche eine Mittagspause.') + '</p></div>';
    const starters = !history.length && !sleep ? '<div class="chat-starters"><span>Zum Einstieg</span><div class="actions">' +
      [['Was steht morgen an?', 'calendar'],['Morgen arbeite ich von ', 'briefcase'],['Aufgabe: ', 'tasks']]
        .map(([text,symbol]) => button(text.trim(), 'chat-starter', text, symbol)).join('') + '</div></div>' : '';
    const openDecisionIds=new Set(ctx.mailSuggestions().map(item=>item.id));
    const currentDecisionProposals=decisionProposalIds.filter(item=>openDecisionIds.has(item.id));
    const decisionControls = !busy && currentDecisionProposals.length ?
      '<div class="assistant-tools"><div class="actions">' +
      currentDecisionProposals.map(({id,title}, index) => button('Prüfen · '+(index+1)+'. '+title,'assistant-mail-review',id,'mail')).join('') + '</div></div>' : '';
    const controls = !proposal ? '' :
      '<div class="assistant-tools">' +
      (proposal.destinations.length ? '<label class="input-wrap">Blockieren in<select data-lunch-target>' +
        options([['', 'LifeCase'], ...proposal.destinations.map(key => [key, providers[key].calendar])], target) + '</select></label>' : '') +
      '<div class="actions">' + button('Ja, bitte','lunch-confirm','','check','primary') +
        button('Andere Zeit','lunch-other','','clock') + button('Nein','lunch-cancel') + '</div></div>';
    const status = aiAvailable === null ? 'OpenAI-Verbindung wird geprüft …' :
      aiAvailable === 'unreachable' ? 'LifeCase versucht die KI-Verbindung beim Senden erneut.' :
      aiAvailable ? 'OpenAI verarbeitet deine Chatnachricht und bei einer Auswertung die dafür ausgewählten Inhalte.' : 'OpenAI ist für dieses Konto noch nicht aktiviert.';
    const caseControls = !busy && pendingCase ? '<div class="assistant-tools" aria-label="Dossier auswählen">' +
      pendingCase.choices.slice(0, 8).map(row => button(pendingCase.review ? 'In «' + nameOf(row) + '» speichern' : nameOf(row),
        'assistant-case', row.id, 'folder', pendingCase.preferred === row.id ? 'primary' : '')).join('') +
      (pendingCase.mayCreate ?
        button('Dossier «' + pendingCase.intent.caseQuery + '» anlegen', 'assistant-case', 'new', 'plus') : '') +
      button('Abbrechen', 'assistant-case', 'cancel') + '</div>' : '';
    const appointmentControls = !busy && pendingAppointment && !pendingCase ?
      '<div class="assistant-tools"><div class="actions">' +
      button('Termin prüfen', 'care-review', '', 'calendar', 'primary') + button('Entwurf verwerfen', 'care-discard') +
      '</div></div>' : '';
    const reminderControls = !busy && pendingReminder ? '<div class="assistant-tools"><div class="actions">' +
      button('Erinnerung speichern', 'timed-reminder-confirm', '', 'check', 'primary') + button('Verwerfen', 'timed-reminder-discard') + '</div></div>' : '';
    return '<p class="hint assistant-running">' + status + '</p>' + (history.length || !sleep ? messages : '') + starters + decisionControls + caseControls + appointmentControls + reminderControls + (!busy ? workspace.buttons() : '') +
      (!busy ? controls + sleepBubble(sleep) + mailQuestion() : '<p class="hint assistant-running" role="status">Einen Moment …</p>');
  }
  function open(autoLunch = false, sleepDay = '') {
    sleepEditingDay = sleepDay;
    let shownSleep = openSleepQuestion();
    const dialog = openDialog('LifeCase-Assistent', '<div class="assistant-thread" aria-live="polite">' + content(shownSleep) + '</div>' +
      '<form class="assistant-form"><button type="button" class="icon-btn" data-assistant-lunch-tool aria-label="Mittagspause finden">' + icon('sun', 20) + '</button>' +
      '<textarea name="request" aria-label="Deine Nachricht" maxlength="1800" rows="2" placeholder="Was möchtest du erledigen?" ' +
      'enterkeyhint="send" autocomplete="off" required>' + esc(pendingMessage) + '</textarea>' +
      '<button type="submit" class="button primary" aria-label="Nachricht senden">' +
      icon('arrow', 21) + '</button></form>');
    const form = dialog.querySelector('.assistant-form');
    const thread = dialog.querySelector('.assistant-thread');
    const field = form.elements.request;
    const submit = form.querySelector('[type=submit]');
    const scrollToEnd = () => { thread.scrollTop = thread.scrollHeight; };
    const draw = () => {
      shownSleep = openSleepQuestion();
      thread.innerHTML = content(shownSleep);
      scrollToEnd();
      submit.disabled = busy;
    };
    trackViewport(dialog, form, scrollToEnd);
    field.addEventListener('input', () => { pendingMessage = field.value; });
    field.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      if (!submit.disabled && field.value.trim()) form.requestSubmit();
    });
    async function run(action, retryText = '') {
      if (busy) return;
      const epoch = ctx.epoch();
      busy = true;
      draw();
      try { await action(epoch); }
      catch (error) {
        if (epoch === ctx.epoch()) {
          add('assistant', message(error));
          if (retryText && !pendingMessage) {
            pendingMessage = retryText;
            if (field.isConnected && !field.value) field.value = retryText;
          }
        }
      }
      finally {
        if (epoch === ctx.epoch()) {
          busy = false;
          if (form.isConnected) draw();
          else if (dialog.open && dialog.querySelector('.assistant-thread')) open();
        }
      }
    }
    function find(epoch) {
      target = '';
      proposal = null;
      return suggestLunch({ date: today(), duration: 45 }, epoch);
    }
    function cancel() { proposal = null; add('assistant', 'Die Zeit bleibt frei.'); draw(); }
    function alternative(epoch) {
      if (!proposal) return;
      const current = proposal;
      proposal = null;
      return suggestLunch(current, epoch, current.endTime);
    }
    thread.addEventListener('change', event => {
      if (event.target.matches('[data-lunch-target]')) target = event.target.value;
    });
    thread.addEventListener('click', event => {
      const control = event.target.closest('button');
      if (control?.hasAttribute('data-chat-starter')) {
        field.value = control.dataset.chatStarter;
        pendingMessage = field.value;
        field.focus();
        return;
      }
      if (control?.hasAttribute('data-workspace-choice')) { run(() => workspace.choose(Number(control.dataset.workspaceChoice))); return; }
      if (control?.hasAttribute('data-sleep-reply') && shownSleep) {
        const wake = control.dataset.sleepReply;
        const question = shownSleep;
        run(epoch => recordSleepReply({ date: question.plan.morning, wake }, wake ? wake + ' Uhr' : 'Ausschlafen', epoch, question));
        return;
      }
      if (control?.hasAttribute('data-assistant-case')) {
        const id = control.dataset.assistantCase;
        if (id === 'cancel') { pendingCase = null; add('assistant', 'Auswahl abgebrochen.'); draw(); }
        else run(epoch => chooseDossier(id, epoch));
        return;
      }
      if (control?.hasAttribute('data-timed-reminder-confirm')) { run(confirmReminder); return; }
      if (control?.hasAttribute('data-timed-reminder-discard')) { pendingReminder = null; add('assistant', 'Entwurf verworfen.'); draw(); return; }
      if (control?.hasAttribute('data-assistant-mail-review')) { ctx.reviewMailSuggestion(control.dataset.assistantMailReview); return; }
      if (control?.hasAttribute('data-care-review')) { reviewAppointment(); return; }
      if (control?.hasAttribute('data-care-discard')) {
        pendingAppointment = null;
        add('assistant', 'Entwurf verworfen.');
        draw();
        return;
      }
      if (control?.hasAttribute('data-lunch-confirm')) { add('user', 'Ja, bitte'); run(blockLunch); }
      if (control?.hasAttribute('data-lunch-cancel')) cancel();
      if (control?.hasAttribute('data-lunch-other')) run(alternative);
    });
    form.querySelector('[data-assistant-lunch-tool]').addEventListener('click', () => run(find));
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (busy) return;
      const text = field.value.trim();
      if (!text) return;
      const question = shownSleep;
      const previousLocalKind=lastLocalKind;
      lastLocalKind='';
      decisionProposalIds=[];
      if (pendingReminder && (isYes(text) || isNo(text))) {
        field.value = ''; pendingMessage = ''; add('user', text);
        if (isNo(text)) { pendingReminder = null; add('assistant', 'Entwurf verworfen.'); draw(); return; }
        return run(confirmReminder);
      }
      const existingRequest=localExistingActionRequest(text,new Date());
      if (existingRequest && !isReadOnlyQuestion(text)) {
        workspace.clear(); field.value='';pendingMessage='';
        agendaDay='';agendaEntries=[];showOtherMailQuestions=false;
        pendingReminder=null;pendingCase=null;pendingAppointment=null;proposal=null;draft=null;
        add('user',text);
        return run(epoch=>workspace.offerExistingAction(existingRequest,epoch),text);
      }
      // A direct reminder is parsed locally before consulting the model. It
      // acquires no scheduling permission from probabilistic interpretation.
      if (isReminderCommand(text) && !isReadOnlyQuestion(text)) {
        workspace.clear(); field.value = ''; pendingMessage = '';
        agendaDay = ''; agendaEntries = []; showOtherMailQuestions = false;
        pendingReminder = null; pendingCase = null; pendingAppointment = null; proposal = null; draft = null;
        add('user', text);
        if (uncertainInput(text)) { add('assistant', 'Bitte bestätige einen eindeutigen Zeitpunkt für die Erinnerung. Ich habe nichts gespeichert.'); draw(); return; }
        return run(epoch => reviewReminder(interpretTask(text), epoch), text);
      }
      const directLunch=directLunchRequest(text);
      if(directLunch) {
        workspace.clear();field.value='';pendingMessage='';
        agendaDay='';agendaEntries=[];showOtherMailQuestions=false;
        pendingReminder=null;pendingCase=null;pendingAppointment=null;proposal=null;draft=null;target='';
        add('user',text);
        if(directLunch.status==='clarify') {
          add('assistant','Bitte nenne einen eindeutigen Tag und die gewünschte Dauer der Mittagspause. Ich habe nichts gespeichert.');draw();return;
        }
        return run(epoch=>suggestLunch(directLunch,epoch),text);
      }
      pendingReminder = null;
      const localRequest=localContextRequest(text,new Date(),lastAgendaDate,{view:ctx.view(),previous:previousLocalKind});
      if(localRequest) {
        lastLocalKind=localRequest.kind;
        workspace.clear();
        field.value='';pendingMessage='';
        agendaDay='';agendaEntries=[];showOtherMailQuestions=false;
        add('user',text);
        return run(epoch=>showLocalContext(localRequest,epoch),text);
      }
      const mail = mailQuestions();
      const candidateReply = mail.length ? mailProposalReply(text) : null;
      const reply = candidateReply && (!history.length || agendaDay || showOtherMailQuestions || candidateReply.explicitMail) ? candidateReply : null;
      if (reply) {
        field.value = '';
        pendingMessage = '';
        add('user', text, '', '', 'Der Nutzer hat eine lokale Rückfrage zu einem Mailvorschlag beantwortet.');
        if (reply.time && question && !reply.explicitMail && !/^nein[, ]/i.test(text)) {
          add('assistant', 'Meinst du die Aufstehzeit oder den Mailtermin? Schreib zum Beispiel «Mailtermin: 14:30» oder wähle den Vorschlag.');
          draw();
          return;
        }
        if (mail.length !== 1) {
          showOtherMailQuestions = true;
          add('assistant', 'Welchen Mailtermin meinst du? Öffne den passenden Vorschlag über «Vorschlag und Quelle prüfen».');
          draw();
          return;
        }
        if (reply.action === 'leave') {
          add('assistant', 'Der Vorschlag bleibt offen. Ich habe nichts im Kalender eingetragen.');
          draw();
          return;
        }
        return run(async epoch => {
          const opened = await ctx.reviewMailReply(mail[0].id, reply.time ?? '');
          if (!opened && epoch === ctx.epoch()) add('assistant', 'Der Vorschlag ist gerade nicht verfügbar. Prüfe ihn unter «Terminprüfung».');
        });
      }
      const shift = interpretWorkShift(text);
      const answer = !isReadOnlyQuestion(text) ? readSleepReply(text, question?.plan.morning) : null;
      if (!shift && !answer && aiAvailable === null) { ctx.notify('Die KI-Verbindung wird noch geprüft. Deine Nachricht bleibt erhalten.'); return; }
      workspace.clear();
      agendaDay = ''; agendaEntries = []; showOtherMailQuestions = false;
      field.value = '';
      pendingMessage = '';
      add('user', text);
      if (shift) {
        if (shift.status === 'ready') {
          add('assistant', 'Ich habe eine Arbeitsschicht erkannt. Prüfe den Entwurf vor dem Speichern.');
          editRecord('Kalender', null, ctx, shift.fields);
        } else {
          add('assistant', 'Für die Schicht brauche ich den Tag sowie Beginn und Ende, zum Beispiel «Morgen arbeite ich von 10:30 bis 18:00».');
          draw();
        }
        return;
      }
      if (proposal && isYes(text)) return run(blockLunch);
      if (proposal && isNo(text)) return cancel();
      if (proposal && /^(?:andere zeit|später)[.! ]*$/i.test(text)) return run(alternative);
      proposal = null;
      if (pendingAppointment && !pendingCase && isYes(text)) { reviewAppointment(); return; }
      if (aiAvailable) {
        if (pendingCase && isNo(text)) { pendingCase = null; add('assistant', 'Auswahl abgebrochen.'); draw(); return; }
        const picked = pendingCase && (pendingCase.preferred && isYes(text) ?
          pendingCase.choices.find(row => row.id === pendingCase.preferred) : findAssistantDossier(pendingCase.choices, text).match);
        if (picked) return run(epoch => chooseDossier(picked.id, epoch));
        pendingCase = null;
        return run(epoch => useOpenAI(epoch, question, answer), text);
      }
      if (answer) return run(epoch => recordSleepReply(answer, '', epoch, question), text);
      if (isReadOnlyQuestion(text)) {
        add('assistant','Diese Auskunft kann ich gerade nicht zuverlässig prüfen. Ich habe keinen Eintrag verändert.');draw();return;
      }
      if(uncertainInput(text)){
        add('assistant','Diese Angaben sind noch nicht eindeutig. Bitte bestätige Tag und Uhrzeit bzw. die gewünschte Aktion; ich habe nichts geändert.');draw();return;
      }
      const task = interpretTask(text);
      const request = lunchRequest(text);
      if (task) return run(epoch => addTask(task, epoch));
      if (request) { target = ''; return run(epoch => suggestLunch(request, epoch)); }
      run(epoch => addAppointment(text, epoch));
    });
    draw();
    if (aiAvailable !== true) {
      const epoch = ctx.epoch();
      connection('assistant-status').then(result => { if (epoch === ctx.epoch()) aiAvailable = result.available === true; })
        .catch(() => { if (epoch === ctx.epoch()) aiAvailable = 'unreachable'; })
        .finally(() => { if (epoch === ctx.epoch() && form.isConnected) draw(); });
    }
    const mailEpoch = ctx.epoch();
    ctx.refreshMailSuggestions().finally(() => { if (mailEpoch === ctx.epoch() && form.isConnected) draw(); });
    if (autoLunch && !proposal) run(find);
  }
  return { open, openQuickAppointment, reset };
}

// Keep the composer above the iOS keyboard and the message list independently scrollable.
function trackViewport(dialog, form, scrollToEnd) {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const events = new AbortController();
  function update() {
    if (!matchMedia('(max-width: 620px)').matches) return;
    const height = Math.max(0, Math.min(viewport.height - 16, 590));
    dialog.style.setProperty('--assistant-top', Math.max(0, viewport.offsetTop + viewport.height - height - 8) + 'px');
    dialog.style.setProperty('--assistant-height', height + 'px');
    requestAnimationFrame(scrollToEnd);
  }
  const observer = new MutationObserver(() => { if (!form.isConnected) cleanup(); });
  function cleanup() {
    events.abort();
    observer.disconnect();
    if (!dialog.querySelector('.assistant-form')) {
      dialog.style.removeProperty('--assistant-top');
      dialog.style.removeProperty('--assistant-height');
    }
  }
  observer.observe(dialog, { childList: true });
  viewport.addEventListener('resize', update, { signal: events.signal });
  viewport.addEventListener('scroll', update, { signal: events.signal });
  dialog.addEventListener('close', cleanup, { once: true, signal: events.signal });
  update();
}


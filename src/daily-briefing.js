import { connection } from './connections-api.js';
import { displayedAgenda, providers } from './connected-model.js';
import { calendarRecordTitle } from './calendar-assistant.js';
import { findLunchSlot } from './lunch.js';
import { CH_ZONE, isActive, nameOf, reminderDue, sectionOf, shiftDate, showDate, today, value } from './model.js';
import { isOpenTask, planningKinds, preparationSource } from './planning.js';
import { icon } from './icons.js';
import { button, esc, jump } from './ui.js';
import { groupWorkdays } from './workday.js';

const appointmentKinds = new Set(['Termin', 'Gespräch', 'Arztbesuch']);
const clock = new Intl.DateTimeFormat('sv-SE', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: CH_ZONE });

// The brief is a local view of loaded records, not another AI-generated agenda.
const clockText = value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const calendarDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
const titleText = (value, fallback) => String(value || '').trim().replace(/\s+/g, ' ').slice(0, 160) || fallback;
// A provider entry explicitly marked free stays in the timeline, but is not
// an appointment obligation to prioritise, count or suggest preparing.
const isAppointment = item => appointmentKinds.has(item.kind) && !item.external?.lifeCasePause && item.external?.busy !== false;
const nextAppointment = item => isAppointment(item) && !item.external?.allDay;
const scheduleTitle = item => titleText(item.external?.title || (item.row ? calendarRecordTitle(item.row) : ''),
  item.kind === 'Schicht' ? 'Arbeitsschicht' : 'Termin ohne Titel');
const targetFor = item => item.external ? ['external-open', [item.external.provider, item.external.id, item.external.date].join('|')] :
  item.row?.id ? ['open', item.row.id] : ['view', 'Kalender'];
const recordTarget = row => row?.id ? ['open', row.id] : ['view', 'Erinnerungen'];
const scheduleKey = item => item.external ? ['external', item.external.provider, item.external.id, item.external.originalDate || item.date].join('|') :
  ['local', item.row?.id, item.kind, item.date, item.time].join('|');

export function briefingCalendarIncomplete({ connected, lastSync, error, now = new Date() }) {
  if (!lastSync || error || !connected?.accounts) return true;
  const wanted = Object.keys(providers).filter(key => connected.accounts[key]?.connected);
  if (!wanted.length) return false;
  const [from, through, ...loaded] = (connected.eventsKey || '').split('|');
  const day = today(now);
  return !connected.eventsLoaded || connected.calendarLoading || !!connected.calendarErrors?.length ||
    !calendarDate(from) || !calendarDate(through) || from > day || through < shiftDate(day, 1) ||
    wanted.some(key => !loaded.includes(key));
}

function nextSchedule(agenda, day, time, predicate) {
  const seen = new Set();
  const candidates = [];
  for (const item of agenda) {
    if (!predicate(item) || !calendarDate(item.date) || (!item.row?.id && !item.external?.id)) continue;
    const key = scheduleKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    const originalDate = calendarDate(item.external?.originalDate) ? item.external.originalDate : item.date;
    const endDate = calendarDate(item.endDate) && item.endDate >= originalDate ? item.endDate : originalDate;
    const start = clockText(item.time) && originalDate === item.date ? item.time : '';
    const end = clockText(item.endTime) ? item.endTime : '';
    // A running interval requires its known end. Unknown-duration appointments do not
    // get an invented end time; once their recorded start has passed they are not "next".
    if (originalDate > day || endDate < day) continue;
    const running = end && endDate >= day && (endDate > day || end > time) &&
      (originalDate < day || start && start < time);
    if (running) {
      candidates.push({ rank: 0, sort: endDate + end, item, label: 'Geplant bis ' +
        (endDate > day ? showDate(endDate) + ', ' : '') + end + ' Uhr' });
    } else if (originalDate === day && start && start >= time) {
      const until = end && (endDate > day || end > start) ? '–' + end + (endDate > day ? ' (bis ' + showDate(endDate) + ')' : '') : '';
      candidates.push({ rank: 1, sort: start, item, label: start + until + ' Uhr' });
    } else if (originalDate === day && !start) {
      candidates.push({ rank: 2, sort: '', item, label: 'Uhrzeit offen' });
    }
  }
  candidates.sort((a, b) => a.rank - b.rank || a.sort.localeCompare(b.sort));
  const first = candidates[0];
  return first ? { label: first.label, title: scheduleTitle(first.item), kind: first.item.kind,
    target: targetFor(first.item), rank: first.rank } : null;
}

function localBriefing(rows, agenda, day, through, now) {
  const time = clock.format(now);
  const todayAppointment = nextSchedule(agenda, day, time, nextAppointment);
  // Keep a split shift's real working segments separate here. The grouped workday may
  // extend over lunch, but that is not a running work segment.
  const todayWork = nextSchedule(agenda, day, time, item => item.kind === 'Schicht');
  const tomorrowFirst = nextSchedule(agenda, through, '00:00', item => nextAppointment(item) || item.kind === 'Schicht');
  const byDeadline = (a, b) => (a.date + (a.time || '24:00')).localeCompare(b.date + (b.time || '24:00'));
  const urgent = agenda.filter(item => planningKinds.includes(item.kind) && calendarDate(item.date) && item.date <= day)
    .sort(byDeadline).map(item => ({ date: item.date, label: item.date < day ? 'Überfällig · Frist ' + showDate(item.date) :
      'Heute fällig' + (clockText(item.time) ? ' · ' + item.time + ' Uhr' : ''),
      title: scheduleTitle(item), target: targetFor(item) }));
  const overdue = urgent.filter(item => item.date < day);
  const due = urgent.filter(item => item.date === day);
  const undated = rows.filter(row => isOpenTask(row) && !value(row, 'date')).map(row =>
    ({ title: titleText(nameOf(row), 'Aufgabe ohne Titel'), target: recordTarget(row) }));
  const documents = rows.filter(row => isActive(row) && ['Arztzeugnisse', 'Rezepte'].includes(sectionOf(row)) &&
    value(row, 'expiryReminder') !== 'off' && calendarDate(value(row, 'validUntil')) &&
    value(row, 'validUntil') <= shiftDate(day, 7)).map(row => {
      const date = value(row, 'validUntil');
      return { date, label: date < day ? 'Abgelaufen · ' + showDate(date) : date === day ? 'Heute gültig bis' :
        'Gültig bis ' + showDate(date), title: titleText(nameOf(row), sectionOf(row)), target: recordTarget(row) };
    }).sort((a, b) => {
      const expiredA = a.date < day, expiredB = b.date < day;
      return expiredA !== expiredB ? (expiredA ? -1 : 1) : expiredA ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date);
    });
  return { todayAppointment, todayWork, tomorrowFirst, overdue: overdue.slice(0, 3), due: due.slice(0, 3),
    overdueCount: overdue.length, dueCount: due.length, undated: undated.slice(0, 2), undatedCount: undated.length,
    documents: documents.slice(0, 3), expiredCount: documents.filter(item => item.date < day).length,
    expiringCount: documents.filter(item => item.date >= day).length };
}

export function briefingSnapshot(rows, events, suggestions = 0, now = new Date(), automaticRows = []) {
  const day = today(now);
  const through = shiftDate(day, 1);
  const agenda = displayedAgenda(rows, events).filter(item => item.state === 'Offen');
  const grouped = groupWorkdays(agenda);
  const local = localBriefing(rows, agenda, day, through, now);
  // These named entries remain local; the AI briefing receives facts only.
  local.automaticMail=automaticRows.map(row=>({title:titleText(nameOf(row),'Termin'),target:recordTarget(row),
    label:[showDate(value(row,'date')),value(row,'time')?value(row,'time')+' Uhr':'',providers[value(row,'intakeSource')]?.title].filter(Boolean).join(' · ')}));
  const days = [day, through].map(date => {
    const items = grouped.filter(item => item.date === date);
    const scheduled = items.filter(item => isAppointment(item) || item.kind === 'Schicht');
    return {
      appointments: items.filter(isAppointment).length,
      shifts: items.filter(item => item.kind === 'Schicht').length,
      tasks: items.filter(item => planningKinds.includes(item.kind)).length,
      firstTime: scheduled.find(item => clockText(item.time))?.time || '',
      tight: scheduled.filter(item => item.spacing === 'Knapp').length,
      overlaps: scheduled.filter(item => item.spacing === 'Überschneidung').length,
    };
  });
  const overdue = local.overdueCount;
  const openTasks = rows.filter(isOpenTask).length;
  const reminders = agenda.filter(item => reminderDue(item, day, now)).length;
  const expiring = local.expiringCount;
  const options = {};
  const next = agenda.find(item => item.date >= day && item.date <= through && nextAppointment(item) &&
    (item.date !== day || !item.time || item.time >= clock.format(now)) && preparationSource(item));
  if (next) options.prepare = next.external ?
    ['Termin vorbereiten', 'planner-external', [next.external.provider, next.external.id, next.external.date].join('|'), 'tasks'] :
    ['Termin vorbereiten', 'planner-prepare', next.row.id, 'tasks'];
  if (reminders || expiring) options.reminders = ['Erinnerungen öffnen', 'view', 'Erinnerungen', 'bell'];
  if (overdue || openTasks || days.some(item => item.tasks || item.tight || item.overlaps)) {
    options.week = ['Woche planen', 'view', 'Meine Woche', 'week'];
  }
  if (suggestions) options.mail = ['Terminvorschläge prüfen', 'view', 'Terminprüfung', 'mail'];
  if (days[0].appointments >= 2 && !grouped.some(item => item.date === day && item.lunch) && findLunchSlot(agenda, day, { now })) {
    options.lunch = ['Mittagspause suchen', 'assistant-lunch', '', 'sun'];
  }
  // The separate local field never enters the connection() payload in refresh().
  return { options, local, facts: { day, days, overdue, openTasks, reminders, expiring, suggestions, actions: Object.keys(options) } };
}

const sentence = (label, item) => label + ': ' + item.label + ' · ' + item.title;
const countLabel = (number, one, many) => number ? number + ' ' + (number === 1 ? one : many) : '';

function localDetails(snapshot, partial) {
  const local = snapshot.local;
  if (!local) return '';
  const row = (label, item) => '<p><strong>' + esc(label) + '</strong> · ' + esc(item.label) + ' · ' +
    jump(item.title, ...item.target) + '</p>';
  const schedule = [
    local.todayAppointment && row(local.todayAppointment.rank === 0 ? 'Aktueller Termin (geplant)' :
      local.todayAppointment.rank === 2 ? 'Termin ohne Uhrzeit' : 'Nächster Termin', local.todayAppointment),
    local.todayWork && row('Arbeit heute', local.todayWork),
    local.tomorrowFirst && row('Morgen zuerst' + (local.tomorrowFirst.rank === 2 ? ' ohne Uhrzeit' : ''), local.tomorrowFirst),
  ].filter(Boolean).join('');
  const tasks = [...local.overdue, ...local.due].map(item => row('Aufgabe oder Frist', item)).join('');
  const documents = local.documents.map(item => row('Dokument', item)).join('');
  const undated = local.undatedCount ? '<p>' + countLabel(local.undatedCount, 'offene Aufgabe ohne Datum', 'offene Aufgaben ohne Datum') +
    ' · ' + jump('Meine Woche öffnen', 'view', 'Meine Woche') + '</p>' : '';
  const moreTasks = local.overdueCount + local.dueCount > local.overdue.length + local.due.length ?
    '<p>' + jump('Alle fälligen Aufgaben ansehen', 'view', 'Meine Woche') + '</p>' : '';
  const moreDocuments = local.expiredCount + local.expiringCount > local.documents.length ?
    '<p>' + jump('Arztzeugnisse', 'view', 'Arztzeugnisse') + ' · ' + jump('Rezepte', 'view', 'Rezepte') + '</p>' : '';
  const automatic=local.automaticMail?.length?'<div class="briefing-auto-mail"><p><strong>Automatisch eingetragen (letzte 24 Std.)</strong></p>'+
    local.automaticMail.map(item=>'<p>'+esc(item.label)+' · '+jump(item.title,...item.target)+'</p>').join('')+'</div>':'';
  return automatic + schedule + tasks + moreTasks + documents + moreDocuments + undated +
    (partial ? '<p class="muted">Der Kalender ist noch nicht vollständig geladen. Angezeigt werden nur bekannte Einträge.</p>' : '');
}

export function homeBriefing(snapshot, partial = false) {
  const { days, overdue, reminders, suggestions, expiring } = snapshot.facts;
  const local = snapshot.local;
  const { appointments, shifts, tasks, overlaps, tight } = days[0];
  const today = [
    appointments && appointments + (appointments === 1 ? ' Termin' : ' Termine'),
    shifts && shifts + (shifts === 1 ? ' Schicht' : ' Schichten'),
    tasks && tasks + (tasks === 1 ? ' Aufgabe oder Frist' : ' Aufgaben und Fristen'),
  ].filter(Boolean).join(' · ') || (partial ? 'Noch keine Einträge geladen' : 'Keine festen Termine');
  const attention = [
    overdue && overdue + (overdue === 1 ? ' überfällige Aufgabe' : ' überfällige Aufgaben'),
    reminders && reminders + (reminders === 1 ? ' fällige Erinnerung' : ' fällige Erinnerungen'),
    suggestions && suggestions + (suggestions === 1 ? ' Terminvorschlag' : ' Terminvorschläge'),
    countLabel(local?.expiredCount, 'abgelaufenes Dokument', 'abgelaufene Dokumente'),
    countLabel(expiring, 'Dokument läuft bald ab', 'Dokumente laufen bald ab'),
    countLabel(local?.undatedCount, 'Aufgabe ohne Datum', 'Aufgaben ohne Datum'),
    overlaps ? 'Überschneidungen im Kalender' : tight ? 'Knappe Terminabstände' : '',
  ].filter(Boolean).join(' · ');
  // The whole home card is already one large open-Tagesbrief button in the
  // mobile design. Keep named details text-only here, with direct links in full view.
  const highlights = local ? [
    local.todayAppointment && sentence(local.todayAppointment.rank === 0 ? 'Aktueller Termin (geplant)' :
      local.todayAppointment.rank === 2 ? 'Termin ohne Uhrzeit' : 'Nächster Termin', local.todayAppointment),
    local.todayWork && sentence('Arbeit', local.todayWork),
    (local.overdue[0] || local.due[0]) && sentence('Priorität', local.overdue[0] || local.due[0]),
    local.documents[0] && sentence('Dokument', local.documents[0]),
    local.tomorrowFirst && sentence('Morgen', local.tomorrowFirst),
  ].filter(Boolean).map(line => '<p>' + esc(line) + '</p>').join('') : '';
  const automatic=local?.automaticMail?.length?'<p class="briefing-alerts">'+esc(local.automaticMail.length===1?
    '1 Termin automatisch eingetragen: '+local.automaticMail[0].title+' · '+local.automaticMail[0].label:
    local.automaticMail.length+' Termine automatisch eingetragen (letzte 24 Std.)')+'</p>':'';
  return '<section class="panel daily-briefing" aria-labelledby="home-briefing-title"><div class="panel-head"><h2 id="home-briefing-title">' +
    icon('sun', 19) + 'Dein Tagesbrief</h2></div><div class="panel-body"><p>' + esc(today) + '</p>' +
    automatic + highlights + (attention ? '<p class="briefing-alerts">' + esc(attention) + '</p>' : '') +
    (partial ? '<p class="muted">Der Kalender ist noch nicht vollständig geladen.</p>' : '') +
    '<div class="actions">' + button('Tagesbrief öffnen', 'view', 'Tagesbrief', 'arrow') + '</div></div></section>';
}

export function makeDailyBriefing(ctx) {
  let requested = '';
  let result = null;
  let busy = false;
  let retryAt = 0;
  function reset() { requested = ''; result = null; busy = false; retryAt = 0; }
  async function refresh(snapshot) {
    const signature = JSON.stringify(snapshot.facts);
    if (busy || (signature === requested && (result || Date.now() < retryAt))) return;
    requested = signature;
    retryAt = Date.now() + 5 * 60000;
    busy = true;
    result = null;
    const epoch = ctx.epoch();
    try {
      const response = await connection('assistant-briefing', { briefing: snapshot.facts });
      if (epoch === ctx.epoch() && response.action === 'briefing' && typeof response.text === 'string') result = response;
    } catch { /* The calendar and concrete suggestions still use local data. */ }
    finally {
      if (epoch === ctx.epoch()) { busy = false; if (ctx.view() === 'Tagesbrief') ctx.render(); }
    }
  }
  function view(snapshot, partial = false) {
    const signature = JSON.stringify(snapshot.facts);
    const brief = !partial && requested === signature ? result : null;
    const { days, overdue, expiring, reminders, suggestions } = snapshot.facts;
    const summary = days.map(item => [
      item.appointments ? item.appointments + (item.appointments === 1 ? ' Termin' : ' Termine') : '',
      item.shifts ? item.shifts + (item.shifts === 1 ? ' Schicht' : ' Schichten') : '',
      item.tasks ? item.tasks + (item.tasks === 1 ? ' Aufgabe oder Frist' : ' Aufgaben und Fristen') : '',
    ].filter(Boolean).join(' · ') || (partial ? 'Noch keine Einträge geladen' : 'Keine festen Termine'));
    const offer = snapshot.options[brief?.help] || Object.values(snapshot.options)[0];
    const alerts = [countLabel(snapshot.local?.expiredCount, 'abgelaufenes Dokument', 'abgelaufene Dokumente'), overdue && overdue + (overdue === 1 ? ' überfällige Aufgabe' : ' überfällige Aufgaben'),
      expiring && expiring + (expiring === 1 ? ' Dokument läuft bald ab' : ' Dokumente laufen bald ab'),
      reminders && reminders + (reminders === 1 ? ' fällige Erinnerung' : ' fällige Erinnerungen'),
      suggestions && suggestions + (suggestions === 1 ? ' Terminvorschlag' : ' Terminvorschläge'),
      ...days.map((item, index) => item.overlaps ? (index ? 'Morgen' : 'Heute') + ' mit Überschneidungen' :
        item.tight ? (index ? 'Morgen' : 'Heute') + ' mit knappen Abständen' : '')].filter(Boolean);
    return '<section class="panel daily-briefing" aria-labelledby="daily-briefing-title"><div class="panel-head"><h2 id="daily-briefing-title">' +
      icon('sun', 19) + (brief ? 'KI-Tagesbrief' : 'Heute &amp; morgen') + '</h2></div><div class="panel-body">' +
      '<dl class="briefing-days"><div><dt>Heute</dt><dd>' + esc(summary[0]) + '</dd></div><div><dt>Morgen</dt><dd>' +
      esc(summary[1]) + '</dd></div></dl>' + localDetails(snapshot, partial) +
      (alerts.length ? '<p class="briefing-alerts">' + esc(alerts.join(' · ')) + '</p>' : '') +
      (suggestions ? '<p>' + jump('Terminvorschläge prüfen', 'view', 'Entscheidungen') + '</p>' : '') +
      (brief ? '<p>' + esc(brief.text) + '</p>' : '') +
      (offer ? '<div class="actions">' + button(...offer) + '</div>' : '') + '</div></section>';
  }
  return { refresh, reset, view, home: homeBriefing };
}

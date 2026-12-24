import { appointmentCheckIns, checkInQuestion } from './appointment-care.js';
import { calendarRecordTitle } from './calendar-assistant.js';
import { displayedAgenda, providers } from './connected-model.js';
import { findLunchSlot, workdayGaps } from './lunch.js';
import { groupWorkdays, lunchLabel } from './workday.js';
import { icon } from './icons.js';
import { button, empty, esc, jump, options, tag } from './ui.js';
import { CH_ZONE, calendarEntries, dateOf, isActive, nameOf, recordSections, reminderDue, searchRecords, sectionOf, sections, shiftDate, showDate, today, value } from './model.js';

import { isOpenTask, planningKinds } from './planning.js';
import { profileInitials, profileName } from './profile.js';

const monthFormat = new Intl.DateTimeFormat('de-CH', { month: 'long', year: 'numeric', timeZone: CH_ZONE });
const dayHeading = new Intl.DateTimeFormat('de-CH', { weekday: 'long', day: 'numeric', month: 'long', timeZone: CH_ZONE });
const shortMonth = new Intl.DateTimeFormat('de-CH', { month: 'short', timeZone: CH_ZONE });
const kindStyle = {
  Termin: ['calendar',''], Schicht: ['clock','positive'], Pause: ['sun','positive'], Aufgabe: ['tasks','positive'], Frist: ['flag','amber'],
  Arztzeugnis: ['badge','rose'], Rezept: ['file','rose'], Erinnerung: ['bell','amber'], Gespräch: ['message',''],
  Arztbesuch: ['heart','rose'], Wiedervorlage: ['refresh','amber'],
};
const statusColor = value => ({ Abgeschlossen: 'positive', Erledigt: 'positive', Wartet: 'amber', Abgesagt: 'rose', Archiviert: 'amber' })[value] || '';

export const brand = '<span class="brand"><span class="brand-mark">' + icon('logo', 25) + '</span><span>LifeCase</span></span>';
const navGroups = [
  ['Alltag', ['Übersicht', 'Meine Woche', 'Kalender', 'Entscheidungen', 'Posteingang', 'Erinnerungen', 'Tagesbrief']],
  ['Unterlagen', ['Fälle', 'Beweismittel', 'Scannen', 'Google Drive', 'Chronik', 'Gespräche', 'Personen']],
  ['Gesundheit', ['Gesundheit', 'Arztzeugnisse', 'Rezepte', 'Gesundheitsdaten']],
  ['Weitere Werkzeuge', ['Einkaufen', 'Terminprüfung', 'PDF-Export', 'Verbindungen']],
];
const navLabels = { Übersicht: 'Home', Fälle: 'Dossiers', Beweismittel: 'Dokumente' };
const navButton = (label, view, compact = false) => '<button class="' +
  (compact ? 'tab-item' + (label === 'Übersicht' ? ' tab-home' : '') : 'nav-item') + '" type="button" data-view="' + esc(label) + '"' +
  (view === label ? ' aria-current="page"' : '') + '><span class="tab-icon">' + icon(label === 'Übersicht' ? 'home' : sections[label].icon, compact ? 20 : 18) +
  '</span><span>' + esc(compact && label === 'Meine Woche' ? 'Plan' : navLabels[label] ?? label) + '</span></button>';
const mobileAction = (label, action, symbol, badge = false, aria = label, current = false) => '<button class="tab-item tab-action notification-button" type="button" data-' +
  action + ' aria-label="' + esc(aria) + '"' + (current ? ' aria-current="page"' : '') + '><span class="tab-icon">' + icon(symbol, 20) +
  '</span><span>' + esc(label) + '</span>' + (badge ? '<span class="notice-count" aria-hidden="true">1</span>' : '') + '</button>';

export function shell(view, inner, state, sleepQuestion = false) {
  const drawer = state.menu ? ' inert' : '';
  const reminders = calendarEntries(state.rows).filter(item => reminderDue(item, today())).length +
    appointmentCheckIns(state.rows).length;
  const name = profileName(state.session?.user);
  const avatar = '<span class="profile-mark" aria-hidden="true">' + (name ? esc(profileInitials(name)) : icon('people', 17)) + '</span>';
  const label = navLabels[view] ?? view;
  return '<div class="layout' + (state.menu ? ' menu-open' : '') + '"><button type="button" class="scrim" data-menu="" aria-label="Menü schliessen" tabindex="-1"></button>' +
    '<aside class="sidebar" id="workspace-menu"><div class="sidebar-header">' + brand +
    '<button class="icon-btn mobile menu-close" type="button" data-menu aria-label="Navigation schliessen">' + icon('close') + '</button></div>' +
    '<nav class="side-nav" aria-label="Hauptnavigation">' + navGroups.map(([title, group]) =>
      '<div class="nav-group"><h2>' + esc(title) + '</h2>' + group.map(item => navButton(item, view)).join('') + '</div>').join('') +
    '</nav><div class="sidebar-foot"><button type="button" class="side-profile" data-view="Einstellungen"' +
    (view === 'Einstellungen' ? ' aria-current="page"' : '') + '>' + avatar + '<span class="profile-label"><strong>' + esc(name || 'Mein Profil') +
    '</strong><small>Einstellungen</small></span>' + icon('settings', 16) + '</button></div></aside>' +
    '<div class="workspace"' + drawer + '><header class="top"><div class="top-location"><span>Arbeitsbereich</span>' + icon('right', 13) + '<strong>' + esc(label) +
    '</strong></div><div class="mobile-brand"><span class="mobile-title"' + (view === 'Übersicht' ? '><time datetime="' + today() + '">' +
      esc(dayHeading.format(new Date())) + '</time>' : ' aria-hidden="true">' + esc(label)) + '</span>' +
    '</div><div class="top-actions">' + (view === 'Übersicht' ? '' :
      '<button type="button" class="icon-btn top-capture" data-quick aria-label="Neu erfassen">' + icon('plus', 21) + '</button>') + '<button class="find" type="button" data-view="Suche" aria-label="Global suchen">' +
    icon('search', 18) + '<span>Suchen</span><kbd>⌘ K</kbd></button><button type="button" class="icon-btn notification-button top-reminders" data-view="Erinnerungen" aria-label="Erinnerungen' +
    (reminders ? ', ' + reminders + ' fällig' : '') + '">' + icon('bell', 19) +
    (reminders ? '<span class="notice-count" aria-hidden="true">' + (reminders > 9 ? '9+' : reminders) + '</span>' : '') +
    '</button><button type="button" class="button assistant-trigger notification-button" data-assistant aria-label="LifeCase-Assistent' +
    (sleepQuestion ? ', eine offene Rückfrage' : '') + '">' + icon('chat', 19) + '<span class="assistant-label">Assistent</span>' +
    (sleepQuestion ? '<span class="notice-count" aria-hidden="true">1</span>' : '') +
    '</button></div></header><main id="main" class="main' + (view === 'Übersicht' ? ' dashboard-main' : '') + '" tabindex="-1">' +
    (state.error ? '<div class="banner" role="alert">' + icon('info', 18) + esc(state.error) + '</div>' : '') + inner +
    '</main></div><nav class="bottom-nav mobile" aria-label="Mobile Navigation"' + drawer + '>' +
    navButton('Meine Woche', view, true) + mobileAction('Scan', 'view="Scannen"', 'scan', false, 'Scannen', view === 'Scannen') +
    navButton('Übersicht', view, true) + mobileAction('Chat', 'assistant', 'chat', sleepQuestion, 'Chat mit LifeCase' +
    (sleepQuestion ? ', eine offene Rückfrage' : '')) +
    '<button type="button" class="tab-item" data-menu="" aria-controls="workspace-menu" aria-expanded="' + state.menu + '"><span class="tab-icon">' +
    icon('menu', 20) + '</span><span>Mehr</span></button></nav></div>';
}
export const heading = (section, actions = '') => '<div class="heading"><div><h1>' + esc(navLabels[section] ?? section) + '</h1><p>' + esc(sections[section].description) + '</p></div>' +
  (actions ? '<div class="actions">' + actions + '</div>' : '') + '</div>';
export const panel = (title, body, action = '') => '<section class="panel"><div class="panel-head"><h2>' + esc(title) + '</h2>' + action + '</div>' + body + '</section>';

const spacingTag = item => item?.spacing ? '<span class="spacing-tag ' + (item.spacing === 'Überschneidung' ? 'collision' : '') + '">' + esc(item.spacing) + '</span>' : '';

export function recordRow(row, info = '', item = null, compact = false) {
  const [symbol, color] = item ? kindStyle[item.kind] ?? ['calendar', ''] : [sections[sectionOf(row)]?.icon ?? 'file', ''];
  const status = row.archived_at ? 'Archiviert' : item ? item.kind : value(row, 'status') || value(row, 'kind');
  const details = info || (item ? [compact ? '' : showDate(item.date), [item.time, item.endTime].filter(Boolean).join('–'), item.state !== 'Offen' ? item.state : ''].filter(Boolean).join(' · ') :
    [value(row, 'category') || value(row, 'organisation') || sectionOf(row), showDate(dateOf(row))].filter(Boolean).join(' · '));
  const emblem = item && !compact ? '<span class="date-badge"><small>' + esc(shortMonth.format(new Date(item.date + 'T12:00:00Z'))) + '</small>' + esc(item.date.slice(-2)) + '</span>' :
    '<span class="tile-icon ' + color + '">' + icon(symbol, 19) + '</span>';
  return '<button type="button" class="row" data-open="' + esc(row.id) + '">' + emblem + '<span class="row-info"><span class="row-title">' +
    esc(calendarRecordTitle(row)) + '</span><span class="row-sub">' + esc(details) + '</span></span><span class="row-tail">' + spacingTag(item) + tag(status, color || statusColor(status)) + icon('right', 15) + '</span></button>';
}

function externalRow(item, compact = false) {
  const event = item.external;
  return '<button type="button" class="row external-row" data-external-open="' + esc(event.provider + '|' + event.id + '|' + event.date) + '">' +
    '<span class="provider-mark ' + event.provider + '">' + providers[event.provider].mark + '</span>' + '<span class="row-info"><span class="row-title">' + esc(event.title) +
    '</span><span class="row-sub">' + esc([compact ? '' : showDate(event.date), [event.time, event.endTime].filter(Boolean).join('–') || (event.allDay ? 'Ganztägig' : ''), event.location].filter(Boolean).join(' · ')) +
    '</span></span><span class="row-tail">' + spacingTag(item) + tag(providers[event.provider].calendar) + icon('right', 15) + '</span></button>';
}

function agendaRow(item, compact = false) {
  if (item.shifts) {
    return '<button type="button" class="row workday-row" data-workday="' + esc(item.row.id) + '">' +
      '<span class="tile-icon">' + icon('clock', 19) + '</span><span class="row-info"><strong class="row-title">' +
      esc(nameOf(item.row)) + '</strong><small class="row-sub">' + esc([compact ? '' : showDate(item.date), item.time + '–' + item.endTime].filter(Boolean).join(' · ')) +
      '</small><span class="workday-break">' + icon('sun', 14) + esc(lunchLabel(item.lunch)) + '</span></span><span class="row-tail">' +
      icon('right', 15) + '</span></button>';
  }
  return item.external ? externalRow(item, compact) : recordRow(item.row, '', item, compact);
}

function upcomingRows(items) {
  const groups = new Map();
  for (const item of items) {
    if (!groups.has(item.date)) groups.set(item.date, []);
    groups.get(item.date).push(item);
  }
  return [...groups].map(([date, events]) => '<div class="dashboard-day"><h3>' +
    esc(dayHeading.format(new Date(date + 'T12:00:00Z'))) + '</h3>' + events.map(item => agendaRow(item, true)).join('') + '</div>').join('');
}

function externalStatus(connected) {
  if (!connected) return '';
  const messages = connected.calendarErrors.map(err => '<div class="banner" role="status">' + esc(err) + '</div>').join('');
  return messages + (connected.calendarLoading ? '<p class="hint calendar-sync" role="status">Externe Kalender werden geladen …</p>' : '');
}

export function checkInPanel(rows, limit = rows.length) {
  if (!rows.length) return '';
  return panel('Nach dem Termin', rows.slice(0, limit).map(row =>
    '<button type="button" class="row care-row" data-care-check-in="' + esc(row.id) + '">' +
    '<span class="tile-icon">' + icon('chat', 18) + '</span><span class="row-info"><strong class="row-title">' +
    esc(checkInQuestion(row)) + '</strong><small class="row-sub">' +
    esc([nameOf(row), value(row, 'appointmentExpected')].filter(Boolean).join(' · ')) +
    '</small></span><span class="row-tail">' + icon('right', 15) + '</span></button>').join(''),
  rows.length > limit ? jump('Alle Rückfragen', 'view', 'Erinnerungen') : '');
}

const clockFormat = new Intl.DateTimeFormat('sv-SE', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: CH_ZONE });
const minutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
// Appointments without an end time count as past one hour after they began.
const isPast = (item, now) => Boolean(item.time) && !(item.endDate && item.endDate > item.date) &&
  (item.endTime ? minutes(item.endTime) <= now : minutes(item.time) + 60 <= now);

const entryTone = item => item.kind === 'Schicht' ? 'work' : planningKinds.includes(item.kind) ? 'task' : item.kind === 'Arztbesuch' ? 'visit' : 'event';

function timelineEntry(item, phase = '') {
  const event = item.external;
  const row = item.row;
  const target = item.shifts ? ['workday', row.id] :
    event ? ['external-open', event.provider + '|' + event.id + '|' + event.date] : ['open', row.id];
  const detail = item.shifts ? ['Arbeitsschicht', lunchLabel(item.lunch)] :
    event ? [providers[event.provider].calendar, event.location] : [item.kind === 'Schicht' ? 'Arbeitsschicht' : item.kind, value(row, 'location')];
  const when = item.time || (event?.allDay ? 'Ganztägig' : 'Ohne Zeit');
  const phaseLabel = { now: 'Jetzt', next: 'Als Nächstes' }[phase];
  const until = item.time && item.endTime && item.time !== item.endTime ? '<small>bis ' + esc(item.endTime) + '</small>' : '';
  return '<li><button type="button" class="focus-entry' + (phase ? ' is-' + phase : '') + (item.time ? '' : ' is-untimed') + '" data-' + target[0] + '="' + esc(target[1]) + '" data-tone="' + entryTone(item) + '"><span class="focus-time"><strong>' +
    esc(when) + '</strong>' + until + '</span><span class="focus-entry-copy"><strong>' + esc(event ? event.title : calendarRecordTitle(row)) + '</strong><small>' +
    (phaseLabel ? '<b>' + phaseLabel + '</b> · ' : '') + esc(detail.filter(Boolean).join(' · ')) + '</small>' + spacingTag(item) + '</span>' + icon('right', 15) + '</button></li>';
}

function tomorrowOnHome(tomorrow, entries) {
  if (!tomorrow) return '';
  const found = tomorrow.shifts.length;
  const shiftRows = tomorrow.shifts.map(shift => {
    let time = shift.startsEarlier ? 'Über Nacht' + (shift.endTime ? ' bis ' + shift.endTime : '') :
      [shift.time, shift.endTime].filter(Boolean).join('–');
    if (shift.endsLater && time) time += ' (+1 Tag)';
    return '<li><strong>' + esc(time || 'Zeit nicht eingetragen') + '</strong><span>' + esc(shift.title || 'Arbeitsschicht') +
      (shift.location ? ' · ' + esc(shift.location) : '') + '</span></li>';
  }).join('');
  const status = tomorrow.status === 'incomplete' ? 'Schichtplan noch nicht vollständig geladen.' : 'Keine Arbeitsschicht eingetragen.';
  const visible = entries.slice(0, 4);
  return '<section class="home-next home-section panel" aria-labelledby="home-next-title"><div class="home-section-head"><h2 id="home-next-title">Morgen</h2><time datetime="' +
    esc(tomorrow.date) + '">' + esc(dayHeading.format(new Date(tomorrow.date + 'T12:00:00Z'))) + '</time></div>' +
    '<div class="home-tomorrow' + (found ? ' has-work' : '') + '"><div>' + (found ? '<h3>' + (found === 1 ? 'Deine Arbeitsschicht' : 'Deine Arbeitsschichten') + '</h3><ul>' + shiftRows + '</ul>' +
      (tomorrow.calendarIncomplete ? '<span class="muted">Weitere Schichten werden noch geprüft.</span>' : '') :
      '<span class="muted">' + status + '</span>') + '</div>' +
    '<button class="text-button" type="button" data-calendar-tomorrow aria-label="Morgen im Kalender öffnen">' + icon('right', 15) + '</button></div>' +
    (visible.length ? '<ol class="focus-timeline">' + visible.map(item => timelineEntry(item)).join('') + '</ol>' : '') +
    (entries.length > visible.length ? '<div class="home-more">' + jump('Alle Einträge für morgen', 'calendar-tomorrow') + '</div>' : '') + '</section>';
}

// Timed entries lead; undated times and all-day items follow in their existing order.
const timedFirst = items => [...items.filter(item => item.time), ...items.filter(item => !item.time)];

const weekdayShort = new Intl.DateTimeFormat('de-CH', { weekday: 'short', timeZone: 'UTC' });
// The current Monday-to-Sunday week; every day opens in the calendar.
function homeWeek(day, agenda) {
  const monday = shiftDate(day, -((new Date(day + 'T12:00:00Z').getUTCDay() + 6) % 7));
  return '<nav class="home-week" aria-label="Diese Woche">' + Array.from({ length: 7 }, (_, index) => {
    const date = shiftDate(monday, index);
    const count = agenda.filter(item => item.date === date).length;
    return '<button type="button" data-calendar-date="' + date + '"' + (date === day ? ' aria-current="date"' : '') + (count ? ' class="is-marked"' : '') +
      ' aria-label="' + esc(dayHeading.format(new Date(date + 'T12:00:00Z')) + (count ? ', ' + count + (count === 1 ? ' Eintrag' : ' Einträge') : '')) + '"><small>' +
      esc(weekdayShort.format(new Date(date + 'T12:00:00Z')).replace('.', '')) + '</small><strong>' + Number(date.slice(-2)) + '</strong></button>';
  }).join('') + '</nav>';
}

const countdown = left => left < 60 ? 'in ' + left + ' Min.' : 'in ' + Math.floor(left / 60) + ' Std.' + (left % 60 ? ' ' + left % 60 + ' Min.' : '');
const entryTitle = item => item.external ? item.external.title : calendarRecordTitle(item.row);
// The one thing worth reading first: running or next entry, otherwise the state of the day.
function homeHeadline(current, ahead, now, waiting, errors) {
  const next = current[ahead];
  if (next) {
    const running = minutes(next.time) <= now;
    const place = next.external ? next.external.location : value(next.row, 'location');
    return { eyebrow: running ? 'Jetzt' : 'Als Nächstes', title: entryTitle(next),
      detail: [running ? (next.endTime ? 'bis ' + next.endTime : 'seit ' + next.time) : 'um ' + next.time, running ? '' : countdown(minutes(next.time) - now), place].filter(Boolean).join(' · ') };
  }
  const open = current.filter(item => planningKinds.includes(item.kind)).length;
  const tasks = open ? (open === 1 ? '1 Aufgabe' : open + ' Aufgaben') + ' für heute offen' : '';
  if (waiting) return { eyebrow: '', title: 'Dein Tag wird geladen', detail: tasks || 'Einen Moment' };
  if (errors) return { eyebrow: '', title: 'Heute', detail: 'Der externe Kalender ist gerade nicht erreichbar.' };
  const allDay = current.find(item => item.external?.allDay);
  if (allDay) return { eyebrow: 'Heute', title: entryTitle(allDay), detail: tasks || (current.some(item => item.time) ? 'Keine Termine mehr' : 'Keine festen Termine') };
  return { eyebrow: 'Heute', title: current.some(item => item.time) ? 'Alle Termine vorbei' : open ? 'Keine Termine' : 'Nichts geplant', detail: tasks || 'Der Rest des Tages ist frei im Kalender' };
}
const heroAction = (label, action, symbol, count = 0, aria = label) => '<button type="button" data-' + action + ' aria-label="' + esc(aria) + '"><span>' + icon(symbol, 23) +
  '</span><span>' + esc(label) + '</span>' + (count ? '<em aria-hidden="true">' + (count > 99 ? '99+' : count) + '</em>' : '') + '</button>';

export function dashboard(rows, loading, connected, { name = '', suggestions = 0, mailActions = {}, commitments = {}, tomorrow, sleep = '', briefing = '' } = {}) {
  const day = today();
  const active = rows.filter(isActive);
  const agenda = groupWorkdays(displayedAgenda(active, connected.events)).filter(item => item.state === 'Offen');
  const current = timedFirst(agenda.filter(item => item.date === day));
  const now = minutes(clockFormat.format(new Date()));
  const ahead = current.findIndex(item => item.time && !isPast(item, now));
  // Keep the running or next entry in view when the day has more entries than fit.
  const limit = 5;
  const from = current.length > limit ? Math.min(ahead < 0 ? current.length : ahead, current.length - limit) : 0;
  const visible = current.slice(from, from + limit);
  // An open task stays prominent after its time; only appointments and shifts fade.
  const phaseOf = item => isPast(item, now) ? (planningKinds.includes(item.kind) ? '' : 'past') : item !== current[ahead] ? '' : minutes(item.time) <= now ? 'now' : 'next';
  const waiting = loading || connected.calendarLoading;
  const status = waiting ? 'Dein Tagesplan wird geladen …' : connected.calendarErrors.length ?
    'Der externe Kalender konnte nicht geladen werden.' : 'Heute steht nichts an.';
  const duePromises = (commitments.due || 0) + (commitments.overdue || 0);
  const overdue = agenda.filter(item => planningKinds.includes(item.kind) && item.date && item.date < day).length;
  const alerts = [
    [suggestions ? (suggestions === 1 ? '1 Terminvorschlag' : suggestions + ' Terminvorschläge') + ' prüfen' : '', 'Entscheidungen|mail'],
    [mailActions.open ? ((mailActions.partial?'Mindestens ':'') + mailActions.open + (mailActions.open===1?' E-Mail-Aufgabe':' E-Mail-Aufgaben')) + ' prüfen' : '', 'Entscheidungen|actions'],
    [duePromises ? ((commitments.partial?'Mindestens ':'') + duePromises + (duePromises===1?' fällige Zusage':' fällige Zusagen')) + ' prüfen' : '', 'Entscheidungen|promises'],
    [overdue ? overdue + (overdue===1?' überfällige Aufgabe':' überfällige Aufgaben') : '', 'Meine Woche|'],
  ].filter(([label])=>label);
  const alert = alerts.map(([label,target])=>'<div class="focus-review">' + icon('tasks',17) + jump(label,'metric',target) + '</div>').join('');
  const brief = briefing || (waiting ? '<section class="daily-briefing is-loading" role="status"><p>Dein Tagesbrief wird geladen …</p></section>' : '');
  const tomorrowItems = tomorrow ? timedFirst(agenda.filter(item => item.date === tomorrow.date && item.kind !== 'Schicht')) : [];
  const lead = homeHeadline(current, ahead, now, waiting, connected.calendarErrors.length);
  const pending = suggestions + (mailActions.open || 0) + duePromises;
  return '<header class="home-head"><p class="home-eyebrow">' + esc([name ? 'Hey, ' + name : '', lead.eyebrow].filter(Boolean).join(' · ')) + '</p><h1>' + esc(lead.title) +
    '</h1><p>' + esc(lead.detail) + '</p><div class="home-actions">' + heroAction('Erfassen', 'quick=""', 'plus') + heroAction('Chat', 'assistant=""', 'chat', 0, 'Chat öffnen') +
    heroAction('Scannen', 'view="Scannen"', 'scan', 0, 'Dokument scannen') +
    heroAction('Prüfen', 'view="Entscheidungen"', 'tasks', pending, 'Offene Punkte prüfen' + (pending ? ', ' + pending : '')) + '</div></header><div class="today-focus">' +
    homeWeek(day, agenda) +
    '<section class="focus-agenda home-section panel" aria-labelledby="focus-agenda-title">' +
    '<div class="home-section-head"><h2 id="focus-agenda-title">Tagesplan</h2>' + jump(current.length > visible.length ?
      'Alle ' + current.length + ' anzeigen' : 'Kalender', 'calendar-today') + '</div>' +
    (visible.length ? '<ol class="focus-timeline">' + visible.map(item => timelineEntry(item, phaseOf(item))).join('') + '</ol>' : '<div class="focus-empty" role="status"><p>' +
      esc(status) + '</p></div>') +
    (visible.length ? externalStatus(connected) : '') + '</section>' +
    (tomorrow || sleep ? '<div class="home-insights">' + sleep + tomorrowOnHome(tomorrow, tomorrowItems) + '</div>' : '') +
    (brief || alert ? '<div class="home-brief panel">' + alert + brief + '</div>' : '') + '</div>';
}

export function dailyDetails(rows, loading, connected, { suggestions = 0, commitments = {}, mailActions = {}, briefing = '', sleep = '' } = {}) {
  const day = today();
  const active = rows.filter(isActive);
  const openCases = active.filter(row => sectionOf(row) === 'Fälle' && value(row, 'status') !== 'Abgeschlossen').length;
  const agenda = displayedAgenda(active, connected.events).filter(item => item.state === 'Offen');
  const timeline = groupWorkdays(agenda);
  const datedTasks = timeline.filter(item => planningKinds.includes(item.kind));
  const undated = active.filter(row => isOpenTask(row) && !value(row, 'date')).length;
  const reminders = timeline.filter(item => reminderDue(item, day)).length;
  const overdue = datedTasks.filter(item => item.date < day).length;
  const upcoming = timeline.filter(item => item.date > day);
  const todaysItems = timedFirst(timeline.filter(item => item.date === day));
  const meetings = new Set(['Termin', 'Gespräch', 'Arztbesuch', 'Schicht']);
  const lunchReady = !loading && connected.accounts && !connected.calendarLoading && !connected.calendarErrors.length &&
    !todaysItems.some(item => item.lunch) && todaysItems.filter(item => meetings.has(item.kind) && item.external?.busy !== false).length >= 2;
  const gaps = lunchReady ? workdayGaps(agenda, day) : [];
  const slot = lunchReady && !gaps.length ? findLunchSlot(timeline, day) : null;
  const lunchNudge = gaps.length ? '<section class="lunch-nudge panel"><span class="tile-icon positive">' + icon('sun', 20) +
    '</span><div><strong>Zwischen deinen Schichten</strong><p>' + esc(gaps.map(gap=>gap.time + '–' + gap.endTime).join(', ')) +
    ' · Nicht ausdrücklich als Mittagspause eingetragen.' + (gaps.some(gap=>gap.busy) ? ' In der Lücke liegt ein Termin.' : '') +
    (gaps.some(gap=>!gap.samePlace) ? ' Wege zwischen Arbeitsorten prüfen.' : '') + '</p></div></section>' :
    slot ? '<section class="lunch-nudge panel"><span class="tile-icon positive">' + icon('sun', 20) +
    '</span><div><strong>Platz für deine Mittagspause</strong><p>' + esc(slot.time + '–' + slot.endTime) +
    '</p></div>' + button('Vorschlag prüfen', 'assistant-lunch', '', 'arrow') + '</section>' : '';
  const visibleToday = todaysItems.slice(0, 4);
  const todayPanel = panel('Heute', todaysItems.length ? visibleToday.map(item => agendaRow(item, true)).join('') :
    empty('calendar', loading ? 'Wird synchronisiert …' : 'Heute steht nichts an'), jump(todaysItems.length > visibleToday.length ?
      'Alle ' + todaysItems.length + ' Einträge für heute' : 'Tagesansicht', 'calendar-today'));
  const upcomingPanel = panel('Demnächst', upcoming.length ? upcomingRows(upcoming.slice(0, 3)) :
    empty('calendar', loading ? 'Wird synchronisiert …' : 'Keine bevorstehenden Einträge'), jump('Zum Kalender', 'view', 'Kalender'));
  const priorities = [
    ['Fällige Erinnerungen', reminders, 'bell', 'rose', 'Erinnerungen|'],
    [overdue ? 'Überfällige Aufgaben' : 'Offene Aufgaben', overdue || datedTasks.length + undated, 'tasks', overdue ? 'amber' : '', 'Meine Woche|'],
    ['Offene Terminvorschläge', suggestions, 'mail', '', 'Entscheidungen|mail'],
    [mailActions.partial ? 'E-Mail-Aufgaben prüfen (mindestens)' : 'E-Mail-Aufgaben prüfen', mailActions.open || 0, 'tasks', 'amber', 'Entscheidungen|actions'],
    [commitments.partial ? 'Fällige Zusagen (mindestens)' : 'Fällige Zusagen', (commitments.due || 0) + (commitments.overdue || 0), 'tasks', 'amber', 'Entscheidungen|promises'],
    ['Offene Fälle', openCases, 'folder', '', 'Fälle|offen'],
  ].filter(([, count]) => count > 0);
  const glance = '<section class="dash-glance panel"><div class="panel-head"><h2>Im Blick</h2></div><div class="dash-glance-list">' +
    (priorities.length ? priorities.map(([label, count, symbol, color, target]) => '<button type="button" class="glance-row" data-metric="' + esc(target) +
      '"><span class="tile-icon ' + color + '">' + icon(symbol, 16) + '</span><span>' + esc(label) + '</span><strong>' + count +
      '</strong>' + icon('right', 14) + '</button>').join('') :
      '<div class="glance-clear">' + icon('check', 17) + '<p>' + (loading ? 'Wird synchronisiert …' : 'Gerade nichts offen.') + '</p></div>') +
    '</div></section>';
  const checkIns = checkInPanel(appointmentCheckIns(active), 2);
  return heading('Tagesbrief', button('Zu Heute', 'view', 'Übersicht', 'left')) + externalStatus(connected) +
    '<div class="dashboard-flow"><div class="dashboard-agenda">' + todayPanel + lunchNudge + upcomingPanel +
    '</div><div class="dashboard-focus">' + briefing + glance + checkIns + sleep + '</div></div>';

}

function dossierCard(row) {
  const status = row.archived_at ? 'Archiviert' : value(row, 'status');
  const details = [value(row, 'category'), value(row, 'organisation')].filter(Boolean).join(' · ');
  return '<button class="dossier-card panel" type="button" data-open="' + esc(row.id) + '">' +
    '<span class="dossier-card-top"><span class="tile-icon">' + icon('folder', 21) + '</span>' +
    tag(status, statusColor(status)) + '</span><span class="dossier-card-label"><strong>' + esc(nameOf(row)) + '</strong>' +
    (details ? '<small>' + esc(details) + '</small>' : '') + '</span><span class="dossier-card-link">Dossier öffnen' +
    icon('arrow', 16) + '</span></button>';
}

export function sectionPage(section, rows, filter, loading) {
  const info = sections[section];
  const day = today();
  const local = searchRecords(rows, [], '', { section, archived: filter === 'archiv', onlyArchived: filter === 'archiv' }).filter(row => {
    if (filter === 'offen') return value(row, 'status') !== 'Abgeschlossen';
    if (filter === 'bald') return calendarEntries([row]).some(item => reminderDue(item, day));
    return true;
  });
  if (section === 'Chronik' || section === 'Gespräche') local.sort((a, b) => dateOf(b).localeCompare(dateOf(a)));
  if (['Arztzeugnisse','Rezepte'].includes(section)) local.sort((a, b) => String(value(b, 'validUntil')).localeCompare(String(value(a, 'validUntil'))));
  const choices = [['', 'Aktive Einträge'], ['archiv', 'Archiv']];
  if (section === 'Fälle') choices.splice(1, 0, ['offen', 'Offene Fälle']);
  if (['Arztzeugnisse','Rezepte'].includes(section)) choices.splice(1, 0, ['bald', 'Ablauf in einem Monat']);
  const sources = section === 'Beweismittel' ? button('Scannen', 'view', 'Scannen', 'camera') + button('Google Drive', 'view', 'Google Drive', 'link') : '';
  const scope = '<div class="scope-segments" role="group" aria-label="Einträge filtern">' + choices.map(([key,label]) =>
    '<button type="button" class="button" data-section-scope="' + esc(key) + '" aria-pressed="' + (key === filter) + '">' + esc(label) + '</button>').join('') + '</div>';
  const entryRow = row => recordRow(row, ['Arztzeugnisse','Rezepte'].includes(section) && value(row, 'validUntil') ?
    (value(row, 'validUntil') < day ? 'Abgelaufen am ' : 'Gültig bis ') + showDate(value(row, 'validUntil')) +
    (section === 'Arztzeugnisse' && value(row, 'incapacity') ? ' · ' + value(row, 'incapacity') + ' % AU' : '') : '');
  const grouped = new Map();
  const labelFor = row => {
    if (['Chronik','Gespräche'].includes(section)) {
      const date = dateOf(row);
      return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) ? monthFormat.format(new Date(date + 'T12:00:00Z')) : 'Ohne Datum';
    }
    if (section === 'Beweismittel') return value(row, 'kind') || 'Weitere Dokumente';
    if (section === 'Gesundheit') return value(row, 'kind') || 'Gesundheit';
    if (['Arztzeugnisse','Rezepte'].includes(section)) return !value(row, 'validUntil') ? 'Ohne Ablaufdatum' : value(row, 'validUntil') < day ? 'Abgelaufen' : 'Gültig';
    if (section === 'Personen') return value(row, 'organisation') || 'Weitere Personen';
    return navLabels[section] ?? section;
  };
  for (const row of local) {
    const label = labelFor(row);
    if (!grouped.has(label)) grouped.set(label, []);
    grouped.get(label).push(row);
  }
  return heading(section, button(info.create, 'create', section, 'plus', 'primary') + sources) +
    '<div class="section-tools">' + scope + '<span class="view-count">' + (loading ? '' : local.length + (local.length === 1 ? ' Eintrag' : ' Einträge')) + '</span></div>' +
    (section === 'Fälle' && local.length ? '<section class="dossier-grid" aria-label="Dossiers">' + local.map(dossierCard).join('') + '</section>' :
      local.length ? '<div class="record-collection">' + [...grouped].map(([label, members]) => panel(label, members.map(entryRow).join(''))).join('') + '</div>' :
        '<section class="panel" aria-label="' + esc(section) + '">' + empty(info.icon, loading ? 'Wird synchronisiert …' :
          filter ? 'Keine passenden Einträge' : info.empty, '', filter ? '' : button(info.create, 'create', section, 'plus')) + '</section>');

}

const calendarKinds = [['', 'Alle Arten'], ['termine', 'Termine und Besuche'], ['Schicht', 'Schichten'], ['Pause', 'Pausen'], ['aufgaben', 'Aufgaben und Fristen'], ['Arztzeugnis', 'Arztzeugnisse'], ['Rezept', 'Rezepte'], ['Erinnerung', 'Erinnerungen'], ['Wiedervorlage', 'Wiedervorlagen']];
export function calendarPage(rows, calendar, connected) {
  const day = today();
  const first = calendar.month + '-01';
  const dow = (new Date(first + 'T12:00:00Z').getUTCDay() + 6) % 7;
  const start = shiftDate(first, -dow);
  const matches = groupWorkdays(displayedAgenda(rows, connected.events)).filter(item => {
    if (item.external && calendar.source && item.external.provider !== calendar.source) return false;
    if (!item.external && calendar.source && calendar.source !== 'local') return false;
    if (calendar.kind === 'termine') return ['Termin','Gespräch','Arztbesuch'].includes(item.kind) && item.state === 'Offen' && item.date >= day;
    if (calendar.kind === 'aufgaben') return planningKinds.includes(item.kind) && item.state === 'Offen';
    return !calendar.kind || item.kind === calendar.kind;
  });
  const daily = new Map();
  for (const item of matches) daily.set(item.date, [...(daily.get(item.date) || []), item]);
  const kindDot = item => item.kind === 'Schicht' ? 'work' : planningKinds.includes(item.kind) ? 'task' : 'appointment';
  const days = Array.from({ length: 42 }, (_, index) => {
    const date = shiftDate(start, index);
    const entries = daily.get(date) || [];
    const count = entries.length;
    const dots = [...new Set(entries.map(kindDot))].map(kind => '<span class="month-dot ' + kind + '"></span>').join('');
    return '<button type="button" class="day ' + (date.startsWith(calendar.month) ? '' : 'outside') + (day === date ? ' current' : '') +
      '" data-day="' + date + '" aria-label="' + esc(showDate(date) + (count ? ', ' + count + ' Einträge' : '')) + '" aria-pressed="' + (calendar.selected === date) +
      '"' + (day === date ? ' aria-current="date"' : '') + '>' + '<span>' + Number(date.slice(-2)) + '</span><span class="month-dots" aria-hidden="true">' + dots + '</span></button>';
  }).join('');
  const monthTitle = monthFormat.format(new Date(first + 'T12:00:00Z'));
  const items = matches.filter(item => calendar.selected ? item.date === calendar.selected : calendar.kind === 'termine' || calendar.kind === 'aufgaben' || item.date.startsWith(calendar.month));
  const month = '<section class="panel"><div class="panel-head"><div class="actions"><button type="button" class="icon-btn" data-month="-1" aria-label="Vorheriger Monat">' + icon('left') +
    '</button><h2 class="calendar-title">' + esc(monthTitle) + '</h2><button type="button" class="icon-btn" data-month="1" aria-label="Nächster Monat">' + icon('right') +
    '</button></div>' + jump('Heute', 'day', day, 'calendar') + '</div><div class="calendar-grid">' +
    ['Mo','Di','Mi','Do','Fr','Sa','So'].map(label => '<span class="weekday">' + label + '</span>').join('') + days + '</div></section>';
  const undated = calendar.kind === 'aufgaben' && !calendar.selected && (!calendar.source || calendar.source === 'local') ?
    rows.filter(row => isOpenTask(row) && !value(row, 'date')) : [];
  const showFilters = Boolean(calendar.kind || calendar.source);
  const controls = '<details class="calendar-filters panel"' + (showFilters ? ' open' : '') + '><summary>' + icon('settings', 17) +
    'Ansicht filtern</summary><div class="filters"><label class="input-wrap">Eintragsart<select data-calendar-kind>' + options(calendarKinds, calendar.kind) +
    '</select></label><label class="input-wrap">Quelle<select data-calendar-source>' + options([['', 'Alle Quellen'], ['local', 'LifeCase'],
      ...Object.entries(providers).filter(([key]) => connected.accounts?.[key]?.connected).map(([key, provider]) => [key, provider.calendar])], calendar.source) + '</select></label>' +
    (Object.keys(providers).some(key => connected.accounts?.[key]?.connected) ? button('Kalender aktualisieren', 'external-reload', '', 'refresh') : '') + '</div></details>';
  const title = calendar.selected ? showDate(calendar.selected) : 'Einträge im Monat';
  const detail = items.length ? (calendar.selected ? '<ol class="focus-timeline">' + items.map(item => timelineEntry(item)).join('') + '</ol>' : upcomingRows(items)) :
    empty('calendar', calendar.selected ? 'Keine Einträge an diesem Tag' : 'Keine Einträge in dieser Ansicht');
  return heading('Kalender', button('Neuer Kalendereintrag', 'create', 'Kalender', 'plus', 'primary')) + '<div class="calendar-utilities">' +
    jump('Zur Wochenansicht', 'view', 'Meine Woche', 'week') + jump('Archiv', 'calendar-archive', '', 'archive') +
    (calendar.selected ? jump('Ganzer Monat', 'day', '', 'close') : '') + '</div>' + controls + externalStatus(connected) +
    '<div class="calendar-layout calendar-redesign">' + month.replace('</section>', '<p class="month-legend">' +
      '<span><i class="month-dot work"></i> Arbeit</span><span><i class="month-dot appointment"></i> Termine</span><span><i class="month-dot task"></i> Aufgaben</span></p></section>') +
    panel(title, detail, items.some(item => !item.external) ? jump('Exportieren', 'ics', 'agenda', 'download') : '') + '</div>' +
    (undated.length ? panel('Aufgaben ohne Datum', undated.map(row => recordRow(row)).join(''), jump('Meine Woche', 'view', 'Meine Woche', 'week')) : '');

}
export function selectedCalendar(rows, calendar) {
  if (calendar.source && calendar.source !== 'local') return [];
  return calendarEntries(rows).filter(item => {
    if (calendar.selected ? item.date !== calendar.selected : !['termine','aufgaben'].includes(calendar.kind) && !item.date.startsWith(calendar.month)) return false;
    if (calendar.kind === 'termine') return ['Termin','Gespräch','Arztbesuch'].includes(item.kind) && item.state === 'Offen' && item.date >= today();
    if (calendar.kind === 'aufgaben') return planningKinds.includes(item.kind) && item.state === 'Offen';
    return !calendar.kind || calendar.kind === item.kind;
  });
}
const rowOptions = (rows, section, label) => [['', label], ...rows.filter(row => sectionOf(row) === section).map(row => [row.id, nameOf(row)])];
const selection = (label, key, choices, selected) => '<label class="input-wrap">' + esc(label) + '<select name="' + key + '">' + options(choices, selected) + '</select></label>';
const dateInput = (label, key, value) => '<label class="input-wrap">' + esc(label) + '<input type="date" name="' + key + '" value="' + esc(value) + '"></label>';

export function searchControls(rows, filters) {
  const hasFilter = filters.section || filters.caseId || filters.personId || filters.from || filters.to || filters.archived;
  return '<form id="search-form" class="search-surface panel panel-body" role="search"><label class="input-wrap">Suchbegriff<input id="search-query" type="search" name="query" placeholder="Titel, Notiz, Person, Dateiname …" value="' +
    esc(filters.query) + '"></label><details' + (hasFilter ? ' open' : '') + '><summary>' + icon('settings', 17) + 'Suche eingrenzen</summary><div class="filters">' + selection('Bereich', 'section', [['', 'Alle Bereiche'], ...recordSections, 'Vorbereitung'], filters.section) +
    selection('Fall', 'caseId', rowOptions(rows, 'Fälle', 'Alle Fälle'), filters.caseId) +
    selection('Person', 'personId', rowOptions(rows, 'Personen', 'Alle Personen'), filters.personId) +
    dateInput('Von', 'from', filters.from) + dateInput('Bis', 'to', filters.to) +
    '<label class="check"><input type="checkbox" name="archived"' + (filters.archived ? ' checked' : '') + '> Archiv einbeziehen</label></div></details></form>';
}
export function searchResults(rows, files, filters) {
  const result = searchRecords(rows, files, filters.query, filters);
  return panel(result.length + (result.length === 1 ? ' Eintrag' : ' Einträge'), result.length ? result.map(row => recordRow(row)).join('') :
    empty('search', 'Keine passenden Einträge', 'Prüfe den Suchbegriff oder ändere die Filter.'));
}
export const exportKinds = {
  all: ['Ausgewählte Einträge', recordSections],
  case: ['Falldossier', recordSections],
  talks: ['Gesprächsprotokoll', ['Gespräche']],
  health: ['Gesundheitsübersicht', ['Gesundheit','Arztzeugnisse','Rezepte']],
  history: ['Chronik', ['Chronik']],
};
export function exportCandidates(rows, filters) {
  return searchRecords(rows, [], '', filters).filter(row => (exportKinds[filters.kind] ?? exportKinds.all)[1].includes(sectionOf(row)))
    .sort((a, b) => dateOf(a).localeCompare(dateOf(b)));
}
export function exportControls(rows, filters) {
  return '<form id="export-form" class="panel panel-body export-controls"><h2>1. Vorlage und Zeitraum wählen</h2><div class="filters">' +
    selection('Vorlage', 'kind', Object.entries(exportKinds).map(([id, [label]]) => [id, label]), filters.kind) +
    selection('Fall', 'caseId', rowOptions(rows, 'Fälle', 'Alle Fälle'), filters.caseId) +
    dateInput('Von', 'from', filters.from) + dateInput('Bis', 'to', filters.to) +
    '<label class="check"><input type="checkbox" name="archived"' + (filters.archived ? ' checked' : '') + '> Archiv einbeziehen</label></div></form>';
}
export function exportList(rows, filters, excluded, includeFiles) {
  const candidates = exportCandidates(rows, filters);
  return panel('2. Einträge auswählen', '<div class="panel-body settings-content">' +
    (candidates.length ? '<div class="actions">' + button('Alle markieren', 'export-select', 'all') + button('Auswahl aufheben', 'export-select', 'none') +
    '</div><div class="export-list">' + candidates.map(row => '<label class="check"><input type="checkbox" data-export-row="' + esc(row.id) + '"' +
      (excluded.has(row.id) ? '' : ' checked') + '> ' + esc(nameOf(row) + ' · ' + sectionOf(row) + ' · ' + showDate(dateOf(row))) + '</label>').join('') + '</div>' :
    empty('download', 'Keine Einträge für diese Auswahl')) +
    '<label class="check"><input type="checkbox" data-export-files' + (includeFiles ? ' checked' : '') + '> Dateinamen, Upload-Daten und Prüfsummen einschliessen</label>' +
    '<p class="hint">Der Export enthält die gewählten Einträge. Originaldateien bleiben separat herunterladbar.</p><div class="actions">' +
    button('PDF erstellen', 'make-pdf', '', 'download', 'primary') + '</div></div>');
}

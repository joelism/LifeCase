import { homeTomorrowInsight } from './home-insights.js';
import { makeDecisionInbox } from './decision-inbox.js';
import { makeFollowups } from './followups.js';
import { makeMailActions } from './mail-actions.js';
import { providerReturnPage } from './provider-grant.js';
import { isSleepPlanningTime, planSleep, sleepMorning, sleepMorningCanBeSaved, sleepMorningDate, sleepMorningUpdate, sleepPreferences, sleepProfileUpdate, validSleepPlan } from './sleep-plan.js';
import { renderSleepPlan, sleepSettingsFields } from './sleep-views.js';
import { appointmentCheckIns } from './appointment-care.js';
import { openAppointmentCheckIn } from './appointment-dialogs.js';
import { briefingCalendarIncomplete, briefingSnapshot, makeDailyBriefing } from './daily-briefing.js';
import { makePlanner } from './planner.js';
import { preparationForRow } from './planning.js';
import { makeAssistant } from './assistant-chat.js';
import { makeDrive } from './drive.js';
import { disablePush, enablePush, pushEnabled, pushSupported, setTimedPush, timedPushStatus } from './push.js';
import { makeDaily } from './daily.js';
import { mailReview, scanPage, shoppingPage } from './daily-views.js';
import { makeConnections } from './connections.js';
import { displayedAgenda, providers } from './connected-model.js';
import { connectionsView, healthView, mailboxView } from './connected-views.js';
import { db, downloadBlob, files, get, message, records, userError } from './backend.js';
import { calendarFile } from './calendar-file.js';
import { bindRecordActions, closeDialog, editRecord, errorAt, openDialog, openRecord } from './editor.js';
import { icon } from './icons.js';
import { calendarEntries, nameOf, recordSections, reminderDue, sectionOf, sections, shiftDate, showDate, today, value } from './model.js';
import { lunchLabel, shiftWorkdays } from './workday.js';
import { cleanDisplayName, profileName, profileUpdate } from './profile.js';
import { button, empty, esc } from './ui.js';
import { brand, calendarPage, checkInPanel, dailyDetails, dashboard, exportCandidates, exportControls, exportKinds, exportList, heading, panel, recordRow, searchControls, searchResults, sectionPage, selectedCalendar, shell } from './views.js';

const app = document.querySelector('#app');
const notice = document.querySelector('#notice');
const dialog = document.querySelector('#dialog');
const themeMedia = matchMedia('(prefers-color-scheme: dark)');
const mobileMedia = matchMedia('(max-width:790px)');
const readTheme = () => { try { return localStorage.getItem('lifecase-theme') || 'system'; } catch { return 'system'; } };
const defaults = () => ({ query: '', section: '', caseId: '', personId: '', from: '', to: '', archived: false });
const calendarDefaults = () => ({ month: today().slice(0, 7), selected: '', kind: '', source: '' });
const state = {
  session: null, verified: false, authStage: 'boot', factors: [], pendingFactor: null, email: '', epoch: 0,
  view: 'Übersicht', sectionFilter: '', rows: [], files: [], loading: false, error: '',
  menu: false, calendar: calendarDefaults(), theme: readTheme(),
  search: defaults(), export: { ...defaults(), kind: 'all' }, excluded: new Set(), includeFiles: true,
};
const ctx = {
  canPrepare: row => Boolean(preparationForRow(row)), openPreparation: row => planner.openSaved(row),
  weekStart: () => planner.state.start, externalEvents: () => connected.state.events,
  accountsLoaded: () => drive.activate(), refreshCalendar: () => connected.agenda(true), calendar: () => state.calendar, view: () => state.view, go, showCalendarDate, render,
  rows: () => state.rows, files: () => state.files, name: () => profileName(state.session?.user), epoch: () => state.epoch,
  sleepCheckIn, saveSleepMorning, owner: () => state.session?.user?.id,
  scan: mode => daily.click({scanStart:mode}), sleepSettings: () => openSleepSettings(),
  prepareAssistantRecord: row => planner.click({plannerPrepare: row.id}),
  prepareAssistantExternal: event => planner.openExternal(event),
  authorizeMailDrafts: (provider,fallback,ready) => connected.authorize(provider,'drafts',fallback,ready),
  changeShopping: (id,change) => daily.changeList(id,change),
  importDriveFile: file => drive.importFile(file),
  importAssistantMail: (mail,getFile) => connected.showMailImport(mail,getFile),
  openAssistantRecord: id => openRecord(id,ctx), returnToAssistant: () => assistant.open(),
  mailSuggestions: () => daily.activeSuggestions(),
  mailActionSummary: () => mailActions.summary(), refreshMailActions: (force = false) => mailActions.load(force),
  async refreshMailSuggestions(force = false) { await daily.load(force); return !daily.state.error; },
  reviewMailSuggestion: id => daily.click({ suggestion: id }),
  reviewMailReply: (id, time) => daily.reviewSuggestion(id, time),
  addRecord: row => { ++syncVersion; state.loading = false; state.rows = [row, ...state.rows.filter(item => item.id !== row.id)]; render(); },
  addFile: file => { ++syncVersion; state.loading = false; state.files = [file, ...state.files.filter(item => item.id !== file.id)]; },
  notify, sync,
};
const connected = makeConnections(ctx);
const daily = makeDaily(ctx, () => connected.state.accounts);
const decisions = makeDecisionInbox(ctx);
const followups = makeFollowups(ctx);
const mailActions = makeMailActions(ctx);
const assistant = makeAssistant(ctx, () => connected.state.accounts);
const drive = makeDrive(ctx, () => connected.state.accounts, () => connected.status(true));
const planner = makePlanner(ctx);
const briefing = makeDailyBriefing(ctx);
let devicePush = false;
let timedDevice = null;
let timedDeviceError = false;
let pushRefreshSerial = 0;
let noticeTimer;
let syncVersion = 0;
let installPrompt;
let lastSync = 0;
const isStandalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

async function installLifeCase() {
  if (installPrompt) {
    const prompt = installPrompt;
    installPrompt = null;
    try { await prompt.prompt(); return; } catch { /* Offer the browser's installation steps below. */ }
  }
  openDialog('LifeCase installieren',
    '<div class="install-steps"><h3>Auf dem iPhone oder iPad</h3><ol>' +
    '<li>Öffne LifeCase in Safari und tippe auf «Teilen».</li>' +
    '<li>Wähle «Zu Home-Bildschirm hinzufügen».</li>' +
    '<li>Aktiviere «Als Web-App öffnen», falls angezeigt, und tippe auf «Hinzufügen».</li>' +
    '</ol><h3>Auf Android oder am Computer</h3><p>Wähle «App installieren» oder «Zum Startbildschirm hinzufügen» im Browsermenü.</p></div>',
    button('Schliessen', 'close', '', '', 'primary'));
}

function notify(text) {
  notice.textContent = text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice.textContent = ''; }, 5200);
}
function applyTheme() {
  const isDark = state.theme === 'dark' || (state.theme === 'system' && themeMedia.matches);
  document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]').content = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
}
applyTheme();
themeMedia.addEventListener('change', applyTheme);

function cleared() {
  ++state.epoch;
  ++syncVersion;
  state.rows = [];
  state.files = [];
  state.factors = [];
  state.pendingFactor = null;
  state.email = '';
  state.loading = false;
  state.error = '';
  state.view = 'Übersicht';
  state.sectionFilter = '';
  state.calendar = calendarDefaults();
  state.search = defaults();
  state.export = { ...defaults(), kind: 'all' };
  state.excluded.clear();
  state.includeFiles = true;
  state.menu = false;
  connected.reset();
  daily.reset();
  decisions.reset();
  followups.reset();
  mailActions.reset();
  assistant.reset();
  briefing.reset();
  lastSync = 0;
  drive.reset();
  planner.reset();
  devicePush = false;
  timedDevice = null;
  timedDeviceError = false;
  ++pushRefreshSerial;
  notice.textContent = '';
  closeDialog(true);
}
function publicEmail() {
  const e = state.session?.user?.email ?? '';
  return e ? '<p>Angemeldet als <strong>' + esc(e) + '</strong></p>' : '';
}
function authPage() {
  const signIn = state.authStage === 'login';
  const enroll = state.authStage === 'setup';
  const boot = state.authStage === 'boot';
  const setupError = state.authStage === 'mfa-error';
  const pending = state.pendingFactor?.totp;
  const qr = pending?.qr_code?.startsWith('data:image/svg+xml') ? '<img class="qr" src="' + esc(pending.qr_code) + '" alt="QR-Code für die Authenticator-App">' : '';
  const secret = pending ? qr + '<details><summary>Einrichtungsschlüssel anzeigen</summary><code>' + esc(pending.secret) + '</code></details>' : '';
  const formError = '<p class="form-error" role="alert" hidden></p>';
  const codeInput = '<label class="input-wrap">Sicherheitscode<input name="code" type="text" autocomplete="one-time-code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required></label>';
  const factors = state.factors.length > 1 ? '<label class="input-wrap">Authenticator<select name="factor">' +
    state.factors.map((item, i) => '<option value="' + esc(item.id) + '">' + esc(item.friendly_name || 'Authenticator ' + (i + 1)) + '</option>').join('') + '</select></label>' : '';
  let content;
  if (boot) content = '<h1>Anmeldung</h1><p>Anmeldung wird geprüft …</p>';
  else if (signIn) content = '<h1>Anmelden</h1><form id="login-form">' +
    '<label class="input-wrap">E-Mail-Adresse<input name="email" type="email" autocomplete="username" value="' + esc(state.email) + '" required></label>' +
    '<label class="input-wrap">Passwort<input name="password" type="password" autocomplete="current-password" required></label>' +
    formError + '<button type="submit" class="button primary">Anmelden ' + icon('arrow', 17) + '</button></form>' +
    (isStandalone() ? '' : '<div class="auth-install">' + button('LifeCase installieren', 'install', '', 'download') +
      (/iPhone|iPad/.test(navigator.userAgent) ? '<p>Starte LifeCase vom Home-Bildschirm, damit deine Anmeldung gespeichert wird.</p>' : '') + '</div>');
  else if (setupError) content = '<h1>Sicherheitsprüfung</h1>' + publicEmail() + '<p>Der zweite Faktor konnte nicht geladen werden.</p>' +
    button('Erneut versuchen', 'retry-auth', '', 'refresh', 'primary') + button('Abmelden', 'signout', '', 'logout');
  else {
    content = '<h1>' + (enroll ? 'Zweiten Faktor einrichten' : 'Sicherheitscode eingeben') + '</h1>' + publicEmail() +
      '<p>' + (enroll ? 'LifeCase verwendet eine Authenticator-App. Scanne den QR-Code oder übertrage den Einrichtungsschlüssel und gib den aktuellen Code ein.' :
        'Gib den sechsstelligen Code aus deiner Authenticator-App ein.') + '</p>' +
      (enroll && !pending ? '<form id="enroll-form">' + formError + '<button type="submit" class="button primary">Einrichtung starten</button></form>' :
        '<form id="verify-form">' + secret + factors + codeInput + formError + '<button type="submit" class="button primary">Bestätigen</button></form>') +
      button('Abmelden', 'signout', '', 'logout');
  }
  return '<div class="auth"><aside class="auth-visual">' + brand + '<div><span class="auth-eyebrow">DEIN PERSÖNLICHER ARBEITSBEREICH</span><h2>Alles Wichtige an einem Ort.</h2><p>Plane deine Woche, finde deine Unterlagen und behalte offene Aufgaben im Blick.</p></div>' +
    '<div class="privacy">' + icon('lock', 16) + 'Geschützter Zugang</div></aside><main class="auth-main"><div class="auth-card">' + content + '</div></main></div>';
}
function settings() {
  const themes = [['system','System','monitor'],['light','Hell','sun'],['dark','Dunkel','moon']];
  const name = profileName(state.session?.user);
  const profile = '<form id="profile-form" class="panel-body profile-form"><label class="input-wrap">Name für die Begrüssung' +
    '<input name="displayName" type="text" autocomplete="given-name" maxlength="48" placeholder="Dein Vorname oder Spitzname" value="' +
    esc(name) + '"></label><button type="submit" class="button primary">' + icon('check', 17) + 'Speichern</button>' +
    '<p class="form-error wide" role="alert" hidden></p></form>';
  const appearance = panel('Darstellung', '<div class="panel-body settings-content"><p>Wähle, wie LifeCase auf diesem Gerät aussieht.</p><div class="theme-choices">' +
    themes.map(([id, label, symbol]) => '<button class="button" type="button" data-theme-choice="' + id + '" aria-pressed="' + (state.theme === id) + '">' + icon(symbol, 17) + esc(label) + '</button>').join('') + '</div></div>');
  const data = panel('Verbundene Dienste', '<div class="panel-body settings-content"><p>Outlook, Gmail, Kalender, Apple Health und Google Drive verwalten.</p><div class="actions">' +
    button('Verbindungen öffnen', 'view', 'Verbindungen', 'link') + button('Google Drive', 'view', 'Google Drive', 'folder') + '</div></div>');
  const account = panel('Konto und Datenschutz', '<div class="panel-body settings-content">' + publicEmail() +
    '<p>Zweiter Faktor aktiv. Deine Originaldateien liegen im privaten Speicher.</p><div class="actions">' +
    button('Synchronisieren', 'reload', '', 'refresh') + button('Abmelden', 'signout', '', 'logout', 'danger') + '</div></div>');
  const device = panel('Dieses Gerät', '<div class="panel-body settings-content">' + (isStandalone() ?
    '<p>LifeCase ist auf diesem Gerät als Web-App geöffnet.</p>' : '<div class="actions">' +
    button('LifeCase installieren', 'install', '', 'download', 'primary') + '</div>') + '</div>');
  return heading('Einstellungen') + '<div class="settings-layout"><div class="settings-stack">' +
    panel('Persönliches Profil', profile) + appearance + panel('Schlafplan', '<div class="panel-body settings-content"><p>Schlafziel und bevorzugte Zeiten für den Hinweis am Abend.</p><div class="actions">' +
    button('Schlafplan einstellen', 'sleep-settings', '', 'moon') + '</div></div>') + '</div><div class="settings-stack">' + data + account + device + '</div></div>';

}
function sleepCheckIn(now = new Date()) {
  if (!state.verified || !isSleepPlanningTime(now)) return null;
  const settings = sleepPreferences(state.session?.user);
  if (!settings.enabled) return null;
  const { accounts, calendarLoading, calendarErrors, events, eventsKey, eventsLoaded } = connected.state;
  const [from, through] = eventsKey.split('|');
  const morning = sleepMorningDate(now);
  const hasExternalCalendar = Object.keys(providers).some(key => accounts?.[key]?.connected);
  const calendarIncomplete = !lastSync || Boolean(state.error) || !accounts ||
    (hasExternalCalendar && (!eventsLoaded || calendarLoading || calendarErrors.length > 0 || from > morning || through < morning));
  const agenda = displayedAgenda(state.rows, events);
  const plan = planSleep(agenda, settings, now, sleepMorning(state.session?.user, now));
  // Never save or present an inferred wake time as if it were already confirmed.
  const candidate = plan.status === 'question' && !calendarIncomplete && plan.first?.kind === 'Schicht' && plan.suggestedWake ?
    planSleep(agenda, settings, now, { date: morning, wake: plan.suggestedWake }) : null;
  const suggestion = candidate?.plannedMinutes && !candidate.conflict && candidate.minutesLeft === null ? candidate : null;
  return { plan, settings, now, calendarIncomplete, suggestion };
}
async function saveSleepMorning(answer, epoch) {
  if (!state.verified || epoch !== state.epoch) return;
  const now = new Date();
  if (!sleepMorningCanBeSaved(answer, now)) {
    throw userError('Gib eine Aufstehzeit in der Zukunft für einen Morgen innerhalb der nächsten 31 Tage an.');
  }
  const result = get(await db.auth.updateUser({ data: sleepMorningUpdate(answer, state.session?.user, now) }));
  if (epoch !== state.epoch) return;
  state.session = { ...state.session, user: result.user };
  render();
}
function mainView(sleep) {
  if (state.view === 'Übersicht') {
    const partial = briefingCalendarIncomplete({ connected: connected.state, lastSync, error: state.error });
    const snapshot = !state.loading && lastSync > 0 ?
      briefingSnapshot(state.rows, connected.state.events, daily.activeSuggestions().length, new Date(),daily.automaticImports()) : null;
    return dashboard(state.rows, state.loading, connected.state, {
      name: profileName(state.session?.user), suggestions: daily.activeSuggestions().length, mailActions:mailActions.summary(), commitments:followups.summary(),
      tomorrow: homeTomorrowInsight(state.rows, { calendarIncomplete: partial }),
      sleep: sleep ? renderSleepPlan(sleep, connected.state.recentSleep, { compact: true }) : '',
      // Pending proposals have their own row on Home, so the brief does not repeat them.
      briefing: snapshot ? briefing.home({ ...snapshot, facts: { ...snapshot.facts, suggestions: 0 } }, partial) : '',
    });
  }
  if (state.view === 'Tagesbrief') {
    const suggestions = daily.activeSuggestions().length;
    const ready = !state.loading && lastSync > 0;
    const partial = briefingCalendarIncomplete({ connected: connected.state, lastSync, error: state.error });
    const snapshot = ready ? briefingSnapshot(state.rows, connected.state.events, suggestions,new Date(),daily.automaticImports()) : null;
    // Do not ask AI to summarize incomplete calendars. Local observations remain useful.
    if (snapshot && !partial) queueMicrotask(() => { if (state.verified && state.view === 'Tagesbrief') briefing.refresh(snapshot); });
    return dailyDetails(state.rows, state.loading, connected.state, {
      suggestions, commitments: followups.summary(), mailActions:mailActions.summary(), briefing: snapshot ? briefing.view(snapshot, partial) : '',
      sleep: sleep ? renderSleepPlan(sleep, connected.state.recentSleep) : '',
    });
  }
  if (state.view === 'Meine Woche') return planner.view(state.rows, connected.state);
  if (state.view === 'Einkaufen') return shoppingPage(state.rows, daily.state);
  if (state.view === 'Scannen') return scanPage(state.rows);
  if (state.view === 'Google Drive') return drive.view();
  if (state.view === 'Erinnerungen') return reminderPage();
  if (state.view === 'Entscheidungen') return decisions.view({priority:state.sectionFilter, actionsHtml:mailActions.view(), promisesHtml:followups.view()});
  if (state.view === 'Terminprüfung') return mailReview(daily.state, connected.state.accounts);
  if (state.view === 'Posteingang') return mailboxView(connected.state);
  if (state.view === 'Verbindungen') return connectionsView(connected.state);
  if (state.view === 'Gesundheitsdaten') return healthView(connected.state);
  if (state.view === 'Gesundheit') return sectionPage('Gesundheit', state.rows, state.sectionFilter, state.loading) +
    '<div class="dash-secondary">' + panel('Apple Health', '<div class="panel-body actions">' + button('Gesundheitsdaten ansehen', 'view', 'Gesundheitsdaten', 'activity') + '</div>') + '</div>';
  if (state.view === 'Kalender') return state.sectionFilter === 'archiv' ? sectionPage('Kalender', state.rows, 'archiv', state.loading) : calendarPage(state.rows, state.calendar, connected.state);
  if (state.view === 'Suche') return heading('Suche') + searchControls(state.rows, state.search) + '<div id="search-results">' + searchResults(state.rows, state.files, state.search) + '</div>';
  if (state.view === 'PDF-Export') return heading('PDF-Export') + exportControls(state.rows, state.export) + '<div id="export-list">' + exportList(state.rows, state.export, state.excluded, state.includeFiles) + '</div>';
  if (state.view === 'Einstellungen') return settings();
  return sectionPage(state.view, state.rows, state.sectionFilter, state.loading);
}
function render() {
  const sleep = sleepCheckIn();
  const focusedView = state.menu && app.querySelector('.sidebar')?.contains(document.activeElement) ? document.activeElement.dataset.view : null;
  app.innerHTML = state.verified ? shell(state.view, mainView(sleep), state, sleep?.plan.status === 'question') : authPage();
  if (!state.verified) bindAuth();
  if (state.menu) {
    const target = focusedView && [...app.querySelectorAll('.sidebar [data-view]')].find(item => item.dataset.view === focusedView);
    (target || app.querySelector('.menu-close'))?.focus({ preventScroll: true });
  }
}
function go(view, filter = '', focus = true) {
  if (!sections[view] || !state.verified) return;
  if (view !== 'Kalender' || filter !== 'archiv') {
    state.calendar.kind = view === 'Kalender' ? filter : '';
    state.calendar.selected = '';
  }
  state.view = view;
  planner.activate();
  state.sectionFilter = filter;
  state.menu = false;
  closeDialog();
  render();
  window.scrollTo(0, 0);
  connected.activate();
  refreshRecentSleep();
  if (view === 'Terminprüfung') daily.load(true);
  if (view === 'Entscheidungen') { decisions.refresh(); followups.load(); }
  if (view === 'Google Drive') drive.activate();
  if (view === 'Erinnerungen') { refreshPush(); followups.load(); }
  if (focus) document.querySelector(view === 'Suche' ? '#search-query' : '#main')?.focus({ preventScroll: true });
}
function showCalendarDate(date, filter = '') {
  state.calendar.month = date.slice(0, 7);
  state.calendar.source = '';
  go('Kalender', filter);
  state.calendar.selected = date;
  render();
}
function refreshRecentSleep() {
  if (['Übersicht', 'Tagesbrief'].includes(state.view) && isSleepPlanningTime() && sleepPreferences(state.session?.user).enabled) {
    connected.loadRecentSleep();
  }
}
async function sync(showNotice = false) {
  if (!state.verified) return;
  refreshRecentSleep();
  // Only visible connected views refresh their provider metadata, with bounded TTLs.
  if (!document.hidden && !dialog.open) { connected.refreshVisibleAgenda(); connected.refreshVisibleSources(); drive.activate(); }
  const epoch = state.epoch;
  daily.load(showNotice);
  followups.load(showNotice);
  mailActions.load(showNotice);
  const revision = ++syncVersion;
  state.loading = true;
  try {
    const [newRows, newFiles] = await Promise.all([records(), files()]);
    if (epoch !== state.epoch || revision !== syncVersion) return;
    state.rows = newRows;
    daily.refreshAutomaticImports(newRows);
    state.files = newFiles;
    state.error = '';
    lastSync = Date.now();
    if (showNotice) notify('Einträge synchronisiert.');
  } catch (error) {
    if (epoch !== state.epoch || revision !== syncVersion) return;
    state.error = message(error);
  } finally {
    if (epoch === state.epoch && revision === syncVersion) {
      state.loading = false;
      const profileInput = state.view === 'Einstellungen' && app.querySelector('#profile-form input');
      const profileDraft = profileInput && profileInput.value !== profileName(state.session?.user);
      const shoppingDraft = state.view === 'Einkaufen' && app.querySelector('#shop-add-form input[name="name"]')?.value;
      if ((!shoppingDraft && !profileDraft && !['Suche', 'PDF-Export', 'Posteingang', 'Gesundheitsdaten', 'Verbindungen', 'Terminprüfung', 'Google Drive'].includes(state.view)) || showNotice) render();
      else refreshResults();
    }
  }
}
function localAssurance(session) {
  try {
    const payload = session.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(payload)).aal;
  } catch { return null; }
}
async function acceptSession(session) {
  if (session?.user?.id !== state.session?.user?.id || !session) cleared();
  state.session = session;
  const epoch = state.epoch;
  state.verified = localAssurance(session) === 'aal2';
  if (!session) state.authStage = 'login';
  else if (!state.verified) {
    state.authStage = 'boot';
    render();
    try {
      const factors = get(await db.auth.mfa.listFactors());
      if (epoch !== state.epoch) return;
      state.factors = factors.totp.filter(factor => factor.status === 'verified');
      state.authStage = state.factors.length ? 'challenge' : 'setup';
    } catch {
      if (epoch !== state.epoch) return;
      state.authStage = 'mfa-error';
    }
  }
  render();
  if (state.verified) {
    state.loading = true;
    render();
    connected.activate();
    connected.consumeReturn();
    const url = new URL(location.href);
    const targetView = url.searchParams.get('lcView');
    if (targetView === 'reminders' || targetView === 'briefing') {
      url.searchParams.delete('lcView');
      history.replaceState(null, '', url);
      go(targetView === 'briefing' ? 'Tagesbrief' : 'Erinnerungen');
    }
    await sync();
  }
}
function bindAuth() {
  const form = app.querySelector('form');
  if (!form) return;
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = event.submitter;
    const data = new FormData(form);
    const epoch = state.epoch;
    submit.disabled = true;
    try {
      if (form.id === 'login-form') {
        state.email = String(data.get('email')).trim();
        const result = get(await db.auth.signInWithPassword({ email: state.email, password: data.get('password') }));
        if (epoch === state.epoch) await acceptSession(result.session);
      }
      if (form.id === 'enroll-form') {
        const factors = get(await db.auth.mfa.listFactors());
        for (const factor of factors.all.filter(item => item.factor_type === 'totp' && item.status === 'unverified' && item.friendly_name === 'LifeCase')) {
          get(await db.auth.mfa.unenroll({ factorId: factor.id }));
        }
        const data = get(await db.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'LifeCase', issuer: 'LifeCase' }));
        if (epoch !== state.epoch) return;
        state.pendingFactor = data;
        render();
      }
      if (form.id === 'verify-form') {
        const factorId = data.get('factor') || state.pendingFactor?.id || state.factors[0]?.id;
        if (!factorId) throw userError('Der Authenticator konnte nicht ausgewählt werden.');
        get(await db.auth.mfa.challengeAndVerify({ factorId, code: String(data.get('code')) }));
        const result = get(await db.auth.getSession());
        if (epoch === state.epoch) {
          state.pendingFactor = null;
          await acceptSession(result.session);
        }
      }
    } catch (error) {
      if (epoch === state.epoch) errorAt(form, error);
    } finally {
      submit.disabled = false;
    }
  });
}
async function signOut() {
  try {
    await disablePush().catch(() => {});
    const result = await db.auth.signOut({ scope: 'local' });
    if (result.error) throw result.error;
    await acceptSession(null);
  } catch (error) {
    notify(message(error));
  }
}

function refreshResults() {
  const results = app.querySelector('#search-results');
  if (results) results.innerHTML = searchResults(state.rows, state.files, state.search);
  const list = app.querySelector('#export-list');
  if (list) list.innerHTML = exportList(state.rows, state.export, state.excluded, state.includeFiles);
}
function handleFilter(event) {
  const target = event.target;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) return;
  const parent = target.closest('form');
  if (parent?.id === 'search-form' || parent?.id === 'export-form') {
    const data = new FormData(parent);
    const key = parent.id === 'search-form' ? 'search' : 'export';
    state[key] = { ...Object.fromEntries(data), archived: data.has('archived') };
    refreshResults();
  }
  if (target.matches('[data-section-filter]') && event.type === 'change') {
    state.sectionFilter = target.value;
    render();
    app.querySelector('[data-section-filter]')?.focus();
  }
  if (target.matches('[data-calendar-kind]') && event.type === 'change') {
    state.calendar.kind = target.value;
    render();
    app.querySelector('[data-calendar-kind]')?.focus();
  }
  if (target.matches('[data-calendar-source]') && event.type === 'change') {
    state.calendar.source = target.value;
    render();
    app.querySelector('[data-calendar-source]')?.focus();
  }
  if (target.matches('[data-health-range]') && event.type === 'change') {
    connected.range(target);
    app.querySelector('[data-health-range]')?.focus();
  }
  if (target.matches('[data-export-row]')) {
    if (target.checked) state.excluded.delete(target.dataset.exportRow);
    else state.excluded.add(target.dataset.exportRow);
  }
  if (target.matches('[data-export-files]')) state.includeFiles = target.checked;
}
function quick() {
  const frequent = button('Termin', 'capture-kind', 'Termin', 'calendar') +
    button('Aufgabe', 'capture-kind', 'Aufgabe', 'tasks') + button('Dokument scannen', 'scan-start', 'document', 'camera');
  const other = recordSections.filter(section => section !== 'Kalender').map(section =>
    button(sections[section].create, 'create', section, sections[section].icon)).join('');
  openDialog('Eintrag erfassen', '<div class="quick-grid capture-main">' + frequent +
    '</div><details class="capture-more"><summary>Weitere Einträge</summary><div class="quick-grid">' +
    button('Andere Kalendereinträge', 'create', 'Kalender', 'calendar') + other + '</div></details>');
}
async function refreshPush() {
  const epoch = state.epoch;
  const serial = ++pushRefreshSerial;
  const enabled = await pushEnabled().catch(() => false);
  const timed = await timedPushStatus().catch(() => null);
  if (epoch !== state.epoch || serial !== pushRefreshSerial) return;
  const changed = devicePush !== enabled || JSON.stringify(timedDevice) !== JSON.stringify(timed) || timedDeviceError !== (timed == null);
  devicePush = enabled;
  timedDevice = timed;
  timedDeviceError = timed == null;
  if (changed && state.view === 'Erinnerungen') render();
}
function timedDeviceControls(canPush) {
  if (!canPush) return '';
  const explanation = '<p>Optional: Zeitgesteuerte Push-Erinnerungen. Nur neue Erinnerungen, die du nach der Aktivierung ausdrücklich mit Datum und Uhrzeit bestätigst (zum Beispiel «Erinnere mich morgen um 15:30, Formular abgeben»). Bereits gespeicherte Einträge werden nicht nachträglich versendet. Die Zustellung kann sich um einige Minuten oder durch das Gerät verzögern; auf dem Sperrbildschirm stehen keine privaten Details.</p>';
  if (!devicePush) return explanation + '<p class="hint">Aktiviere zuerst die allgemeinen Push-Erinnerungen auf diesem Gerät.</p>';
  if (!timedDevice) return explanation + '<p role="status">' + (timedDeviceError ? 'Der serverseitige Status konnte nicht bestätigt werden.' : 'Der serverseitige Status wird geprüft.') + '</p>' +
    (timedDeviceError ? button('Status erneut prüfen', 'push-timed-refresh', '', 'refresh') : '');
  if (!timedDevice.subscribed) return explanation + '<p>Die lokale Push-Registrierung ist dem Server für dieses Konto nicht bekannt. Erneuere sie, bevor du zeitgesteuerte Erinnerungen aktivierst.</p>' +
    button('Push-Registrierung erneuern', 'push-enable', '', 'bell');
  return explanation + '<p><strong>Zeitgesteuerte Pushs auf diesem Gerät: ' + (timedDevice.enabled ? 'Aktiv' : 'Ausgeschaltet') + '</strong></p>' +
    button(timedDevice.enabled ? 'Zeitgesteuerte Erinnerungen deaktivieren' : 'Zeitgesteuerte Erinnerungen aktivieren',
      timedDevice.enabled ? 'push-timed-disable' : 'push-timed-enable', '', 'bell', timedDevice.enabled ? '' : 'primary');
}
function reviewTimedPush(enabled) {
  openDialog(enabled ? 'Zeitgesteuerte Pushs aktivieren?' : 'Zeitgesteuerte Pushs deaktivieren?',
    '<p>' + (enabled ? 'Nur neu bestätigte, ausdrücklich mit Uhrzeit angelegte Erinnerungen können ab jetzt Pushs auf diesem Gerät auslösen. Alte Einträge werden nicht nachträglich versendet. Der bestehende Tagesbrief und Dokumentablauf-Push bleiben unverändert.' :
      'Es werden keine weiteren zeitgesteuerten Pushs auf diesem Gerät versendet. Bereits an den Push-Dienst gesendete Meldungen können noch erscheinen. Deine Einträge, der Tagesbrief und die Dokumentablauf-Pushs bleiben unverändert.') + '</p>',
    button('Abbrechen', 'close') + button(enabled ? 'Jetzt aktivieren' : 'Jetzt deaktivieren', 'push-timed-confirm', enabled ? 'on' : 'off', 'check', 'primary'));
}
async function changeTimedDevice(control, enabled) {
  control.disabled = true;
  const epoch = state.epoch;
  ++pushRefreshSerial;
  try {
    const result = await setTimedPush(enabled);
    if (epoch !== state.epoch) return;
    timedDevice = result; timedDeviceError = false;
    closeDialog();
    render();
    notify(enabled ? 'Zeitgesteuerte Pushs sind für neue Erinnerungen auf diesem Gerät aktiviert.' : 'Zeitgesteuerte Pushs auf diesem Gerät deaktiviert.');
  } catch (error) {
    if (epoch === state.epoch) { timedDevice = null; timedDeviceError = true; notify(message(error)); }
  } finally { control.disabled = false; }
}
function reminderPage() {
  const all = calendarEntries(state.rows);
  const due = all.filter(item => reminderDue(item, today()));
  const expiring = all.filter(item => item.reminderDate && item.date >= today());
  const dateAction = expiring.length ? button('Ablaufdaten als Kalenderdatei', 'ics', 'expiries', 'download') : '';
  const canPush = pushSupported();
  const pushAction = canPush ? button(devicePush ? 'Push auf diesem Gerät deaktivieren' : 'Push auf diesem Gerät aktivieren',
    devicePush ? 'push-disable' : 'push-enable', '', 'bell', devicePush ? '' : 'primary') : '';
  const commitments = followups.summary();
  const count = commitments.due + commitments.overdue;
  const followupAlert = count ? panel('Zusagen nachverfolgen','<div class="panel-body actions"><p>' +
    esc((commitments.partial ? 'Mindestens ' : '') + count + (count === 1 ? ' offene Zusage ist fällig.' : ' offene Zusagen sind fällig.')) +
    '</p>' + button('Zusagen prüfen','view','Entscheidungen','tasks') + '</div>') : '';
  return heading('Erinnerungen', dateAction) + checkInPanel(appointmentCheckIns(state.rows)) + followupAlert + panel('Jetzt fällig', due.length ? due.map(item => recordRow(item.row, '', item)).join('') :
    empty('bell', 'Keine fälligen Erinnerungen')) +
    panel('Auf diesem Gerät', '<div class="panel-body settings-content"><p>' + (canPush ?
      'LifeCase meldet den Ablauf von Rezepten und Arztzeugnissen einen Kalendermonat vorher. Zusätzlich erhältst du um 08:00 Uhr einen Hinweis auf deinen Tagesbrief. Push-Nachrichten zeigen keine privaten Details.' :
      'Auf dem iPhone kannst du Push aktivieren, wenn du LifeCase in Safari zum Home-Bildschirm hinzufügst und es von dort öffnest.') + '</p>' +
      (pushAction ? '<div class="actions">' + pushAction + '</div>' : '') + timedDeviceControls(canPush) + '</div>');
}
async function changePush(control, enabled) {
  control.disabled = true;
  const epoch = state.epoch;
  ++pushRefreshSerial;
  try {
    if (enabled) await enablePush();
    else await disablePush();
    if (epoch === state.epoch) {
      devicePush = enabled;
      timedDevice = null; timedDeviceError = false;
      render();
      refreshPush();
      notify(enabled ? 'Push-Erinnerungen auf diesem Gerät aktiviert.' : 'Push-Erinnerungen auf diesem Gerät deaktiviert.');
    }
  } catch (error) { if (epoch === state.epoch) notify(message(error)); }
  finally { control.disabled = false; }
}
function pdfItem(id) {
  const row = state.rows.find(item => item.id === id);
  if (!row) return;
  const section = sectionOf(row);
  state.export = { ...defaults(), kind: { Fälle:'case', Gespräche:'talks', Gesundheit:'health', Arztzeugnisse:'health', Rezepte:'health', Chronik:'history' }[section] || 'all',
    caseId: section === 'Fälle' ? id : '', archived: Boolean(row.archived_at) };
  state.excluded = new Set(section === 'Fälle' ? [] : state.rows.filter(item => item.id !== id).map(item => item.id));
  go('PDF-Export');
}
async function exportPdf(control) {
  const selected = exportCandidates(state.rows, state.export).filter(row => !state.excluded.has(row.id));
  if (!selected.length) {
    notify('Wähle mindestens einen Eintrag aus.');
    return;
  }
  control.disabled = true;
  const epoch = state.epoch;
  try {
    const { makePDF } = await import('./pdf.js');
    if (epoch !== state.epoch) return;
    const title = exportKinds[state.export.kind][0];
    const dossier = state.export.kind === 'case' && state.rows.find(row => row.id === state.export.caseId);
    const name = title + (dossier ? ' · ' + nameOf(dossier) : '');
    downloadBlob(makePDF(name, selected, state.rows, state.files, state.export, state.includeFiles), 'LifeCase_' + today() + '.pdf');
    notify('PDF erstellt.');
  } catch (error) {
    notify(message(error));
  } finally {
    control.disabled = false;
  }
}
function ics(id) {
  const base = id === 'agenda' ? selectedCalendar(state.rows, state.calendar) : calendarEntries(state.rows).filter(item =>
    id === 'expiries' ? item.reminderDate && item.date >= today() : item.row.id === id);
  const items = base.filter(item => item.state === 'Offen');
  if (!items.length) {
    notify('Für diese Auswahl sind keine offenen Termine verfügbar.');
    return;
  }
  openDialog('Kalenderdatei erstellen', '<p>Beim Import speichert dein Kalender die Termine und Erinnerungen. Je nach Kalenderkonto können sie mit anderen Geräten synchronisiert werden.</p>' +
    '<label class="check"><input name="privateDetail" type="checkbox"> Titel, Ortsangaben und Notizen aufnehmen</label>',
    button('Abbrechen', 'close') + '<button type="submit" class="button primary">' + icon('download', 18) + 'Kalenderdatei laden</button>', true)
    .querySelector('form').addEventListener('submit', event => {
      event.preventDefault();
      const detail = event.target.elements.privateDetail.checked;
      const prepared = items.map(item => ({ ...item, title: detail ? nameOf(item.row) : 'LifeCase · ' + item.kind,
        endTime: value(item.row, 'endTime'), endDate: value(item.row, 'endDate'), location: value(item.row, 'location'), description: value(item.row, 'notes'), privateDetail: detail }));
      downloadBlob(new Blob([calendarFile(prepared)], { type: 'text/calendar;charset=utf-8' }), 'LifeCase_' + today() + '.ics');
      closeDialog();
      notify('Kalenderdatei erstellt.');
    });
}
document.addEventListener('click', async event => {
  const target = event.target.closest('button');
  if (!target) return;
  const action = target.dataset;
  if ('signout' in action) { await signOut(); return; }
  if ('retryAuth' in action) { await acceptSession(state.session); return; }
  if ('install' in action) { await installLifeCase(); return; }
  if ('close' in action) { closeDialog(); return; }
  if (!state.verified) return;
  if (decisions.click(action) || mailActions.click(action) || followups.click(action) || daily.click(action) || drive.handle(action) || planner.click(action) || connected.click(action)) return;
  if ('view' in action) go(action.view);
  else if ('metric' in action) go(...action.metric.split('|'));
  else if ('sectionScope' in action) {
    state.sectionFilter = action.sectionScope;
    render();
    app.querySelector('[data-section-scope][aria-pressed="true"]')?.focus({ preventScroll: true });
  }
  else if ('reload' in action) { connected.activate(); if (['Übersicht', 'Tagesbrief', 'Kalender', 'Meine Woche'].includes(state.view)) connected.agenda(true); await sync(true); }
  else if ('menu' in action) {
    state.menu = !state.menu;
    render();
    if (!state.menu) app.querySelector('.bottom-nav [data-menu]')?.focus();
  } else if ('quick' in action) quick();
  else if ('captureKind' in action) {
    if (action.captureKind === 'Termin') assistant.openQuickAppointment();
    else editRecord('Kalender', null, ctx, { date: today(), kind: 'Aufgabe' });
  }
  else if ('sleepSettings' in action) openSleepSettings();
  else if ('assistantSleep' in action) assistant.open(false, action.assistantSleep);
  else if ('careCheckIn' in action) openAppointmentCheckIn(action.careCheckIn, ctx);
  else if ('assistant' in action || 'assistantLunch' in action) assistant.open('assistantLunch' in action);
  else if ('pushEnable' in action || 'pushDisable' in action) await changePush(target, 'pushEnable' in action);
  else if ('pushTimedRefresh' in action) await refreshPush();
  else if ('pushTimedEnable' in action || 'pushTimedDisable' in action) reviewTimedPush('pushTimedEnable' in action);
  else if ('pushTimedConfirm' in action) await changeTimedDevice(target, action.pushTimedConfirm === 'on');
  else if ('workday' in action) {
    const workday = shiftWorkdays(calendarEntries(state.rows)).find(item => item.row.id === action.workday);
    if (!workday) return;
    openDialog(nameOf(workday.row), '<p class="workday-dialog-date">' + esc(showDate(workday.date)) + '</p><div class="workday-break">' +
      icon('sun', 16) + esc(lunchLabel(workday.lunch)) + '</div><p class="hint">Aus den Schichtzeiten im Arbeitsplan erkannt.</p>' +
      '<div class="workday-blocks">' + workday.shifts.map(shift => button(shift.time + '–' + shift.endTime, 'open', shift.row.id, 'clock')).join('') +
      '</div>', button('Schliessen', 'close'));
  }
  else if ('open' in action) {
    const item = state.rows.find(row => row.id === action.open);
    if (item && sectionOf(item) === 'Einkaufen') {
      daily.state.listId = item.id;
      go('Einkaufen');
    } else openRecord(action.open, ctx);
  }
  else if ('create' in action) editRecord(action.create, null, ctx,
    action.create === 'Kalender' && state.calendar.selected ? { date: state.calendar.selected } : {});
  else if ('calendarToday' in action) showCalendarDate(today());
  else if (action.calendarDate) showCalendarDate(action.calendarDate);
  else if ('calendarTomorrow' in action) showCalendarDate(shiftDate(today(), 1));
  else if ('calendarArchive' in action) go('Kalender', 'archiv');
  else if ('day' in action) {
    state.calendar.selected = action.day;
    if (action.day) state.calendar.month = action.day.slice(0, 7);
    render();
    connected.agenda();
    if (action.day) app.querySelector('.day[data-day="' + action.day + '"]')?.focus();
  } else if ('month' in action) {
    const [year, month] = state.calendar.month.split('-').map(Number);
    state.calendar.month = new Date(Date.UTC(year, month - 1 + Number(action.month), 1)).toISOString().slice(0, 7);
    state.calendar.selected = '';
    render();
    connected.agenda();
    app.querySelector('[data-month="' + action.month + '"]')?.focus();
  } else if ('ics' in action) ics(action.ics);
  else if ('recordPdf' in action) pdfItem(action.recordPdf);
  else if ('makePdf' in action) await exportPdf(target);
  else if ('exportSelect' in action) {
    for (const row of exportCandidates(state.rows, state.export)) {
      if (action.exportSelect === 'all') state.excluded.delete(row.id);
      else state.excluded.add(row.id);
    }
    refreshResults();
  } else if ('themeChoice' in action) {
    state.theme = action.themeChoice;
    try { localStorage.setItem('lifecase-theme', state.theme); } catch { /* Device setting will reset after reload. */ }
    applyTheme();
    render();
    app.querySelector('[data-theme-choice="' + state.theme + '"]')?.focus();
  } else bindRecordActions(target, ctx);
});
app.addEventListener('input', handleFilter);
app.addEventListener('change', handleFilter);
function openSleepSettings() {
  const modal = openDialog('Schlafplan einstellen', sleepSettingsFields(sleepPreferences(state.session?.user)),
    button('Schliessen', 'close') + '<button type="submit" class="button primary">Speichern</button>', true);
  const form = modal.querySelector('form');
  const control = form.querySelector('[type="submit"]');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!state.verified || control.disabled) return;
    const epoch = state.epoch;
    const values = new FormData(form);
    const settings = { enabled: values.has('enabled'), wake: String(values.get('wake') || ''),
      goal: Number(values.get('goal')), lead: Number(values.get('lead')),
      earliestBed: String(values.get('earliestBed') || ''), latestBed: String(values.get('latestBed') || '') };
    if (!validSleepPlan(settings)) {
      errorAt(form, userError('Wähle gültige Zeiten und ein Schlafziel. Der Puffer darf höchstens 240 Minuten betragen.'));
      return;
    }
    control.disabled = true;
    try {
      const result = get(await db.auth.updateUser({ data: sleepProfileUpdate(settings) }));
      if (epoch !== state.epoch) return;
      state.session = { ...state.session, user: result.user };
      if (form.isConnected) closeDialog();
      render();
      refreshRecentSleep();
      notify('Schlafplan gespeichert.');
    } catch (error) {
      if (epoch === state.epoch) errorAt(form, error);
    } finally { control.disabled = false; }
  });
}

async function saveProfile(form, control) {
  if (!state.verified || control.disabled) return;
  const epoch = state.epoch;
  const value = cleanDisplayName(new FormData(form).get('displayName'));
  control.disabled = true;
  try {
    const result = get(await db.auth.updateUser({ data: profileUpdate(value) }));
    if (epoch !== state.epoch) return;
    state.session = { ...state.session, user: result.user };
    render();
    app.querySelector('#profile-form input')?.focus({ preventScroll: true });
    notify('Begrüssung gespeichert.');
  } catch (error) {
    if (epoch === state.epoch) errorAt(form, error);
  } finally { control.disabled = false; }
}

app.addEventListener('submit', event => {
  if (event.target.id === 'profile-form') {
    event.preventDefault();
    saveProfile(event.target, event.submitter ?? event.target.querySelector('button[type="submit"]'));
    return;
  }
  daily.submitPage(event);
  drive.submit(event);
  if (event.target.matches('#search-form,#export-form')) event.preventDefault();
  if (event.target.matches('#mail-search')) {
    event.preventDefault();
    connected.search(event.target);
  }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && state.menu) {
    state.menu = false;
    render();
    app.querySelector('.bottom-nav [data-menu]')?.focus();
  }
  if (state.verified && !dialog.open && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    go('Suche');
  }
});
mobileMedia.addEventListener('change', () => {
  if (state.menu && !mobileMedia.matches) {
    state.menu = false;
    render();
    app.querySelector('.side-nav [aria-current="page"]')?.focus();
  }
});
window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); installPrompt = event; });
window.addEventListener('online', () => sync());
window.addEventListener('offline', () => {
  state.error = 'Offline. Änderungen benötigen eine Internetverbindung.';
  if (state.verified && !dialog.open) render();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.verified && !dialog.open) {
    connected.refreshVisibleAgenda(true);
    connected.refreshVisibleSources(true);
    drive.activate(true);
    if (Date.now() - lastSync > 15_000) sync();
  }
});
setInterval(() => {
  if (!document.hidden && state.verified && !dialog.open) sync();
}, 60_000);
db.auth.onAuthStateChange((event, session) => {
  if (event === 'SIGNED_OUT') setTimeout(() => { if (state.session) acceptSession(null); }, 0);
  if (event === 'TOKEN_REFRESHED') setTimeout(() => {
    if (!session || session.user.id !== state.session?.user?.id) return;
    if (state.verified && localAssurance(session) !== 'aal2') {
      cleared();
      acceptSession(session);
    } else state.session = session;
  }, 0);
});
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register(new URL('./sw.js', document.baseURI)).catch(() => {});
}
if (!providerReturnPage(new URL(location.href), app)) try {
  const current = get(await db.auth.getSession());
  await acceptSession(current.session);
} catch (error) {
  await acceptSession(null);
  notify(message(error));
}

navigator.serviceWorker?.addEventListener('message', event => {
  const type = event.data?.type;
  if (!['open-reminders', 'open-briefing'].includes(type)) return;
  if (!state.verified) {
    const url = new URL(location.href);
    url.searchParams.set('lcView', type === 'open-briefing' ? 'briefing' : 'reminders');
    history.replaceState(null, '', url);
    return;
  }
  go(type === 'open-briefing' ? 'Tagesbrief' : 'Erinnerungen');
});

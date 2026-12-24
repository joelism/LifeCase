import { icon } from './icons.js';
import { contextSuggestions } from './context-suggestions.js';
import { isActive, nameOf, sectionOf, shiftDate, showDate, showTimestamp, today } from './model.js';
import { measures, preferredHealthDays } from './health-data.js';
import { providers } from './connected-model.js';
import { button, empty, esc, jump, options, tag } from './ui.js';
import { heading, panel } from './views.js';

const providerBadge = key => '<span class="provider-mark ' + key + '" aria-hidden="true">' + (providers[key]?.mark ?? icon('mail', 18)) + '</span>';
const note = text => '<p class="hint">' + esc(text) + '</p>';

function outlookSetup(callback) {
  return '<p>Outlook braucht eine einmalige Einrichtung. Danach kannst du dein Konto hier verbinden.</p>' +
    '<details class="connection-guide"><summary>Outlook einrichten</summary>' +
    '<ol class="connection-steps">' +
    '<li>Öffne Microsoft Entra und wähle <strong>App-Registrierungen → Neue Registrierung</strong>.' +
    '<div class="actions"><a class="button" href="https://entra.microsoft.com/" target="_blank" rel="noopener noreferrer">' +
    icon('arrow', 16) + 'Microsoft Entra öffnen</a></div></li>' +
    '<li>Gib <strong>LifeCase</strong> als Namen ein und wähle <strong>Nur persönliche Microsoft-Konten</strong>. ' +
    'Wähle <strong>Web</strong> und füge die Rücksprungadresse ein.' +
    (callback ? '<div class="actions">' + button('Rücksprungadresse kopieren', 'copy-outlook-callback') + '</div>' : '') + '</li>' +
    '<li>Erstelle unter <strong>Zertifikate und Geheimnisse</strong> einen geheimen Clientschlüssel. ' +
    'Hinterlege die App-ID und den Schlüsselwert im privaten Supabase Vault als <code>lifecase_microsoft_client_id</code> ' +
    'und <code>lifecase_microsoft_client_secret</code>. Wähle hier anschliessend <strong>Status prüfen</strong>.</li>' +
    '</ol></details>';
}

const connectionStatus = (label, tone = 'neutral') => '<span class="lc-review-status" data-tone="' + tone + '">' + esc(label) + '</span>';
const serviceHeader = (mark, title, subtitle, status) => '<header class="lc-service-head"><div class="provider-heading">' + mark +
  '<div><h2>' + esc(title) + '</h2><p>' + esc(subtitle) + '</p></div></div>' + status + '</header>';

export function connectionsView(state) {
  const cards = Object.entries(providers).map(([key, provider]) => {
    const current = state.accounts?.[key];
    const status = current?.connected ? connectionStatus('Verbunden','positive') :
      state.statusLoading ? connectionStatus('Wird geprüft') :
      !current && state.error ? connectionStatus('Status nicht verfügbar','warning') :
      current?.available ? connectionStatus('Nicht verbunden') : connectionStatus('Einrichtung nötig','warning');
    const header = serviceHeader(providerBadge(key),provider.title,'E-Mail und Kalender',status);
    const content = current?.connected ? '<div class="lc-connection-address"><span>Konto</span><strong>' + esc(current.email) +
      '</strong></div>' + '<div class="actions lc-card-actions">' +
      button('Posteingang öffnen', 'mail-provider', key, 'mail', 'primary') + '</div>' +
      '<details class="lc-source-expand"><summary>Berechtigungen und Konto</summary><div class="lc-service-permissions"><p>Lesen: E-Mails und Kalender</p>' +
      (current.calendarWrite ? tag('Kalender-Schreibzugriff', 'positive') : current.available ? button('Pausen im Kalender erlauben', 'connect-calendar-write', key, 'calendar') : '') +
      (current.mailDrafts ? tag('E-Mail-Entwürfe erlaubt', 'positive') : button('E-Mail-Entwürfe erlauben', 'connect-mail-drafts', key, 'mail')) +
      button('Trennen', 'disconnect', key, '', 'danger') + '</div></details>' :
      current?.available ? '<p>Zeige Termine an und lege einzelne Nachrichten in einem Dossier ab.</p>' +
        button(key === 'microsoft' ? 'Outlook verbinden' : 'Verbinden', 'connect', key, 'link', 'primary') :
      key === 'microsoft' ? (current ? outlookSetup(state.callback) :
        note(state.error ? 'Der Outlook-Status ist gerade nicht verfügbar.' : 'Verbindung wird geprüft …')) :
      note(state.statusLoading ? 'Verbindung wird geprüft …' : 'Die Anbieterregistrierung ist noch offen.') +
        '<details class="connection-guide"><summary>Einrichtung anzeigen</summary><p>' +
        'Registriere LifeCase als Webanwendung in Google Cloud und aktiviere Gmail API und Google Calendar API.' +
        '</p>' + (state.callback ? '<code>' + esc(state.callback) + '</code>' : '') + '</details>';
    return '<article class="panel integration-card lc-service-card">' + header + content + '</article>';
  }).join('');
  const drive = state.accounts?.drive;
  const driveStatus = drive?.connected ? connectionStatus('Verbunden','positive') :
    connectionStatus(state.statusLoading ? 'Wird geprüft' : drive?.available ? 'Nicht verbunden' :
      state.error && !drive ? 'Status nicht verfügbar' : 'Einrichtung nötig');
  return heading('Verbindungen', button('Status prüfen', 'integration-refresh', '', 'refresh')) +
    '<p class="lc-page-intro">Hier siehst du, welche Dienste LifeCase nutzt und welche Rechte du freigegeben hast.</p>' +
    (state.error ? '<div class="banner" role="alert">' + esc(state.error) + '</div>' : '') +
    '<section class="lc-connected-section" aria-labelledby="lc-provider-mail"><h2 id="lc-provider-mail">Mail und Kalender</h2>' +
    '<div class="integration-grid lc-service-grid">' + cards + '</div></section>' +
    '<section class="lc-connected-section" aria-labelledby="lc-provider-data"><h2 id="lc-provider-data">Dokumente und Gesundheitsdaten</h2>' +
    '<div class="integration-grid lc-service-grid"><article class="panel integration-card lc-service-card">' +
    serviceHeader('<span class="provider-mark google" aria-hidden="true">G</span>','Google Drive','Dokumente',driveStatus) +
    '<p>Wähle Arbeitspläne, Schreiben oder Originaldateien aus Drive.</p>' +
    button('Google Drive öffnen', 'view', 'Google Drive', 'arrow') + '</article>' +
    '<article class="panel integration-card lc-service-card">' +
    serviceHeader('<span class="provider-mark apple" aria-hidden="true">' + icon('heart',22) + '</span>','Apple Health','Tageswerte',connectionStatus('Import')) +
    '<p>Importiere ausgewählte Tageswerte aus einem Apple-Health-Export.</p>' +
    button('Gesundheitsdaten öffnen', 'view', 'Gesundheitsdaten', 'arrow') + '</article></div></section>';
}

export function mailboxView(state) {
  const source = state.mail.provider;
  const providerName = providers[source]?.title || 'E-Mail';
  const choices = Object.entries(providers).filter(([key]) => state.accounts?.[key]?.connected);
  const sourceButtons = choices.map(([key, item]) => '<button type="button" class="button" data-mail-provider="' + key + '" aria-pressed="' +
    (source === key) + '">' + providerBadge(key) + esc(item.title) + '</button>').join('');
  const mailControls = '<section class="panel lc-mail-toolbar" aria-label="Postfach auswählen und durchsuchen">' +
    '<div class="theme-choices mailbox-sources" role="group" aria-label="Postfach">' + sourceButtons + '</div><form class="filters" id="mail-search">' +
    '<label class="input-wrap wide">In ' + esc(providerName) + ' suchen<input type="search" name="query" maxlength="160" value="' +
    esc(state.mail.query) + '" placeholder="Betreff, Absender oder Stichwort"></label><button class="button primary" type="submit">' + icon('search', 18) +
    'Suchen</button></form></section>';
  const list = state.mail.rows.map(row => '<button class="row mail-row lc-mail-row" type="button" data-mail-open="' + esc(row.id) + '">' + providerBadge(source) +
    '<span class="row-info"><span class="lc-mail-sender">' + esc(row.sender || 'Unbekannter Absender') + '</span><span class="row-title">' +
    esc(row.subject || '(Ohne Betreff)') + '</span><span class="row-sub">' + esc(showTimestamp(row.date)) + '</span></span><span class="row-tail">' +
    (row.hasAttachments ? '<span aria-label="Anhang vorhanden">' + icon('paperclip',17) + '</span>' : '') +
    icon('right', 16) + '</span></button>').join('');
  return heading('Posteingang', button('.eml importieren', 'mail-import', '', 'upload') + button('Terminprüfung', 'view', 'Terminprüfung', 'calendar') + button('Verbindungen', 'view', 'Verbindungen', 'link')) +
    (state.statusLoading && !choices.length ? empty('mail', 'Verbindungen werden geprüft …') : !choices.length ?
      '<div class="panel">' + empty('mail', 'Verbinde dein E-Mail-Konto', 'Du kannst auch eine als .eml gespeicherte Nachricht direkt importieren.',
        button('Zu den Verbindungen', 'view', 'Verbindungen', 'link', 'primary')) + '</div>' : mailControls +
      (state.mail.error ? '<div class="banner" role="alert">' + esc(state.mail.error) + '</div>' : '') +
      panel(state.mail.query ? 'Suchergebnisse' : 'Neueste Nachrichten', list ? '<div class="lc-mail-list">' + list + '</div>' : empty('mail',
        state.mail.loading ? 'Nachrichten werden geladen …' : 'Keine Nachrichten in dieser Ansicht'),
      state.mail.loading ? tag('Lädt …') : jump('Aktualisieren', 'mail-reload', '', 'refresh')) +
      (state.mail.next && !state.mail.loading ? '<div class="mail-more">' + button('Mehr laden', 'mail-more', '', 'plus') + '</div>' : ''));
}

export function mailDetail(mail, rows) {
  const suggestion = contextSuggestions(rows, {subject:mail.subject,sender:mail.sender});
  const matches = new Set(suggestion.matches.map(row => row.id));
  const dossiers = [...suggestion.pool].sort((a,b) => Number(matches.has(b.id))-Number(matches.has(a.id)) ||
    nameOf(a).localeCompare(nameOf(b), 'de-CH'));
  const rationale = suggestion.suggested ? note('Vorschlag: ' + suggestion.reason + ' Prüfe die Auswahl vor dem Speichern.') :
    suggestion.ambiguous ? note('Mehrere Dossiers kommen infrage. Wähle das passende selbst.') :
    suggestion.closedOnly ? note('Das passende Dossier ist abgeschlossen. Wähle bewusst, ob du es weiter verwendest.') : '';
  return '<div class="mail-meta">' + providerBadge(mail.provider) + '<div><strong>' + esc(mail.sender) + '</strong>' +
    '<span>' + esc(showTimestamp(mail.date)) + '</span></div></div><p class="lc-eyebrow">Nachricht</p><div class="mail-content">' + esc(mail.text || 'Kein Text in der Vorschau.') + '</div><p class="lc-eyebrow">Im Dossier ablegen</p>' +
    '<label class="input-wrap">Dossier<select name="caseId" required>' + options([['', 'Dossier auswählen'], ...dossiers.map(row => [row.id, nameOf(row)])], suggestion.suggested) +
    '</select></label>' + rationale + (!dossiers.length ? note('Lege zuerst im Bereich Fälle ein Dossier an.') : '') +
    '<label class="check"><input type="checkbox" name="original" checked> Originalnachricht als .eml speichern</label>' +
    (mail.attachments.length ? '<fieldset class="links-control input-wrap"><legend>Anhänge separat speichern</legend><div class="link-options">' +
      mail.attachments.map(file => '<label class="check"><input type="checkbox" name="attachments" value="' + esc(file.id) + '"' +
      (file.size > (mail.provider === 'local' ? 25 : 10) * 1024 * 1024 ? ' disabled' : ' checked') + '> ' + esc(file.name) +
      (file.size > (mail.provider === 'local' ? 25 : 10) * 1024 * 1024 ? ' (zu gross)' : '') + '</label>').join('') + '</div></fieldset>' : '') +
    '<label class="check"><input type="checkbox" name="task"> Anschliessend eine Aufgabe oder Frist anlegen</label><p class="form-error" role="alert" hidden></p>';
}

export function healthView(state) {
  const info = measures[state.metric] || measures.sleep;
  const through = today();
  const from = shiftDate(through, 1 - Number(state.healthRange));
  const data = preferredHealthDays(state.health, state.metric, from, through);
  const recent = data.at(-1);
  const connected = state.health.some(row => row.source === 'healthkit');
  const formatter = new Intl.NumberFormat('de-CH', { maximumFractionDigits: 1 });
  let chart = '';
  if (data.length) {
    const low = Math.min(...data.map(row => row.value));
    const high = Math.max(...data.map(row => row.value));
    const scale = ['weight', 'resting'].includes(state.metric) ? Math.max(1, high - low) : Math.max(1, high);
    const baseline = ['weight', 'resting'].includes(state.metric) ? low : 0;
    chart = '<div class="health-bars" aria-hidden="true">' + data.map(row => {
      const height = Math.max(5, Math.round(95 * (row.value - baseline) / scale));
      return '<meter min="0" max="100" value="' + height + '" title="' + esc(showDate(row.day) + ' · ' + formatter.format(row.value) + ' ' + info.unit) +
        '">' + height + '</meter>';
    }).join('') + '</div><div class="health-axis"><span>' + esc(showDate(data[0].day)) + '</span><span>' + esc(showDate(recent.day)) + '</span></div>';
  }
  const metricTabs = Object.entries(measures).map(([key, item]) => '<button class="button" type="button" data-health-metric="' + key + '" aria-pressed="' +
    (key === state.metric) + '">' + icon(item.icon, 17) + esc(item.label) + '</button>').join('');
  const main = '<div class="panel-body health-content lc-health-content"><div class="health-toolbar"><div class="theme-choices lc-health-tabs" role="group" aria-label="Messwert">' + metricTabs +
    '</div><label class="input-wrap">Zeitraum<select data-health-range>' + options([['7','7 Tage'],['30','30 Tage'],['90','90 Tage'],['365','365 Tage']], state.healthRange) +
    '</select></label></div>' + (recent ? '<div class="lc-health-summary"><div class="health-reading"><span class="lc-eyebrow">Letzter Wert</span><strong>' +
      formatter.format(recent.value) + '</strong> ' + esc(info.unit) + '<span>' +
      esc([showDate(recent.day),recent.source_name].filter(Boolean).join(' · ')) + '</span></div><div class="lc-health-count"><strong>' +
      data.length + '</strong><span>' + (data.length === 1 ? 'Tag mit Messwert' : 'Tage mit Messwerten') + '</span></div></div>' + chart +
      '<details class="health-history"><summary>Tageswerte anzeigen</summary><div class="health-table-wrap"><table><thead><tr><th>Datum</th><th>Wert</th><th>Quelle</th></tr></thead><tbody>' +
      data.slice().reverse().map(row => '<tr><td>' + esc(showDate(row.day)) + '</td><td>' + formatter.format(row.value) + ' ' + esc(info.unit) +
      '</td><td>' + esc(row.source_name) + '</td></tr>').join('') + '</tbody></table></div></details>' :
      empty(info.icon, state.healthLoading ? 'Tageswerte werden geladen …' : 'Keine Werte in diesem Zeitraum', 'Die ausgewählten Messwerte erscheinen nach dem Import hier.')) + '</div>';
  return heading('Gesundheitsdaten', button('Schlafplan einstellen', 'sleep-settings', '', 'moon') +
    button('Apple-Health-Export importieren', 'health-import', '', 'upload', 'primary')) +
    '<p class="lc-page-intro">Verlauf und Quellen deiner importierten Tageswerte.</p>' +
    (state.healthError ? '<div class="banner" role="alert">' + esc(state.healthError) + '</div>' : '') +
    panel(info.label, main) + panel('Datenquellen', '<div class="panel-body settings-content"><p>Apple Health · ' +
      (connected ? 'HealthKit-Tageswerte vorhanden' : 'ZIP- oder XML-Import') + '</p>' +
      '<p>Du wählst beim Import die Messwerte, den Zeitraum und pro Messwert eine Quelle. LifeCase übernimmt Tageswerte. Bei Daten aus beiden Importwegen zeigt LifeCase pro Tag bevorzugt HealthKit-Werte.</p>' +
      (state.health.length ? '<div class="actions">' + button('Importierte Gesundheitsdaten löschen', 'health-clear', '', 'archive', 'danger') + '</div>' : '') + '</div>');
}

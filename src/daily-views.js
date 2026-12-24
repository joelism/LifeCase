import { activeMailSuggestions } from './decision-inbox-model.js';
import { icon } from './icons.js';
import { isActive, nameOf, sectionOf, showDate, showTimestamp, value } from './model.js';
import { providers } from './connected-model.js';
import { button, empty, esc, tag } from './ui.js';
import { heading, panel, recordRow } from './views.js';

const shoppingRows = rows => rows.filter(row => sectionOf(row) === 'Einkaufen');
export const itemsOf = row => Array.isArray(row?.fields?.items) ? row.fields.items : [];

export function shoppingPage(rows, state) {
  const active = shoppingRows(rows).filter(isActive);
  const list = active.find(row => row.id === state.listId) || active[0];
  const items = itemsOf(list);
  const checked = items.filter(item => item.done).length;
  const open = items.length - checked;
  const options = active.map(row => {
    const remaining = itemsOf(row).filter(item => !item.done).length;
    return '<button class="button shopping-list-option" type="button" data-shopping-list="' + esc(row.id) +
      '" aria-pressed="' + (row.id === list?.id) + '"><span>' + esc(nameOf(row)) + '</span><span class="shopping-list-count" aria-label="' +
      remaining + ' offen">' + remaining + '</span></button>';
  }).join('');
  const row = item => '<article class="shopping-item"><button type="button" class="shop-check" data-shop-toggle="' + esc(item.id) +
    '" aria-pressed="' + Boolean(item.done) + '" aria-label="' + esc(item.done ? item.name + ' wieder öffnen' : item.name + ' abhaken') + '">' +
    (item.done ? icon('check', 16) : '') + '</button><button type="button" class="shop-name' + (item.done ? ' done' : '') +
    '" data-shop-edit="' + esc(item.id) + '">' + esc(item.name) + (item.quantity ? '<span>' + esc(item.quantity) + '</span>' : '') +
    '</button><button type="button" data-shop-remove="' + esc(item.id) + '" class="icon-btn" aria-label="' +
    esc(item.name + ' entfernen') + '">' + icon('close', 16) + '</button></article>';
  const body = '<div class="shopping-overview"><div><span class="document-eyebrow">Aktive Liste</span><h2>' + esc(nameOf(list)) +
    '</h2></div><div class="shopping-progress"><strong>' + open + ' offen</strong>' +
    (checked ? '<small>' + checked + ' von ' + items.length + ' erledigt</small>' : '') + '</div></div>' +
    '<form id="shop-add-form" class="shopping-add"><label class="input-wrap">Artikel<input name="name" maxlength="120" placeholder="z. B. Milch" required></label>' +
    '<label class="input-wrap">Menge<input name="quantity" maxlength="40" placeholder="z. B. 2 l"></label><button class="button primary" type="submit">' +
    icon('plus', 17) + 'Hinzufügen</button></form>' +
    (items.length ? '<div class="shopping-lines">' +
      (open ? '<h3 class="shopping-list-subheading">Noch zu kaufen</h3>' + items.filter(item => !item.done).map(row).join('') :
        '<p class="shopping-complete">' + icon('check',18) + ' Alles auf dieser Liste ist abgehakt.</p>') +
      (checked ? '<details class="shopping-done"' + (state.showDone ? ' open' : '') + '><summary>Abgehakt · ' + checked + '</summary>' +
        items.filter(item => item.done).map(row).join('') + '<div class="actions shopping-clear">' +
        button('Abgehakte entfernen', 'shop-clear', '', 'check') + '</div></details>' : '') + '</div>' :
      empty('cart', 'Deine Liste ist leer', 'Füge oben deinen ersten Artikel hinzu.')) +
    '<details class="shopping-manage"><summary>Liste verwalten</summary><div class="shopping-footer actions">' +
    button('Liste bearbeiten', 'shop-rename', '', 'edit') + button('Liste archivieren', 'shop-archive', '', 'archive') + '</div></details>';
  return heading('Einkaufen', button('Neue Liste', 'shop-create', '', 'plus', 'primary')) + '<div class="shopping-refresh">' +
    (options ? '<section class="shopping-selector"><h2>Meine Listen</h2><div class="theme-choices shopping-tabs" aria-label="Einkaufsliste wählen">' + options + '</div></section>' : '') +
    (list ? '<section class="panel shopping-active">' + body + '</section>' :
      '<div class="panel">' + empty('cart', 'Noch keine Einkaufsliste', '', button('Erste Liste anlegen', 'shop-create', '', 'plus')) + '</div>') +
    (shoppingRows(rows).some(row => !isActive(row)) ? '<details class="shopping-archive panel"><summary>Archivierte Listen</summary>' +
      shoppingRows(rows).filter(row => !isActive(row)).map(row => '<div class="shopping-archived-row"><span>' + esc(nameOf(row)) + '</span>' +
        button('Wiederherstellen', 'shop-restore', row.id, 'refresh') + '</div>').join('') + '</details>' : '') + '</div>';
}

export function scanPage(rows) {
  const scans = rows.filter(row => isActive(row) && sectionOf(row) === 'Beweismittel' && value(row, 'scanType')).slice(0, 14);
  const cards = [
    ['document', '01', 'Dokument oder Schreiben', 'Für Briefe, Einladungen und Unterlagen. LifeCase schlägt Fristen und ein passendes Dossier zur Prüfung vor.', 'camera', 'Dokument scannen', 'Fristen & Dossiers'],
    ['plan', '02', 'Arbeitsplan', 'Für deinen Schichtplan. Klar erkannte eigene Schichten können direkt im Kalender erscheinen.', 'calendar', 'Arbeitsplan hochladen', 'Schichten & Kalender'],
  ];
  const recent = scans.length ? scans.map(row => recordRow(row)).join('') :
    empty('file', 'Noch keine gescannten Dokumente', 'Wenn du beim Scannen ein Original behältst, findest du es hier wieder.');
  return heading('Scannen') + '<div class="document-page"><section class="document-section-intro"><span class="document-eyebrow">Erfassen</span>' +
    '<h2>Was möchtest du erfassen?</h2><p>Wähle den passenden Einstieg. Bei unklaren Angaben prüfst du den Vorschlag vor dem Speichern.</p></section>' +
    '<div class="scan-grid document-scan-grid">' + cards.map(([mode,number,title,text,symbol,action,tagline]) =>
      '<article class="panel document-scan-card" data-scan-type="'+mode+'"><div class="document-card-head"><span class="tile-icon">' + icon(symbol, 22) +
      '</span><span class="document-card-number" aria-hidden="true">'+number+'</span></div><div class="document-card-copy"><span class="document-eyebrow">'+tagline+'</span><h3>' + title +
      '</h3><p>' + text + '</p></div><div class="document-card-action">' + button(action, 'scan-start', mode, symbol, mode === 'document' ? 'primary' : '') + '</div></article>').join('') +
    '</div><p class="document-privacy">' + icon('lock', 16) + '<span>Die Texterkennung läuft auf diesem Gerät. Ob du das Original ablegst, siehst du in der Vorschau.</span></p>' +
    panel('Letzte Scans', recent) + '</div>';
}

const runStatus = value => ({ ok: 'Erfolgreich', partial: 'Teilweise geprüft', failed: 'Verbindung prüfen' })[value];
export function mailReview(state, accounts) {
  const openSuggestions=activeMailSuggestions(state.suggestions);
  const ready = Object.keys(providers).some(key => accounts?.[key]?.connected);
  const rules = state.rules;
  return heading('Terminprüfung', button('Verbindungen', 'view', 'Verbindungen', 'link')) +
    (state.error ? '<div class="banner" role="alert">' + esc(state.error) + '</div>' : '') +
    panel('E-Mails auf Termine prüfen', '<div class="panel-body settings-content"><p>Prüft neue Nachrichten im Posteingang um 08:00, 12:00, 16:00 und 20:00 Uhr (Schweizer Zeit). ' +
    'LifeCase speichert die erkannten Termindaten und bei Bedarf die passende Textstelle.</p>' +
    (ready ? '<form id="daily-rules-form" class="settings-content"><label class="check"><input name="enabled" type="checkbox"' +
      (rules?.enabled ? ' checked' : '') + '> Geplante Mailprüfung aktivieren</label><label class="check"><input name="automatic" type="checkbox"' +
      (rules?.automatic !== false ? ' checked' : '') + '> Eindeutige neue Termine direkt speichern (mögliche Änderungen erst prüfen)</label>' +
      '<p class="form-error" role="alert" hidden></p><div class="actions"><button type="submit" class="button primary">' + icon('check', 17) + 'Speichern</button>' +
      (rules?.enabled ? button(state.checking ? 'Prüft …' : 'Jetzt prüfen', 'check-mail', '', 'refresh') : '') + '</div></form>' :
      '<div class="actions">' + button('Outlook oder Gmail verbinden', 'view', 'Verbindungen', 'link', 'primary') + '</div>') +
    (state.runs.length ? '<div class="mail-run-list">' + state.runs.map(run => '<div><strong>' + esc(providers[run.provider].title) + '</strong><span>' +
      esc(showTimestamp(run.checked_at)) + ' · ' + esc(runStatus(run.status)) + ' · ' + run.checked + ' geprüft, ' + run.saved + ' gespeichert, ' +
      run.suggested + ' vorgeschlagen</span></div>').join('') + '</div>' : '') + '</div>') +
    panel('Vorschläge zur Prüfung', openSuggestions.length ? openSuggestions.map(row => '<button type="button" class="row" data-suggestion="' +
      esc(row.id) + '"><span class="tile-icon amber">' + icon('calendar', 18) + '</span><span class="row-info"><span class="row-title">' + esc(row.details.title) +
      '</span><span class="row-sub">' + esc([showDate(row.details.date), row.details.time || 'Uhrzeit fehlt',
        row.details.reason || providers[row.provider].title].join(' · ')) + '</span></span>' + icon('right', 17) + '</button>').join('') :
      empty('mail', state.loading ? 'Vorschläge werden geladen …' : 'Keine offenen Vorschläge'));
}

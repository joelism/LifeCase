import { findRecord, findIntakeRecord, saveIntakeRecordOutcome, saveRecord, userError } from './backend.js';
import { buildDecisionInbox } from './decision-inbox-model.js';
import { intakeReplayMatches, intakeReplayMessage } from './persistence-model.js';
import { closeDialog, errorAt, openDialog } from './editor.js';
import { isActive, nameOf, sectionOf, showDate, today } from './model.js';
import { button, esc, options } from './ui.js';
import { heading, panel } from './views.js';

export const decisionWhen = (item) => [showDate(item.date), item.time,
  item.endTime ? 'bis ' + item.endTime : ''].filter(Boolean).join(' ');
const eventAction = e => e.row ? button('Eintrag öffnen', 'decision-record', e.row.id, 'calendar') :
  button('Tag im Kalender öffnen', 'decision-day', e.date, 'calendar');
const card = (label, title, details, actions, status = 'Prüfen') => '<article class="decision-card lc-review-card">' +
  '<header class="lc-review-head"><div><p class="lc-eyebrow">' + esc(label) + '</p><h3>' + esc(title) +
  '</h3></div><span class="lc-review-status">' + esc(status) + '</span></header>' + details +
  '<footer class="actions lc-card-actions">' + actions + '</footer></article>';
const group = (title, cards, id) => cards.length ? '<section class="lc-review-section" aria-labelledby="' + id + '">' +
  '<h2 id="' + id + '">' + esc(title) + ' <span class="lc-list-count">' + cards.length + '</span></h2><div class="decision-list">' +
  cards.join('') + '</div></section>' : '';
export const decisionEvidence = item => typeof item?.evidence === 'string' ? item.evidence.trim().slice(0, 600) : '';
const isDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0,10) === d;
const isClock = t => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t);

export function makeDecisionInbox(ctx) {
  const loadModel = () => buildDecisionInbox({ rows: ctx.rows(), external: ctx.externalEvents(), suggestions: ctx.mailSuggestions(), today: today() });
  let loading = false;
  let incomplete = false;
  const update = () => { if (ctx.view() === 'Entscheidungen') ctx.render(); };
  async function refresh() {
    if (loading) return;
    const epoch = ctx.epoch();
    loading = true;
    update();
    try {
      const sources = await Promise.allSettled([ctx.refreshMailSuggestions(true), ctx.refreshCalendar(), ctx.refreshMailActions?.(true)]);
      if (epoch === ctx.epoch()) incomplete = sources.some(x => x.status !== 'fulfilled' || x.value === false);
    } finally {
      if (epoch === ctx.epoch()) { loading = false; update(); }
    }
  }
  function renderMail(entry) {
    const evidence = decisionEvidence(entry.details);
    const sources = '<div class="decision-grid"><div><strong>Neu laut E-Mail</strong><p>' +
      esc(decisionWhen(entry.proposal)) + '</p></div>' +
      entry.matches.map(e => '<div><strong>' + esc('Vorhanden · ' + e.source) + '</strong><p>' + esc(e.title + ' · ' + decisionWhen(e) + (e.location ? ' · ' + e.location : '')) + '</p></div>').join('') +
      entry.collisions.map(e => '<div><strong>' + esc(e.source) + '</strong><p>' + esc(e.title + ' · ' + decisionWhen(e)) + '</p></div>').join('') + '</div>';
    const details = sources + (evidence ? '<details class="lc-source-expand"><summary>Textstelle aus der E-Mail</summary><blockquote>' + esc(evidence) + '</blockquote></details>' : '') +
      (entry.changed ? '<p class="hint">Mögliche Terminänderung. Der bisherige Termin bleibt bis zur Bestätigung unverändert.</p>' : '') +
      (entry.collisions.length ? '<p class="hint">Mögliche Überschneidung</p>' : '') +
      (entry.matches.length > 1 ? '<p>Mehrere bestehende Termine kommen infrage. Wähle den richtigen ausdrücklich.</p>' :
        entry.matches.length === 1 ? '<p>Ein bestehender Termin kommt infrage. LifeCase trägt keinen zweiten ein.</p>' : '');
    return card(entry.source + ' · Mailvorschlag', entry.title, details, button('Vorschlag und Quelle prüfen', 'decision-mail', entry.id, 'mail', 'primary'), entry.changed ? 'Terminänderung' : entry.collisions.length ? 'Zeitkonflikt' : entry.matches.length ? 'Abgleichen' : 'Prüfen');
  }
  function view({priority='', actionsHtml='', promisesHtml=''} = {}) {
    const { mail, deferred, collisions } = loadModel();
    const mailCards = mail.map(renderMail);
    const scanCards = deferred.map(({id,title,row}) => card('Scan · Dossier oder Angaben prüfen', title,
      row.fields.notes ? '<p>' + esc(row.fields.notes.slice(0, 400)) + '</p>' : '',
      button('Scan prüfen', 'decision-scan', id, 'shield') + button('Beweismittel öffnen', 'decision-record', id, 'file')));
    const calendar = collisions.map(({first,other}) => card('Kalender · Überschneidung', first.title + ' / ' + other.title,
      '<p>' + esc(first.source + ': ' + decisionWhen(first) + ' · ' + other.source + ': ' + decisionWhen(other)) + '</p>',
      eventAction(first) + eventAction(other)));
    const actions = ctx.mailActionSummary?.() || {};
    const total = mailCards.length + scanCards.length + calendar.length + (actions.open || 0);
    const priorityPanel = priority === 'actions' ? actionsHtml : priority === 'promises' ? promisesHtml : '';
    const guide = '<div class="lc-review-overview"><p>Prüfe Vorschläge und Zeitkonflikte an einem Ort. Änderungen übernimmst du selbst.</p>' +
      '<div class="lc-review-counts"><span><strong>' + mailCards.length + '</strong> Mailvorschläge</span><span><strong>' +
      scanCards.length + '</strong> Scans</span><span><strong>' + calendar.length + '</strong> Zeitkonflikte</span>' + (actions.available ? '<span><strong>' + (actions.partial ? '≥' : '') +
      (actions.failed && !actions.open ? '–' : actions.open) + '</strong> Handlungsbedarf</span>' : '') + '</div></div>';
    return heading('Entscheidungen', button('Aktualisieren', 'decision-refresh', '', 'refresh')) +
      guide + (incomplete ? '<p class="banner">Mindestens eine Quelle konnte nicht vollständig aktualisiert werden.</p>' : '') +
      (loading ? '<p class="hint" role="status">Quellen werden aktualisiert …</p>' : '') + priorityPanel +
      (total ? group('Mailvorschläge', mailCards, 'review-mail') + group('Zurückgestellte Scans', scanCards, 'review-scans') +
        group('Zeitkonflikte', calendar, 'review-calendar') :
        (loading || actions.failed || actions.checking ? '' : panel('Keine offenen Entscheidungen', '<p>Neue Mailvorschläge, Handlungsbedarf, zurückgestellte Scans und Überschneidungen erscheinen hier.</p>'))) + (priority==='actions'?'':actionsHtml) + (priority==='promises'?'':promisesHtml);
  }
  function reviewScan(id) {
    const row = ctx.rows().find(r => r.id === id && isActive(r) && sectionOf(r) === 'Beweismittel' &&
      r.fields?.decisionState === 'Fällig');
    if (!row) { ctx.notify('Dieser Scan ist nicht mehr offen.'); return; }
    const cases = ctx.rows().filter(r => isActive(r) && sectionOf(r) === 'Fälle');
    const previousCase = (row.fields.caseIds || []).find(x => cases.some(c => c.id === x));
    const items = (Array.isArray(row.fields.pendingScan) ? row.fields.pendingScan : []).filter(x =>
      ['Frist','Termin'].includes(x?.kind)).slice(0, 8);
    const body = '<p>' + esc(nameOf(row)) + '</p>' + (cases.length ? '<label class="input-wrap">Dossier wählen<select name="caseId" required>' +
      options([['','Bitte wählen'],['none','Ohne Dossier ablegen'],...cases.map(r=>[r.id,nameOf(r)])],previousCase || '') + '</select></label>' : '') +
      items.map((item,index) => '<fieldset class="form-grid"><legend>' + esc(item.kind) + '</legend><blockquote class="wide">' +
        esc(decisionEvidence(item)) + '</blockquote><label class="check wide"><input type="checkbox" name="include-' + index +
        '" checked> Übernehmen</label><label class="input-wrap wide">Titel<input name="title-' + index + '" maxlength="160" value="' +
        esc(item.title) + '"></label><label class="input-wrap">Datum<input type="date" name="date-' + index + '" value="' +
        esc(item.date) + '"></label>' + (item.kind === 'Frist' ? '' : '<label class="input-wrap">Beginn<input type="time" name="time-' + index +
        '" value="' + esc(item.time) + '"></label><label class="input-wrap">Ende<input type="time" name="endTime-' + index + '" value="' +
        esc(item.endTime) + '"></label>') + '</fieldset>').join('') +
      '<p class="hint">Nur ausgewählte Angaben werden übernommen.</p><p class="form-error" role="alert" hidden></p>';
    const form = openDialog('Zurückgestellten Scan prüfen', body, button('Abbrechen','close') +
      '<button type="submit" class="button primary">Auswahl speichern</button>', true).querySelector('form');
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const epoch = ctx.epoch();
      const submit = form.querySelector('[type=submit]');
      if (submit.disabled) return;
      submit.disabled = true;
      try {
        const data = new FormData(form);
        const chosen = data.get('caseId') || 'none';
        if (chosen !== 'none' && !ctx.rows().some(r => r.id === chosen && sectionOf(r) === 'Fälle' && isActive(r))) throw userError('Dieses Dossier ist nicht mehr verfügbar.');
        const caseIds = chosen === 'none' ? [] : [chosen];
        const entries = items.flatMap((item,index) => {
          if (!data.has('include-'+index)) return [];
          const title = (data.get('title-'+index) || '').trim();
          const date = data.get('date-'+index) || '';
          const time = data.get('time-'+index) || '';
          const endTime = data.get('endTime-'+index) || '';
          if (!title || !isDate(date) || (time && !isClock(time)) || (endTime && (!isClock(endTime) || !time || endTime <= time))) {
            throw userError('Prüfe Titel, Datum und Uhrzeit in allen ausgewählten Angaben.');
          }
          return [{title,date,time,endTime,kind:item.kind,status:'Offen',notes:decisionEvidence(item),caseIds,
            relatedIds:[row.id],intakeSource:'Kamera-Scan',intakeKey:'scan-entscheidung:'+row.id+':'+index}];
        });
        const current=await findRecord(row.id);
        if (epoch !== ctx.epoch()) return;
        if (!current || current.archived_at || current.revision!==row.revision || current.fields?.decisionState!=='Fällig')
          throw userError('Dieser Scan ist inzwischen geändert worden. Aktualisiere und öffne ihn erneut.');
        for (const entry of entries) {
          const prior=await findIntakeRecord(entry.intakeKey);
          if (epoch!==ctx.epoch()) return;
          if (prior && (prior.archived_at || !intakeReplayMatches(prior,entry))) throw userError(intakeReplayMessage(prior));
        }
        let savedCount=0, replayCount=0;
        for (const entry of entries) {
          if (epoch !== ctx.epoch()) return;
          const outcome=await saveIntakeRecordOutcome(entry);
          if (epoch !== ctx.epoch()) return;
          ctx.addRecord(outcome.record);
          if(outcome.created) savedCount++; else replayCount++;
        }
        const { pendingScan, ...prior } = row.fields;
        const stored = await saveRecord('Beweismittel',{...prior,caseIds,decisionState:'Erledigt'},row);
        if (epoch !== ctx.epoch()) return;
        ctx.addRecord(stored);
        closeDialog();
        ctx.notify(replayCount?'Scan geprüft. '+savedCount+' neu gespeichert, '+replayCount+' bereits vorhanden.':'Scan geprüft; die ausgewählten Angaben wurden übernommen.');
      } catch (error) {
        if (epoch === ctx.epoch() && form.isConnected) errorAt(form,error);
      } finally { if (form.isConnected) submit.disabled = false; }
    });
  }
  function click(action) {
    if ('decisionRefresh' in action) refresh();
    else if ('decisionMail' in action) ctx.reviewMailSuggestion(action.decisionMail);
    else if ('decisionScan' in action) reviewScan(action.decisionScan);
    else if ('decisionRecord' in action) ctx.openAssistantRecord(action.decisionRecord);
    else if ('decisionDay' in action) ctx.showCalendarDate(action.decisionDay);
    else return false;
    return true;
  }
  return { click, view, refresh, reset: () => { loading = false; incomplete = false; } };
}

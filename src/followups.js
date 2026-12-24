import { db, get, message, userError } from './backend.js';
import { openDialog } from './editor.js';
import { followupDraft, followupTiming } from './followup-model.js';
import { showDate, today } from './model.js';
import { button, empty, esc } from './ui.js';
import { panel } from './views.js';

const table = 'lifecase_followups';
const select = 'id,provider,document_label,sender_label,subject,evidence,received_at,due_on,status,match_received_at,match_evidence';

export function makeFollowups(ctx) {
  let rows = [], busy = false, error = '', fetched = 0, viewToken = 0;
  function reset() { rows = []; busy = false; error = ''; fetched = 0; viewToken++; }
  function draw() { if (['Übersicht','Entscheidungen','Tagesbrief','Erinnerungen'].includes(ctx.view())) ctx.render(); }
  async function load(force = false) {
    if (busy || (!force && Date.now() - fetched < 60000)) return;
    const token = viewToken, epoch = ctx.epoch();
    busy = true;
    draw();
    try {
      const next = get(await db.from(table).select(select).eq('status','open').order('due_on').order('id').limit(50));
      if (token !== viewToken || epoch !== ctx.epoch()) return;
      rows = next ?? [];
      error = ''; fetched = Date.now();
    } catch (ex) {
      if (token !== viewToken || epoch !== ctx.epoch()) return;
      error = ex.code === 'PGRST205' ? 'Die Zusagenübersicht ist noch nicht verfügbar.' : message(ex);
    } finally {
      if (token === viewToken && epoch === ctx.epoch()) { busy = false; draw(); }
    }
  }

  function view() {
    const day = today();
    const cards = rows.map(row => {
      const timing = followupTiming(row,day);
      const source = row.provider === 'google' ? 'Gmail' : 'Outlook';
      return '<article class="followup-card lc-review-card"><header class="lc-review-head"><div>' +
        '<p class="lc-eyebrow">' + esc(source + ' · Zusage') + '</p><h3>' + esc(row.document_label) +
        '</h3></div><span class="lc-review-status" data-tone="' + (timing === 'Offen' ? 'neutral' : 'warning') + '">' +
        esc(timing) + '</span></header><div class="lc-followup-meta"><strong>Bis ' + esc(showDate(row.due_on)) +
        '</strong><span>' + esc([row.sender_label,row.subject].filter(Boolean).join(' · ')) + '</span></div>' +
        '<details class="lc-source-expand"><summary>' + esc('Zusage · '+source) + '</summary><blockquote class="mail-content">' + esc(row.evidence) + '</blockquote></details>' +
        (row.match_received_at ? '<p class="lc-followup-arrival"><strong>Möglicher Eingang</strong><span>Prüfe den Anhang. Die Zusage bleibt offen.</span></p>' +
          '<details><summary>Textstelle aus der späteren Antwort</summary><blockquote class="mail-content">' + esc(row.match_evidence) + '</blockquote></details>' : '') +
        '<div class="actions lc-card-actions">' + button('Nachfrage entwerfen','followup-draft',row.id,'mail','primary') +
        button('Als erledigt markieren','followup-done',row.id,'check') +
        button('Nicht weiter verfolgen','followup-dismiss',row.id,'close') + '</div></article>';
    }).join('');
    return panel('Offene Zusagen','<div class="panel-body settings-content lc-followups">' +
      '<p>LifeCase erkennt klare Zusagen aus neuen Nachrichten, wenn die Mailprüfung aktiv ist. Nachrichten werden nicht versendet.</p>' +
      (error ? '<p class="banner" role="alert">' + esc(error) + '</p>' : '') +
      (cards || empty('mail',busy ? 'Zusagen werden geladen …' : 'Noch keine offenen Zusagen')) +
      '<div class="actions">' + button('Zusagen aktualisieren','followup-refresh','','refresh') +
      button('Mailprüfung','view','Terminprüfung','mail') + '</div></div>');
  }

  async function decide(row,status) {
    const epoch=ctx.epoch();
    const done=get(await db.from(table).update({status}).eq('id',row.id).eq('status','open').select('id').maybeSingle());
    if (epoch!==ctx.epoch()) return;
    if (!done) throw userError('Diese Zusage wurde bereits bearbeitet.');
    rows=rows.filter(item=>item.id!==row.id);
    ctx.notify(status==='done' ? 'Zusage als erledigt markiert.' : 'Zusage wird nicht weiter verfolgt.');
    draw();
  }

  function draft(row) {
    const text=followupDraft(row,showDate(row.due_on));
    const box=openDialog('Nachfrage entwerfen','<p class="hint">Nur Entwurf. LifeCase versendet keine Nachricht.</p>' +
      '<div class="form-grid"><label class="input-wrap wide">Betreff<input name="followupSubject" type="text" maxlength="250" value="' +
      esc(text.subject) + '"></label><label class="input-wrap wide">Nachricht<textarea name="followupBody" rows="7">' +
      esc(text.body) + '</textarea></label><p class="hint wide" role="status" data-followup-copy-state></p></div>',
      button('Schliessen','close') + button('Entwurf kopieren','copy-followup','','copy'),true);
    box.querySelector('[data-copy-followup]').addEventListener('click',async () => {
      const subject=box.querySelector('[name="followupSubject"]').value;
      const body=box.querySelector('[name="followupBody"]').value;
      const status=box.querySelector('[data-followup-copy-state]');
      try {
        await navigator.clipboard.writeText('Betreff: ' + subject + '\n\n' + body);
        status.textContent='Entwurf kopiert.';
      } catch {
        status.textContent='Kopiere den Text direkt aus dem Feld.';
        box.querySelector('[name="followupBody"]').select();
      }
    });
  }

  function click(action) {
    if ('followupRefresh' in action) { load(true); return true; }
    const key=['followupDraft','followupDone','followupDismiss'].find(k=>k in action);
    if (!key) return false;
    const row=rows.find(item=>item.id===action[key]);
    if (!row) return true;
    if (key==='followupDraft') draft(row);
    else decide(row,key==='followupDone'?'done':'dismissed').catch(ex=>ctx.notify(message(ex)));
    return true;
  }
  function summary() {
    const day=today();
    return { open:rows.length, due:rows.filter(row=>row.due_on===day).length,
      overdue:rows.filter(row=>row.due_on<day).length, possibleDelivery:rows.filter(row=>row.match_received_at).length,
      partial:rows.length===50 };
  }
  return { load, reset, view, click, summary };
}

import assert from 'node:assert/strict';
import test from 'node:test';
import { connectionsView, healthView, mailboxView, mailDetail } from '../src/connected-views.js';
import { today } from '../src/model.js';

test('connection cards label their status and preserve permission and navigation actions', () => {
  const connected = { connected:true, available:true, email:'demo@example.invalid' };
  const html = connectionsView({ accounts:{ microsoft:connected,google:{available:true},drive:{connected:true} } });
  assert.match(html,/Mail und Kalender/);
  assert.match(html,/Dokumente und Gesundheitsdaten/);
  assert.match(html,/demo@example\.invalid/);
  assert.match(html,/Berechtigungen und Konto/);
  assert.match(html,/data-connect-calendar-write="microsoft"/);
  assert.match(html,/data-connect-mail-drafts="microsoft"/);
  assert.match(html,/data-disconnect="microsoft"/);
  assert.match(html,/data-view="Google Drive"/);
  assert.match(html,/data-view="Gesundheitsdaten"/);
});

test('mail hierarchy retains actions and escapes private sender, subject, text and attachment names', () => {
  const row = { id:'fixture',subject:'<b>Unterlagen</b>',sender:'<i>Demo</i>',date:'2026-12-02T09:00:00Z',hasAttachments:true };
  const state = { accounts:{microsoft:{connected:true}}, mail:{provider:'microsoft',query:'<svg>',rows:[row],next:'page'} };
  const html = mailboxView(state);
  assert.match(html,/In Outlook suchen/);
  assert.match(html,/data-mail-open="fixture"/);
  assert.match(html,/data-mail-more/);
  assert.match(html,/Anhang vorhanden/);
  assert.match(html,/&lt;b&gt;Unterlagen&lt;\/b&gt;/);
  assert.match(html,/&lt;i&gt;Demo&lt;\/i&gt;/);
  assert.doesNotMatch(html,/<b>Unterlagen<\/b>|<i>Demo<\/i>/);
  const detail = mailDetail({...row,provider:'microsoft',text:'<script>alert(1)</script>',
    attachments:[{id:'a',name:'<em>PDF</em>',size:20}]},[]);
  assert.match(detail,/Im Dossier ablegen/);
  assert.match(detail,/name="attachments" value="a"/);
  assert.doesNotMatch(detail,/<(?:script|em)>/);
});

test('health keeps period and source controls and labels last value separately from coverage', () => {
  const state = {metric:'sleep',healthRange:'7',
    health:[{day:today(),metric:'sleep',source:'healthkit',source_name:'<Watch>',value:7.5}]};
  const html = healthView(state);
  assert.match(html,/Letzter Wert/);
  assert.match(html,/Tag mit Messwert/);
  assert.match(html,/Tageswerte anzeigen/);
  assert.match(html,/&lt;Watch&gt;/);
  assert.doesNotMatch(html,/<Watch>/);
  assert.match(html,/data-health-range/);
  assert.match(html,/data-health-import/);
  assert.match(html,/data-health-clear/);
  assert.match(healthView({...state,health:[]}),/Keine Werte in diesem Zeitraum/);
});

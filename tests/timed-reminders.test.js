import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { interpretTask, isReminderCommand } from '../src/calendar-assistant.js';
import { uniqueSwissInstant } from '../src/calendar-conflicts.js';
import { isReadOnlyQuestion } from '../src/assistant-context.js';
import { calendarEntries, reminderDue } from '../src/model.js';

const now = new Date('2026-12-24T10:30:00Z');
test('only a direct explicit, exact timed reminder gets the marker; ordinary tasks remain unchanged', () => {
  const direct = interpretTask('Erinnere mich morgen um 15:30, Formular abgeben', now);
  assert.equal(direct.status, 'ready');
  assert.deepEqual(direct.fields, { title:'Formular abgeben',kind:'Aufgabe', date:'2026-12-25',time:'15:30',reminderDays:'0',status:'Offen',timedReminderRequested:true });
  assert.equal(interpretTask('Bitte erinnere mich morgen um 08:00, Formular abgeben', now).fields.timedReminderRequested,true);
  assert.equal(interpretTask('Aufgabe: Morgen um 15:30 Formular abgeben', now).fields.timedReminderRequested,undefined);
  assert.equal(interpretTask('Bis morgen um 15:30 Formular abgeben', now).fields.timedReminderRequested,undefined);
  assert.equal(interpretTask('Erinnere mich morgen an das Formular', now).fields.timedReminderRequested,undefined);
  assert.equal(isReminderCommand('Kannst du prüfen, ob ich mich erinnern muss?'), false);
  assert.equal(isReadOnlyQuestion('Erinnere mich, ob ich morgen um 15:30 einen Termin habe?'),true);
});
test('timed reminder does not guess past, approximate, range or DST-ambiguous times', () => {
  assert.equal(interpretTask('Erinnere mich heute um 10:00 Formular abgeben', now).status,'past_reminder_time');
  assert.equal(interpretTask('Erinnere mich morgen gegen 15:30 Formular abgeben', now).status,'ambiguous_reminder_time');
  assert.equal(interpretTask('Erinnere mich morgen von 15:00 bis 16:00 Formular abgeben', now).status,'ambiguous');
  assert.equal(uniqueSwissInstant('2027-03-28','02:30'),null);
  assert.equal(uniqueSwissInstant('2027-10-31','02:30'),null);
  assert.equal(uniqueSwissInstant('2026-12-25','15:30'),Date.parse('2026-12-25T14:30:00Z'));
  assert.equal(interpretTask('Erinnere mich am 28.03.2027 um 02:30 Formular abgeben',now).status,'ambiguous_reminder_time');
});
test('explicit timed reminder is locally due at its clock time, remains overdue until done, other tasks stay date-based', () => {
  const base={id:'test',section:'Kalender',archived_at:null,fields:{title:'Test',date:'2026-12-25',time:'15:30',kind:'Aufgabe',status:'Offen',reminderDays:'0'}};
  const marked=calendarEntries([{...base,fields:{...base.fields,timedReminderRequested:true}}])[0];
  assert.equal(reminderDue(marked,'2026-12-25',new Date('2026-12-25T14:29:00Z')),false);
  assert.equal(reminderDue(marked,'2026-12-25',new Date('2026-12-25T14:30:00Z')),true);
  assert.equal(reminderDue(marked,'2026-12-26',new Date('2026-12-26T08:00:00Z')),true);
  assert.equal(reminderDue({...marked,state:'Erledigt'},'2026-12-26'),false);
  assert.equal(reminderDue(calendarEntries([base])[0],'2026-12-25',new Date('2026-12-25T08:00:00Z')),true);
});
test('service worker uses generic lock-screen notification, opaque stable tag and existing reminders navigation', async () => {
  const listeners={}, calls=[], messages=[];
  const source=readFileSync(new URL('../public/sw.js',import.meta.url),'utf8').replace('__LIFECASE_FILES__','[]');
  const fake={ location:{href:'https://joelism.github.io/LifeCase/sw.js'}, addEventListener:(k,fn)=>listeners[k]=fn,
    registration:{showNotification:async (title,options)=>calls.push({title,options})},
    clients:{ matchAll:async()=>[{url:'https://joelism.github.io/LifeCase/',focus:async()=>{},postMessage:value=>messages.push(value.type)}] } };
  runInNewContext(source,{self:fake,URL});
  const payload={kind:'timed-reminder',notificationId:'01234567-89ab-4cde-8f01-23456789abcd',title:'SECRET',body:'SECRET'};
  for(const message of [payload,payload,{kind:'timed-reminder',notificationId:'wrong'},{kind:'briefing'},{kind:'expiry'}]){
    let work;
    listeners.push({data:{json:()=>message},waitUntil:value=>work=value});
    await work;
  }
  assert.equal(calls.length,4);
  assert.equal(calls[0].title,'LifeCase · Erinnerung');
  assert.equal(calls[0].options.tag,calls[1].options.tag);
  assert.equal(calls[0].options.renotify,false);
  assert.doesNotMatch(JSON.stringify(calls), /SECRET/);
  assert.equal(calls[2].options.tag,'lifecase-daily-briefing');
  assert.equal(calls[3].options.tag,'lifecase-document-expiry');
  let work;
  listeners.notificationclick({notification:{tag:calls[0].options.tag,close(){}},waitUntil:value=>work=value});
  await work;
  assert.deepEqual(messages,['open-reminders']);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { automaticMailAppointments,recentMailAppointments } from '../src/decision-inbox-model.js';
import { briefingCalendarIncomplete, briefingSnapshot, homeBriefing, makeDailyBriefing } from '../src/daily-briefing.js';

const row = (id, fields, section = 'Kalender', archived_at = null) => ({ id, section, archived_at,
  fields: { title: id, status: 'Offen', kind: 'Termin', ...fields } });
// 12:30 local, Switzerland winter. Synthetic records only.
const now = new Date('2026-12-24T11:30:00Z');
const day = '2026-12-24', tomorrow = '2026-12-25';

test('daily overview has exact next appointment, real afternoon work segment and earliest tomorrow, no invented times', () => {
  const rows = [
    row('past', {date:day,time:'09:00'}),
    row('past-ended', {date:day,time:'10:00',endTime:'11:00'}),
    row('untimed', {date:day,time:''}),
    row('open-at-15', {date:day,time:'15:00',endTime:'15:30'}),
    row('cancelled', {date:day,time:'13:30',status:'Abgesagt'}),
    row('closed', {date:day,time:'13:00',status:'Erledigt'}),
    row('archive', {date:day,time:'12:45'}, 'Kalender', '2026-12-23'),
    row('shift-am', {kind:'Schicht',title:'Testbetrieb',date:day,time:'08:00',endTime:'12:00'}),
    row('shift-pm', {kind:'Schicht',title:'Testbetrieb',date:day,time:'13:00',endTime:'17:00'}),
    row('pause', {kind:'Pause',date:day,time:'12:00',endTime:'13:00'}),
    row('tm-untimed', {date:tomorrow}),
    row('tm-shift', {date:tomorrow,time:'07:30',endTime:'11:30',kind:'Schicht'}),
    row('tm-later', {date:tomorrow,time:'14:00'}),
  ];
  const event = { provider:'microsoft', id:'event-one', title:'OUTLOOK EXAMPLE', date:day, time:'14:00', endTime:'14:30', timeEndDate:day };
  const pause = { ...event, id:'external-pause', time:'13:45', endTime:'13:55',lifeCasePause:true };
  const allDay = { ...event,id:'holiday',time:'',endTime:'',allDay:true };
  const snapshot = briefingSnapshot(rows,[event,pause,allDay],1,now);
  assert.equal(snapshot.local.todayAppointment.title, 'OUTLOOK EXAMPLE');
  assert.equal(snapshot.local.todayAppointment.label, '14:00–14:30 Uhr');
  assert.deepEqual(snapshot.local.todayAppointment.target,['external-open','microsoft|event-one|2026-12-24']);
  assert.deepEqual(snapshot.local.todayWork.target, ['open','shift-pm']);
  assert.equal(snapshot.local.todayWork.label,'13:00–17:00 Uhr');
  assert.equal(snapshot.local.tomorrowFirst.title,'tm-shift');
  assert.equal(snapshot.local.tomorrowFirst.label,'07:30–11:30 Uhr');
  assert.equal(snapshot.facts.days[1].shifts,1);
  assert.doesNotMatch(JSON.stringify(snapshot.facts), /event-one|OUTLOOK EXAMPLE|Testbetrieb|tm-shift|shift-pm/);
  const full = makeDailyBriefing({}).view(snapshot);
  assert.match(full,/data-external-open="microsoft\|event-one\|2026-12-24"/);
  assert.match(full,/data-open="shift-pm"/);
  assert.match(full,/data-view="Entscheidungen"/);
  const home = homeBriefing(snapshot);
  assert.match(home,/Nächster Termin: 14:00–14:30 Uhr · OUTLOOK EXAMPLE/);
  assert.doesNotMatch(home,/data-external-open|data-open=/); // whole home card is one tap target
});

test('known ongoing intervals and overnight work are shown; elapsed unknown durations and end boundary excluded', () => {
  const snapshot = briefingSnapshot([
    row('overnight', {kind:'Schicht',date:'2026-12-23',time:'22:00',endDate:day,endTime:'14:00'}),
    row('finished-at-boundary',{date:day,time:'11:30',endTime:'12:30'}),
    row('unknown-duration',{date:day,time:'12:29'}),
    row('ongoing',{date:day,time:'12:00',endTime:'12:45'}),
    row('later',{date:day,time:'13:00'}),
  ],[],0,now);
  assert.equal(snapshot.local.todayAppointment.title,'ongoing');
  assert.equal(snapshot.local.todayAppointment.label,'Geplant bis 12:45 Uhr');
  assert.equal(snapshot.local.todayWork.title,'overnight');
  assert.equal(snapshot.local.todayWork.label,'Geplant bis 14:00 Uhr');
  const untimed = briefingSnapshot([row('unknown',{date:day}),row('past',{date:day,time:'12:29'})],[],0,now);
  assert.equal(untimed.local.todayAppointment.label,'Uhrzeit offen');
  assert.equal(untimed.local.todayAppointment.rank,2);
});

test('priority list keeps overdue and today separate, preserves explicit due date and respects disabled or archived document alerts', () => {
  const snapshot = briefingSnapshot([
    row('late', {kind:'Aufgabe',date:'2026-12-21'}),
    row('due', {kind:'Frist',date:day,time:'15:00'}),
    row('new-inbox', {kind:'Aufgabe',date:''}),
    row('future', {kind:'Aufgabe',date:'2026-12-29'}),
    row('done', {kind:'Aufgabe',date:'2026-12-21',status:'Erledigt'}),
    row('gone', {kind:'Aufgabe',date:'2026-12-21'}, 'Kalender', '2026-12-22'),
    row('expired-a', {validUntil:'2026-12-20'}, 'Rezepte'),
    row('soon', {validUntil:'2026-12-27'}, 'Arztzeugnisse'),
    row('today-document', {validUntil:day}, 'Arztzeugnisse'),
    row('quiet', {validUntil:day,expiryReminder:'off'}, 'Rezepte'),
    row('archived-doc', {validUntil:day}, 'Rezepte', '2026-12-23'),
    row('too-far', {validUntil:'2027-01-10'},'Rezepte'),
    row('malformed', {validUntil:'xyz'},'Rezepte'),
  ], [], 2, now);
  const local = snapshot.local;
  assert.deepEqual(local.overdue.map(x=>x.title),['late']);
  assert.equal(local.overdueCount,1);
  assert.deepEqual(local.due.map(x=>x.label),['Heute fällig · 15:00 Uhr']);
  assert.equal(local.undatedCount,1);
  assert.deepEqual(local.documents.map(x=>x.title), ['expired-a','today-document','soon']);
  assert.equal(local.expiredCount,1);
  assert.equal(local.expiringCount,2);
  assert.equal(snapshot.facts.expiring,2);
  assert.doesNotMatch(JSON.stringify(snapshot.facts), /expired-a|today-document|new-inbox|quiet|late"/);
  const home = homeBriefing(snapshot);
  assert.match(home,/1 abgelaufenes Dokument/);
  assert.match(home,/2 Dokumente laufen bald ab/);
  assert.match(home,/1 Aufgabe ohne Datum/);
  assert.match(home,/Priorität: Überfällig/);
  const full = makeDailyBriefing({}).view(snapshot);
  assert.match(full,/data-open="late"/);
  assert.match(full,/data-open="due"/);
  assert.match(full,/data-open="expired-a"/);
  assert.match(full,/Daten|Datum/);
  assert.doesNotMatch(full,/data-open="(quiet|done|gone|archived-doc|malformed)"/);
});

test('Zurich date boundary, partial external calendar state and escaped titles', () => {
  const midnight = new Date('2026-12-23T23:30:00Z');
  const snapshot = briefingSnapshot([row('evil',{title:'<img onerror=bad()>',date:day,time:'08:15'})],[],0,midnight);
  assert.equal(snapshot.facts.day,day);
  assert.match(homeBriefing(snapshot), /&lt;img onerror=bad\(\)&gt;/);
  assert.doesNotMatch(homeBriefing(snapshot), /<img onerror/);
  const complete = {accounts:{microsoft:{connected:true}},eventsLoaded:true,calendarLoading:false,
    calendarErrors:[],eventsKey:day+'|'+tomorrow+'|microsoft'};
  const check = connected => briefingCalendarIncomplete({connected,lastSync:1,error:'',now:midnight});
  assert.equal(check(complete),false);
  assert.equal(check({...complete,eventsKey:day+'|'+day+'|microsoft'}),true);
  assert.equal(check({...complete,eventsLoaded:false}),true);
  assert.equal(check({...complete,calendarLoading:true}),true);
  assert.equal(check({...complete,calendarErrors:['failed']}),true);
  assert.equal(check({...complete,accounts:null}),true);
  assert.equal(check({accounts:{}}),false);
  const empty = briefingSnapshot([],[],0,midnight);
  assert.match(homeBriefing(empty,true),/Noch keine Einträge geladen/);
  const full = makeDailyBriefing({}).view(empty,true);
  assert.match(full,/nur bekannte Einträge/);
  assert.doesNotMatch(full,/Keine datierten Einträge/);
});

test('explicit nonblocking Outlook entries remain calendar context but do not become the next obligation or preparation target', () => {
  const fixed=new Date('2026-12-24T08:00:00Z');
  const rows=[row('actual appointment',{date:day,time:'16:00',endTime:'16:30'})];
  const free={provider:'microsoft',id:'free-note',title:'Unverbindliche Notiz',date:day,endDate:day,time:'11:00',endTime:'11:30',timeEndDate:day,busy:false};
  const snapshot=briefingSnapshot(rows,[free],0,fixed);
  assert.equal(snapshot.local.todayAppointment.title,'actual appointment');
  assert.equal(snapshot.facts.days[0].appointments,1);
  assert.deepEqual(snapshot.options.prepare?.slice(0,3),['Termin vorbereiten','planner-prepare','actual appointment']);
  assert.doesNotMatch(homeBriefing(snapshot),/Unverbindliche Notiz/);
  const freeOnly=briefingSnapshot([],[free],0,fixed);
  assert.equal(freeOnly.local.todayAppointment,null);
  assert.equal(freeOnly.facts.days[0].appointments,0);
  assert.equal(freeOnly.options.prepare,undefined);
});

test('recent automatic mail appointments are locally reported, manual accepted proposals and previous-day-old records are not mislabelled',()=>{
  const key=(hash)=>'mail:microsoft:'+hash.repeat(64)+':2027-02-25:14:00';
  const mail=(id,hash,created)=>({...row(id,{date:'2027-02-25',time:'14:00',intakeSource:'microsoft',intakeKey:key(hash)}),created_at:created});
  const auto=mail('AUTO DEMO','a','2026-12-23T20:00:00Z'),manual=mail('MANUAL DEMO','b','2026-12-24T09:00:00Z');
  const older=mail('OLD DEMO','c','2026-12-23T09:00:00Z');
  const records=[auto,manual,older,row('ordinary',{date:day,time:'15:00'})];
  assert.deepEqual(recentMailAppointments(records,now).map(x=>x.id),[manual.id,auto.id]);
  assert.deepEqual(automaticMailAppointments(records,null,now),[]);
  const matches=automaticMailAppointments(records,new Set([manual.fields.intakeKey]),now);
  assert.deepEqual(matches.map(x=>x.id),[auto.id]);
  const snap=briefingSnapshot(records,[],1,now,matches);
  assert.match(homeBriefing(snap),/1 Termin automatisch eingetragen: AUTO DEMO/);
  const full=makeDailyBriefing({}).view(snap);
  assert.match(full,/Automatisch eingetragen \(letzte 24 Std.\)/);
  assert.match(full,/data-open="AUTO DEMO"/);
  assert.doesNotMatch(full,/MANUAL DEMO|OLD DEMO/);
  assert.doesNotMatch(JSON.stringify(snap.facts),/AUTO DEMO|MANUAL DEMO|mail:microsoft/);
});

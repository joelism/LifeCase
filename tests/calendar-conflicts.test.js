import test from 'node:test';
import assert from 'node:assert/strict';
import { calendarDate, calendarDayEntries, calendarInterval, calendarOverlap, calendarSpacing } from '../src/calendar-conflicts.js';
import { markCalendarSpacing } from '../src/calendar-assistant.js';
import { displayedAgenda, expandEvents } from '../src/connected-model.js';
import { agendaOverlap, pendingAgenda } from '../src/assistant-agenda.js';
import { weekPlan } from '../src/planning.js';
import { groupWorkdays } from '../src/workday.js';

const date = '2027-01-13';
const item = (time, endTime, other={}) => ({date,time,endTime,state:'Offen',kind:'Termin',...other});
const row = (id,time,endTime,kind='Termin',more={}) => ({id,section:'Kalender',fields:{title:kind==='Schicht'?'Arbeitsplan':id,date,time,endTime,kind,...more}});
test('deliberately adjacent shift segments and explicit pauses do not have false conflicts', () => {
  const entries = displayedAgenda([
    row('morning','10:30','12:00','Schicht'),
    row('pause','12:00','13:00','Pause'),
    row('afternoon','13:00','17:00','Schicht'),
  ]);
  assert.deepEqual(entries.map(x=>x.spacing),['','','']);
  assert.equal(calendarSpacing(item('12:00','13:00',{kind:'Pause'}),item('13:05','17:00',{kind:'Schicht'})), '');
  assert.equal(calendarSpacing(item('12:00','13:00',{kind:'Pause'}),item('12:30','14:00',{kind:'Termin'})), 'Überschneidung');
});
test('an appointment inside working time overlaps; one in split lunch gap does not', () => {
  const entries = displayedAgenda([
    row('morning','10:30','12:00','Schicht'),
    row('afternoon','13:00','17:00','Schicht'),
    row('lunch-meeting','12:20','12:40'),
    row('work-meeting','15:00','15:30'),
  ]);
  assert.equal(entries.find(x=>x.row.id==='lunch-meeting').spacing,'');
  assert.equal(entries.find(x=>x.row.id==='work-meeting').spacing,'Überschneidung');
  const grouped=groupWorkdays(entries);
  assert.equal(grouped.find(x=>x.row.id==='morning').spacing,'Überschneidung');
  assert.deepEqual(grouped.find(x=>x.row.id==='morning').lunch,{time:'12:00',endTime:'13:00'});
});
test('external free events remain visible without blocking; explicitly identified lunch is a pause', () => {
  const external=[
    {id:'free',provider:'google',title:'Optional',date,time:'14:00',endTime:'15:00',timeEndDate:date,busy:false},
    {id:'pause',provider:'microsoft',title:'Mittagspause',date,time:'12:00',endTime:'13:00',timeEndDate:date,busy:true,lifeCasePause:true},
  ];
  const agenda=displayedAgenda([row('appointment','14:15','14:30')],external);
  assert.equal(agenda.length,3);
  assert.equal(agenda.find(x=>x.external?.id==='pause').kind,'Pause');
  assert.deepEqual(agenda.map(x=>x.spacing),['','','']);
  assert.equal(agendaOverlap({date,time:'14:20'}, agenda.filter(x=>x.external)),false);
  assert.equal(agendaOverlap({date,time:'12:30'}, agenda.filter(x=>x.external)),true);
});
test('overnight conflicts are checked across dates, including external day expansions, with no phantom midnight duplicate', () => {
  const night=item('22:00','04:00',{endDate:'2027-01-14',kind:'Schicht'});
  assert.equal(calendarOverlap(night,item('03:00','',{date:'2027-01-14'})),true);
  assert.equal(calendarOverlap(night,item('04:00','',{date:'2027-01-14'})),false);
  assert.equal(calendarSpacing(night,item('04:00','',{date:'2027-01-14'})),'');
  assert.equal(agendaOverlap({date:'2027-01-14',time:'03:00'},[night]),true);
  const event={id:'night',provider:'google',title:'Nacht',date,time:'22:00',endTime:'04:00',timeEndDate:'2027-01-14',endDate:'2027-01-14'};
  const agenda=displayedAgenda([],expandEvents([event],date,'2027-01-14'));
  assert.equal(agenda.length,2);
  assert.deepEqual(agenda.map(x=>x.spacing),['','']);
  assert.equal(agendaOverlap({date:'2027-01-14',time:'03:00'},[agenda[1]]),true);
  assert.equal(agendaOverlap({date:'2027-01-14',time:'04:00'},[agenda[1]]),false);
  const [proposal]=pendingAgenda([{id:'night',details:{title:'Termin Nacht',date,time:'22:00',endTime:'04:00',endDate:'2027-01-14'}}],date);
  assert.equal(proposal.endDate,'2027-01-14'); assert.equal(proposal.endTime,'04:00');
});
test('Swiss DST gaps and repeated hours do not fabricate definite intersections', () => {
  const spring='2027-03-28', autumn='2027-10-31';
  assert.equal(calendarSpacing(item('01:20','01:55',{date:spring}),item('03:05','03:30',{date:spring})),'Knapp');
  assert.equal(calendarInterval(item('02:30','',{date:spring})),null);
  assert.equal(calendarOverlap(item('02:15','02:45',{date:autumn}),item('02:30','',{date:autumn})),false);
  assert.equal(calendarOverlap(item('01:30','03:30',{date:autumn}),item('02:30','',{date:autumn})),true);
  const i = calendarInterval(item('22:00','04:00',{date:'2027-03-27',endDate:spring}));
  assert.equal(i.possibilities[0].end-i.possibilities[0].start,5*60);
  const j = calendarInterval(item('22:00','04:00',{date:'2027-10-30',endDate:autumn}));
  assert.equal(j.possibilities[0].end-j.possibilities[0].start,7*60);
});
test('missing or invalid times never imply a duration; cancelled and non-calendar items do not block', () => {
  assert.equal(calendarInterval(item('09:00','',{date:'2027-02-31'})),null);
  assert.equal(calendarDate('2027-02-31'),false);
  assert.equal(calendarOverlap(item('09:00',''),item('09:10','')),false);
  assert.equal(calendarOverlap(item('09:00',''),item('09:00','')),true);
  assert.equal(calendarOverlap(item('09:00','10:00',{state:'Abgesagt'}),item('09:10','')),false);
  assert.equal(calendarOverlap(item('09:00','10:00',{kind:'Aufgabe'}),item('09:10','')),false);
  assert.equal(calendarOverlap(item('09:00','10:00'),item('10:00','')),false);
  assert.equal(markCalendarSpacing([item('09:00','10:00'),item('09:10','',{busy:false})])[0].spacing,'');
});

test('week and day selection identify overnight continuations without duplicate counts or fake starts', () => {
  const local=row('night shift','22:00','04:00','Schicht',{endDate:'2027-01-14'});
  const external=expandEvents([{id:'event',provider:'google',title:'Nacht',date,time:'22:00',
    endTime:'04:00',timeEndDate:'2027-01-14',endDate:'2027-01-14'}],date,'2027-01-14');
  const all=displayedAgenda([local],external);
  const selected=calendarDayEntries(all,'2027-01-14');
  assert.equal(selected.length,2);
  assert.deepEqual(selected[0].continuation,{fromDate:date,fromTime:'22:00',until:'04:00'});
  assert.equal(selected.find(x=>x.external).external.date,'2027-01-14');
  const week=weekPlan([local],external,date,date);
  assert.equal(week.shiftCount,1); assert.equal(week.appointments,1);
  assert.equal(week.days[0].entries.length,2);
  assert.equal(week.days[1].entries.length,2);
  const next=weekPlan([local],external,'2027-01-14','2027-01-14');
  assert.equal(next.shiftCount,1); assert.equal(next.days[0].entries.find(x=>x.row).date,date);
  const midnight=row('midnight','22:00','00:00','Schicht',{endDate:'2027-01-14'});
  assert.equal(calendarDayEntries(displayedAgenda([midnight],[]),'2027-01-14').length,0);
});

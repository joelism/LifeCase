import test from 'node:test';
import assert from 'node:assert/strict';
import { calendarAccountIdentity, calendarRefreshMs, calendarRefreshNeeded, dashboardCalendarEvent } from '../src/calendar-refresh.js';

const stable={key:'day|microsoft',currentKey:'day|microsoft',loaded:true,checkedAt:1000000,attemptedAt:999000,errors:[]};
test('a finished calendar range refreshes after its TTL, not on every periodic local sync',()=>{
  assert.equal(calendarRefreshNeeded({...stable,now:stable.checkedAt+60_000}),false);
  assert.equal(calendarRefreshNeeded({...stable,now:stable.checkedAt+299999}),false);
  assert.equal(calendarRefreshNeeded({...stable,now:stable.checkedAt+calendarRefreshMs.normal}),true);
  assert.equal(calendarRefreshNeeded({...stable,now:stable.checkedAt+calendarRefreshMs.foreground,maxAge:calendarRefreshMs.foreground}),true);
  assert.equal(calendarRefreshNeeded({...stable,key:'other',now:stable.checkedAt+1}),true);
  assert.equal(calendarRefreshNeeded({...stable,force:true,now:stable.checkedAt+1}),true);
  assert.equal(calendarRefreshNeeded({...stable,maxAge:0,now:stable.checkedAt+10_000}),false);
});
test('a failed or incomplete range retries after a bounded cooldown even if its last successful data was retained',()=>{
  const failed={...stable,errors:['Outlook unavailable'],attemptedAt:1010000};
  assert.equal(calendarRefreshNeeded({...failed,now:1011000}),false);
  assert.equal(calendarRefreshNeeded({...failed,now:1130000}),true);
  assert.equal(calendarRefreshNeeded({...stable,loaded:false,attemptedAt:1010000,now:1011000}),false);
  assert.equal(calendarRefreshNeeded({...stable,loaded:false,attemptedAt:0,now:1011000}),true);
});
test('calendar cache identity changes on account swap, not merely incremental permission upgrades',()=>{
  const old={microsoft:{connected:true,accountRef:'first',calendarWrite:false},google:{connected:false}};
  assert.deepEqual(calendarAccountIdentity(old,['microsoft','google']),
    calendarAccountIdentity({...old,microsoft:{...old.microsoft,calendarWrite:true}},['microsoft','google']));
  assert.notDeepEqual(calendarAccountIdentity(old,['microsoft','google']),
    calendarAccountIdentity({...old,microsoft:{connected:true,accountRef:'second'}},['microsoft','google']));
});

test('dashboard continuation retains the previous-day source clock instead of inventing a midnight start',()=>{
  const event={provider:'microsoft',id:'overnight',date:'2026-12-23',time:'22:00',endTime:'04:00',timeEndDate:'2026-12-24'};
  const shown=dashboardCalendarEvent(event,'2026-12-24');
  assert.equal(shown.date,'2026-12-24'); assert.equal(shown.time,'');
  assert.equal(shown.originalDate,'2026-12-23'); assert.equal(shown.originalTime,'22:00');
  assert.equal(shown.id,event.id);
  assert.equal(dashboardCalendarEvent(event,'2026-12-23'),event);
});

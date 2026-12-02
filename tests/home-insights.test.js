import test from 'node:test';
import assert from 'node:assert/strict';
import { homeTomorrowInsight } from '../src/home-insights.js';
import { isSleepPlanningTime, planSleep, sleepDefaults, sleepMorningDate } from '../src/sleep-plan.js';
import { renderSleepPlan } from '../src/sleep-views.js';

const now = new Date('2026-12-02T21:29:00Z'); // 22:29 in Switzerland.
const date = '2026-12-03';
const shift = (id, time, endTime, fields = {}, record = {}) => ({ id, section: 'Kalender', fields: {
  date, title: 'Migros', location: 'Aarau', kind: 'Schicht', status: 'Offen', time, endTime, ...fields,
}, ...record });

test('combines planned shift segments with a lunch break, not an appointment title', () => {
  const result = homeTomorrowInsight([
    shift('beginning', '08:00', '12:00'), shift('end', '13:00', '18:00'),
    shift('fake', '07:00', '09:00', { title:'Schicht Migros', kind:'Termin' }),
    shift('cancelled', '06:00', '09:00', { status:'Abgesagt' }),
    shift('archived', '06:00', '09:00', {}, { archived_at: '2026-12-01' }),
  ], {now});
  assert.equal(result.status, 'work');
  assert.equal(result.date, date);
  assert.deepEqual(result.shifts, [{ id:'beginning', title:'Migros', location:'Aarau', time:'08:00', endTime:'18:00',
    startsEarlier:false, endsLater:false, lunch:{time:'12:00',endTime:'13:00'} }]);
});

test('does not infer free from a missing shift or hide a known shift during sync', () => {
  const ordinary = shift('ordinary', '09:00', '10:00', {kind:'Termin'});
  assert.equal(homeTomorrowInsight([ordinary], {now}).status, 'no-work');
  assert.equal(homeTomorrowInsight([ordinary], {now,calendarIncomplete:true}).status, 'incomplete');
  const known = homeTomorrowInsight([shift('known', '', '')], {now,calendarIncomplete:true});
  assert.equal(known.status, 'work');
  assert.equal(known.calendarIncomplete, true);
  assert.equal(known.shifts[0].time, '');
});

test('overnight work reaches tomorrow but does not start tomorrow', () => {
  const item = shift('overnight', '22:00', '04:00', {date:'2026-12-02',endDate:date});
  const result = homeTomorrowInsight([item], { now });
  assert.deepEqual(result.shifts.map(s=>[s.time,s.endTime,s.startsEarlier]), [['','04:00',true]]);
});

test('at 22:29 Zurich, compact Home plan distinguishes a missing answer from an explicit free morning', () => {
  assert.equal(isSleepPlanningTime(now), true);
  assert.equal(sleepMorningDate(now), date);
  const settings = { ...sleepDefaults, earliestBed:'22:00', latestBed:'23:29' };
  const view = (answer, calendarIncomplete = false) => renderSleepPlan({
    plan:planSleep([],settings,now,answer), settings,now,calendarIncomplete,
  }, [], {compact:true});
  assert.match(view(null,true), /Wann möchtest du aufstehen\?/);
  assert.match(view(null,true), /Kalenderdaten noch nicht vollständig/);
  assert.match(view({date,wake:''}), /Keine feste Aufstehzeit/);
  assert.match(view({date,wake:'06:29'}), /Schlafenszeit 22:29 Uhr/);
  assert.match(view({date,wake:'06:29'}), /Aufstehen am .*06:29 Uhr/);
  assert.doesNotMatch(view({date,wake:'06:29'}), /Letzte 7 Tage|Schlafziel|Schlafwerte/);
});

test('chat detects an explicit work shift without treating a discussion about work as a shift', async () => {
  const { interpretWorkShift } = await import('../src/calendar-assistant.js');
  const now = new Date('2026-12-02T21:29:00Z');
  const result = interpretWorkShift('Morgen arbeite ich von 10:30 bis 18:00.', now);
  assert.deepEqual(result, { status:'ready', fields:{title:'Arbeitsschicht',kind:'Schicht',date:'2026-12-03',time:'10:30',endTime:'18:00'} });
  assert.equal(interpretWorkShift('Morgen habe ich ein Gespräch wegen meiner Schicht um 15 Uhr.', now),null);
  assert.equal(interpretWorkShift('Wann arbeite ich morgen?', now),null);
  assert.equal(interpretWorkShift('Ich arbeite morgen nicht.', now),null);
  assert.equal(interpretWorkShift('Morgen arbeite ich von 10:30 bis 18:00 oder 19:00.', now).status,'clarify');
});

test('a shift asks only for the end, without claiming ambiguous or explicitly labelled times', async () => {
  const { interpretWorkShift, readWorkShiftEnd } = await import('../src/calendar-assistant.js');
  const now = new Date('2026-12-02T21:29:00Z');
  const partial = interpretWorkShift('Morgen arbeite ich ab 10:30.',now);
  assert.equal(partial.status,'missing_end');
  assert.equal(partial.fields.date,'2026-12-03');
  for (const reply of ['Bis 18:00.', '18:00', '18 Uhr', 'bis 18']) {
    assert.deepEqual(readWorkShiftEnd(reply,partial.fields,now),{status:'ready',fields:{...partial.fields,endTime:'18:00'}});
  }
  for (const reply of ['Mailtermin: 18:00','Ich stehe um 18:00 auf']) {
    assert.equal(readWorkShiftEnd(reply,partial.fields,now),null);
  }
  assert.equal(readWorkShiftEnd('18:00 oder 19:00',partial.fields,now).status,'ambiguous');
  assert.equal(readWorkShiftEnd('08:00',partial.fields,now).status,'too_early');
  assert.equal(readWorkShiftEnd('18:00',partial.fields,new Date('2026-12-04T10:00:00Z')).status,'expired');
});

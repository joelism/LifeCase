import { calendarEntries, nameOf, sectionOf, shiftDate, today, value } from './model.js';
import { groupWorkdays } from './workday.js';

const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export function homeTomorrowInsight(records, { now = new Date(), calendarIncomplete = false } = {}) {
  const date = shiftDate(today(now), 1);
  const isShift = item => item.kind === 'Schicht' && item.state === 'Offen' && sectionOf(item.row) === 'Kalender';
  const shifts = groupWorkdays(calendarEntries(records)).filter(item => isShift(item) &&
    (item.date === date || (item.date < date && item.endDate >= date))).map(item => ({
    id: item.row.id, title: nameOf(item.row), location: value(item.row, 'location'),
    time: item.date === date && clock.test(item.time) ? item.time : '',
    endTime: (item.endDate || item.date) === date && clock.test(item.endTime) ? item.endTime : '',
    startsEarlier: item.date < date, endsLater: Boolean(item.endDate && item.endDate > date),
    lunch: item.lunch || null,
  }));
  return { date, shifts, calendarIncomplete, status: shifts.length ? 'work' : calendarIncomplete ? 'incomplete' : 'no-work' };
}

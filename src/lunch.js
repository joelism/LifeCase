import { CH_ZONE, shiftDate, today, value } from './model.js';
import { readDates } from '../supabase/functions/lifecase-connect/appointment-intake.js';

const duringLunch = { start: 12 * 60, end: 14 * 60 };
const busyKinds = new Set(['Termin', 'Gespräch', 'Arztbesuch', 'Pause']);
const clock = /^([01]\d|2[0-3]):[0-5]\d$/;
const localTime = new Intl.DateTimeFormat('sv-SE', { timeZone: CH_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const uid = item => item.external ? item.external.provider + '|' + item.external.id : item.row?.id;
const mins = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const timeOf = minute => String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
const roundUp = minute => Math.ceil(minute / 5) * 5;
const valid = time => typeof time === 'string' && clock.test(time);

function span(item, day, includeUntimed = true) {
  const first = item.external?.originalDate ?? item.date;
  const last = item.endDate || item.external?.endDate || item.date;
  if (day < first || day > last) return null;
  if (item.external?.allDay || (!valid(item.time) && first === item.date)) {
    return includeUntimed ? { start: 0, end: 1440 } : null;
  }
  const start = first < day ? 0 : mins(item.time);
  const end = last > day ? 1440 : valid(item.endTime) && (first < day || mins(item.endTime) > start) ? mins(item.endTime) : start + 30;
  return { start, end };
}

function availability(entries, day, now) {
  const active = entries.filter(item => item.state === 'Offen' && item.external?.busy !== false && uid(item));
  const byEntry = new Map();
  for (const item of active) if (!byEntry.has(uid(item)) || valid(item.time)) byEntry.set(uid(item), item);
  const unique = [...byEntry.values()];
  const shifts = unique.filter(item => item.kind === 'Schicht').map(item => span(item, day, false)).filter(Boolean);
  const pauses = unique.filter(item => item.kind === 'Pause' || (item.external?.lifeCasePause === true))
    .map(item => span(item, day)).filter(item => item && item.start < duringLunch.end && item.end > duringLunch.start);
  const blocks = unique.filter(item => busyKinds.has(item.kind)).map(item => span(item, day)).filter(Boolean)
    .sort((a,b) => a.start - b.start);
  const current = today(now);
  const floor = day === current ? roundUp(mins(localTime.format(now)) + 1) : duringLunch.start;
  const windows = (shifts.length ? shifts : [duringLunch]).map(item => ({
    start: Math.max(floor, duringLunch.start, roundUp(item.start)),
    end: Math.min(duringLunch.end, item.end),
  })).filter(item => item.end > item.start).sort((a,b) => a.start - b.start);
  return { windows, blocks, pauses, current };
}

// Recognise the actual interval between adjacent local working segments without
// calling it a confirmed lunch. Multiple jobs/unknown workplaces and personal
// appointments in that gap mean it may not really be free. Still avoid inventing
// an additional lunch block inside either recorded shift.
export function workdayGaps(entries, day) {
  const items = entries.flatMap(item => item.shifts?.length ? item.shifts : [item]);
  const shifts = items.filter(item => item.state === 'Offen' && item.kind === 'Schicht' && item.row &&
    item.date === day && (!item.endDate || item.endDate === day) && valid(item.time) && valid(item.endTime) &&
    item.endTime > item.time).sort((a, b) => a.time.localeCompare(b.time));
  // Merge overlaps before finding gaps so a third shift cannot make a false gap.
  const ranges = [];
  const workplace = item => String(value(item.row, 'location') || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('de-CH');
  for (const shift of shifts) {
    const start=mins(shift.time),end=mins(shift.endTime),last=ranges.at(-1);
    if (last && start <= last.end) {
      if (end > last.end) { last.end=end; last.endShift=shift; }
    } else ranges.push({start,end,startShift:shift,endShift:shift});
  }
  const gaps=[];
  for (let i=1;i<ranges.length;i++) {
    const previous=ranges[i-1],next=ranges[i],start=previous.end,end=next.start;
    if (start<690 || end>870 || end-start<30 || end-start>120) continue;
    // Also account for overnight shifts spanning this window, which are not in
    // the same-day ranges, and explicit existing pause records.
    const overlapping=items.filter(item=>item.state==='Offen'&&item.external?.busy!==false&&
      (item.kind==='Schicht'||item.kind==='Pause'||item.external?.lifeCasePause||busyKinds.has(item.kind)))
      .some(item=>{const interval=span(item,day);return interval&&interval.start<end&&interval.end>start&&
        (item.kind==='Schicht'||item.kind==='Pause'||item.external?.lifeCasePause);});
    if (overlapping) continue;
    const before=workplace(previous.endShift),after=workplace(next.startShift);
    const busy=items.some(item=>{if(item.state!=='Offen'||item.external?.busy===false||!busyKinds.has(item.kind))return false;
      const interval=span(item,day);return interval&&interval.start<end&&interval.end>start;});
    gaps.push({date:day,time:timeOf(start),endTime:timeOf(end),samePlace:!!before&&before===after,busy});
  }
  return gaps;
}

export function findLunchSlot(entries, day, { duration = 45, after = '', now = new Date() } = {}) {
  const { windows, blocks, pauses, current } = availability(entries, day, now);
  if (day < current || !Number.isInteger(duration) || duration < 15 || duration > 120 || pauses.length || workdayGaps(entries, day).length) return null;
  for (const window of windows) {
    let cursor = Math.max(window.start, valid(after) ? mins(after) : 0);
    for (const block of blocks) {
      if (block.end <= cursor) continue;
      if (cursor + duration <= Math.min(window.end, block.start)) break;
      cursor = roundUp(block.end);
      if (cursor + duration > window.end) break;
    }
    if (cursor + duration <= window.end) {
      const end = cursor + duration;
      return { date: day, time: timeOf(cursor), endTime: timeOf(end), duration,
        following: blocks.filter(item => item.start >= end && item.start < 18 * 60 && item.end > item.start).length };
    }
  }
  return null;
}

export function lunchSlotIsFree(entries, slot, now = new Date()) {
  const { windows, blocks, pauses, current } = availability(entries, slot.date, now);
  if (slot.date < current || pauses.length || workdayGaps(entries, slot.date).length || !valid(slot.time) || !valid(slot.endTime)) return false;
  const start = mins(slot.time);
  const end = mins(slot.endTime);
  return end > start && windows.some(window => start >= window.start && end <= window.end) &&
    !blocks.some(item => item.start < end && item.end > start);
}

export function lunchRequest(text, now = new Date()) {
  if (!/\b(?:mittagspausen?|lunch)\b/i.test(text)) return null;
  const dates = readDates(text, now);
  const duration = /\b(\d{1,3})\s*(?:min(?:uten)?\.?|minutes)\b/i.exec(text);
  const day = today(now);
  const offset = /\b(?:übermorgen|ubermorgen)\b/i.test(text) ? 2 : /\bmorgen\b/i.test(text) ? 1 : 0;
  return { date: dates[0]?.date || shiftDate(day, offset), duration: duration ? Number(duration[1]) : 45 };
}

// Only unambiguous imperative lunch-planning phrases bypass the model. A
// narrow grammar keeps information requests, compound instructions, and
// unsupported times out of a calendar proposal.
export function directLunchRequest(text, now = new Date()) {
  const raw=String(text??'').trim();
  if(!/^(?:bitte\s+)?(?:plan(?:e)?|find(?:e)?|such(?:e)?)\b/iu.test(raw)||
    !/\bmittagspause\b/iu.test(raw)||/[?]/u.test(raw)||
    /\b(?:heraus|raus|ob|wann|wie|warum|weshalb|wieso)\b/iu.test(raw))return null;
  const dates=readDates(raw,now);
  let rest=raw;
  for(const date of [...dates].reverse())rest=rest.slice(0,date.index)+' '+rest.slice(date.index+date.length);
  const days=rest.match(/\b(?:heute|morgen|übermorgen|ubermorgen)\b/giu)||[];
  const durations=rest.match(/\b\d{1,3}\s*(?:min(?:uten)?|minutes)\b/giu)||[];
  rest=rest.replace(/\b\d{1,3}\s*(?:min(?:uten)?|minutes)\b/giu,' ')
    .replace(/\b(?:bitte|plan(?:e)?|find(?:e)?|such(?:e)?|mir|meine|eine|die|mittagspause|heute|morgen|übermorgen|ubermorgen|am|für|von|mit)\b/giu,' ')
    .replace(/[\s.!]+/gu,'');
  if(rest||dates.length+days.length>1||durations.length>1)return {status:'clarify'};
  const request=lunchRequest(raw,now);
  return request.date<today(now)?{status:'clarify'}:{status:'ready',...request};
}

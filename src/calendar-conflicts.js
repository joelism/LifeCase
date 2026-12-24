// Shared collision policy for Swiss wall-clock calendar entries. A missing
// end time is a point, not a guessed appointment duration.
const kinds = new Set(['Termin', 'Gespräch', 'Arztbesuch', 'Schicht', 'Pause']);
const workKinds = new Set(['Schicht', 'Pause']);
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const date = /^\d{4}-\d{2}-\d{2}$/;
const zone = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const cache = new Map();
export const calendarClock = value => typeof value === 'string' && clock.test(value);
export const calendarDate = value => typeof value === 'string' && date.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

// Check both offsets around a civil date instead of assuming every local
// day has 24 real hours. Ambiguous autumn times yield two possible instants;
// times in the spring gap yield none.
function wallInstants(day, time) {
  if (!calendarDate(day) || !calendarClock(time)) return [];
  const key = day + ' ' + time;
  if (cache.has(key)) return cache.get(key);
  const nominal = Date.parse(day + 'T' + time + ':00Z') / 60000;
  const offsets = new Set([-1440, 0, 1440].map(delta => {
    const sample = nominal + delta;
    const local = zone.format(new Date(sample * 60000));
    return Date.parse(local.replace(' ', 'T') + ':00Z') / 60000 - sample;
  }));
  const result = [...offsets].map(offset => nominal - offset)
    .filter(instant => zone.format(new Date(instant * 60000)) === key).sort((a,b) => a-b);
  if (cache.size >= 4096) cache.clear();
  cache.set(key, result);
  return result;
}

// A timer needs a single real instant. In the autumn repeated hour and the
// spring gap we ask for a different local time instead of guessing an offset.
export function uniqueSwissInstant(day, time) {
  const possibilities = wallInstants(day, time);
  return possibilities.length === 1 ? possibilities[0] * 60000 : null;
}

// Proposals have no state/kind yet; genuine agenda items do.
export function calendarBlocking(item) {
  return Boolean(item && (item.state == null || item.state === 'Offen') &&
    (item.kind == null || kinds.has(item.kind)) &&
    item.busy !== false && item.external?.busy !== false);
}

export function calendarOccurrenceKey(item) {
  const external = item?.external;
  return external?.id ? [external.provider, external.id, external.originalDate || item.date].join('|') : '';
}

export function calendarInterval(item) {
  if (!calendarBlocking(item)) return null;
  const day = item.external?.originalDate || item.date;
  const time = item.external?.originalTime ?? item.time;
  const starts = wallInstants(day, time);
  if (!starts.length) return null;
  const endDay = item.endDate || item.external?.timeEndDate || day;
  const endTime = item.endTime;
  // Without an explicit later date, an end before/same as start is undefined.
  // A fall-back clock repeat is ambiguous, not an inferred overnight event.
  const endKnown = calendarDate(endDay) && calendarClock(endTime) &&
    (endDay > day || (endDay === day && endTime > time));
  const ends = endKnown ? wallInstants(endDay, endTime) : [];
  const possibilities = starts.flatMap(start => {
    const possibleEnds = ends.filter(end => end > start);
    return possibleEnds.length ? possibleEnds.map(end => ({ start, end, knownEnd: true })) :
      [{ start, end: start, knownEnd: false }];
  });
  return { possibilities, start: Math.min(...starts), end: Math.max(...possibilities.map(p => p.end)) };
}

function overlaps(first, second) {
  return first.start === second.start ||
    (first.start < second.start ? first.knownEnd && second.start < first.end :
      second.knownEnd && first.start < second.end);
}
function pairs(a, b, fn) {
  const key = calendarOccurrenceKey(a);
  if (key && key === calendarOccurrenceKey(b)) return [];
  const x = calendarInterval(a), y = calendarInterval(b);
  if (!x || !y) return [];
  return x.possibilities.flatMap(first => y.possibilities.map(second => fn(first, second)));
}

// Report a genuine overlap only if every possible DST interpretation agrees.
export function calendarOverlap(a, b) {
  const results = pairs(a, b, overlaps);
  return Boolean(results.length && results.every(Boolean));
}

export function calendarSpacing(a, b) {
  const results = pairs(a, b, (x, y) => {
    if (overlaps(x, y)) return 'Überschneidung';
    const first = x.start < y.start ? x : y;
    const second = x.start < y.start ? y : x;
    const gap = second.start - first.end;
    // Work segments and pauses are often deliberately adjacent. These
    // boundaries alone need no timing warning; actual intersections still do.
    if ((workKinds.has(a.kind) && workKinds.has(b.kind)) ||
        (gap === 0 && (workKinds.has(a.kind) || workKinds.has(b.kind)))) return '';
    return gap <= (first.knownEnd ? 15 : 30) ? 'Knapp' : '';
  });
  // Don't claim a definite conflict if a repeated local hour makes the
  // result uncertain. No travel time or duration is inferred.
  return results.length && results.every(result => result === results[0]) ? results[0] : '';
}

// Selection/overview helpers retain original dates for editing and counting.
// Do not show local intervals continuing past a midnight end boundary.
export function calendarContinuation(item, day) {
  const first = item?.external?.originalDate || item?.date;
  const last = item?.endDate || item?.external?.timeEndDate;
  const startTime = item?.external?.originalTime ?? item?.time;
  if (!item || item.state !== 'Offen' || !kinds.has(item.kind) ||
      !calendarDate(day) || !calendarDate(first) || !calendarDate(last) ||
      !calendarClock(startTime) || !calendarClock(item.endTime) ||
      first >= day || last < day || (last === day && item.endTime === '00:00')) return null;
  return { fromDate: first, fromTime: startTime, until: last === day ? item.endTime : '' };
}
export function calendarEntryOnDay(item, day) {
  const continuation = calendarContinuation(item, day);
  return item?.date === day || continuation ? (continuation ? { ...item, continuation } : item) : null;
}
export function calendarDayEntries(entries, day) {
  const visible = entries.map(item => calendarEntryOnDay(item, day)).filter(Boolean);
  const selected = new Map();
  for (const [index, item] of visible.entries()) {
    const key = calendarOccurrenceKey(item) || (item.row?.id ? ['local',item.row.id,item.kind].join('|') : 'entry|' + index);
    if (!selected.has(key) || item.date === day) selected.set(key,item);
  }
  return [...selected.values()].sort((a,b) => {
    if (Boolean(a.continuation) !== Boolean(b.continuation)) return a.continuation ? -1 : 1;
    return (a.time || '00:00').localeCompare(b.time || '00:00');
  });
}

// Keep provider requests bounded while refreshing the same date range.
export const calendarRefreshMs = Object.freeze({ normal: 5 * 60000, foreground: 2 * 60000, retry: 2 * 60000 });
export function calendarRefreshNeeded({ key, currentKey, loaded, checkedAt = 0, attemptedAt = 0,
  errors = [], force = false, maxAge = calendarRefreshMs.normal, now = Date.now() }) {
  if (force || key !== currentKey) return true;
  if (!loaded || errors.length) return !attemptedAt || now - attemptedAt >= calendarRefreshMs.retry;
  return !checkedAt || now - checkedAt >= Math.max(calendarRefreshMs.foreground,maxAge);
}
export function calendarAccountIdentity(accounts, providerKeys) {
  return providerKeys.map(key => {
    const account = accounts?.[key];
    return account?.connected ? [key, account.accountRef || account.email || 'connected'] : [key, null];
  });
}

// A prior-day event displayed today is still the same source occurrence.
// Preserve its actual start for collision calculations and source provenance.
export function dashboardCalendarEvent(event, from) {
  return event.date < from ? {...event,originalDate:event.originalDate || event.date,
    originalTime:event.originalTime ?? event.time,date:from,time:''} : event;
}

export function nowIso() {
  return new Date().toISOString();
}

/**
 * Produces a YYYY-MM-DD key in the device's local timezone.
 * Use this instead of `new Date().toISOString().slice(0, 10)` which returns
 * a UTC date and will bucket midnight-to-2am sales into the previous day for
 * users in UTC+ timezones.
 */
export function localDateKey(date: Date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/**
 * Parses a date-only key ("YYYY-MM-DD", e.g. from <input type="date"> or
 * Expense.expenseDate) as LOCAL midnight. `new Date("2026-12-21")` is UTC
 * midnight, which falls on the previous local day for devices west of UTC and
 * makes records vanish from day/range reports. Full ISO timestamps are parsed
 * as ordinary instants. Returns undefined for empty/invalid input.
 */
export function parseDateKeyLocal(value: string | undefined | null): Date | undefined {
  if (!value) return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const date = match
    ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/** Local calendar-day key for a stored record, preferring a date-only key. */
export function recordDateKey(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value.slice(0, 10) : localDateKey(date);
}

export function formatDateTime(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value));
}

export function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
  }).format(new Date(value));
}

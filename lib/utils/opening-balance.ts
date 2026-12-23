import { roundMoney } from '@/lib/utils/money';

/**
 * Opening balances live on the Customer / Supplier record, but they are
 * versioned and append-only in spirit:
 *
 *   - Every change (first entry or a correction) appends an immutable entry to
 *     `openingBalanceHistory` and bumps `openingBalanceVersion`.
 *   - The "current" fields mirror the latest entry.
 *   - When two copies of the record disagree (a stale device pushing or pulling
 *     an old copy), the copy with the HIGHER version wins for the whole opening
 *     group, so an old device can never roll a correction back or erase it.
 *     Other fields (name, phone, notes) keep their normal merge behaviour.
 */
export interface OpeningBalanceEntry {
  version: number;
  amount: number;
  asOfDate: string; // YYYY-MM-DD
  note?: string;
  /** Required for corrections (version > 1). */
  reason?: string;
  recordedAt: string;
}

export interface OpeningBalanceFields {
  openingBalance?: number;
  openingBalanceDate?: string;
  openingBalanceNote?: string;
  openingBalanceRecordedAt?: string;
  openingBalanceVersion?: number;
  openingBalanceHistory?: OpeningBalanceEntry[];
}

export const OPENING_BALANCE_KEYS = [
  'openingBalance',
  'openingBalanceDate',
  'openingBalanceNote',
  'openingBalanceRecordedAt',
  'openingBalanceVersion',
  'openingBalanceHistory',
] as const;

/** Records written before versioning (an amount but no version) count as version 1. */
export function openingBalanceVersionOf(record: OpeningBalanceFields | undefined): number {
  if (!record) return 0;
  if (typeof record.openingBalanceVersion === 'number') return record.openingBalanceVersion;
  return record.openingBalance !== undefined ? 1 : 0;
}

export function isValidDateKey(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/** Append a new entry and update the current fields. Pure: returns a new record. */
export function applyOpeningBalanceEntry<T extends OpeningBalanceFields>(
  record: T,
  input: { amount: number; asOfDate: string; note?: string; reason?: string },
  recordedAt: string,
): T {
  const version = openingBalanceVersionOf(record) + 1;
  const note = input.note?.trim() || undefined;
  const reason = input.reason?.trim() || undefined;
  const amount = roundMoney(input.amount);
  const previous = record.openingBalanceHistory ?? [];
  // A pre-versioning record (amount set, no history) is kept as its own entry
  // so the trail stays complete.
  const base: OpeningBalanceEntry[] =
    previous.length === 0 && record.openingBalance !== undefined
      ? [{
          version: 1,
          amount: record.openingBalance,
          asOfDate: record.openingBalanceDate ?? input.asOfDate,
          note: record.openingBalanceNote,
          recordedAt: record.openingBalanceRecordedAt ?? recordedAt,
        }]
      : previous;
  const nextVersion = base.length > 0 ? Math.max(version, base[base.length - 1].version + 1) : version;
  return {
    ...record,
    openingBalance: amount,
    openingBalanceDate: input.asOfDate,
    openingBalanceNote: note,
    openingBalanceRecordedAt: recordedAt,
    openingBalanceVersion: nextVersion,
    openingBalanceHistory: [
      ...base,
      { version: nextVersion, amount, asOfDate: input.asOfDate, note, reason, recordedAt },
    ],
  };
}

/**
 * Return `record` with the opening-balance group taken from whichever of the
 * two copies has the higher version. A tie keeps `other` when `tieGoesToOther`
 * (used when `other` is the cloud copy: first writer to sync wins) and
 * `record` otherwise. Never touches any non-opening field.
 */
export function mergeOpeningBalance<T extends OpeningBalanceFields>(
  record: T,
  other: OpeningBalanceFields | undefined,
  tieGoesToOther = true,
): T {
  if (!other) return record;
  const mine = openingBalanceVersionOf(record);
  const theirs = openingBalanceVersionOf(other);
  const useOther = theirs > mine || (theirs === mine && theirs > 0 && tieGoesToOther);
  if (!useOther) return record;
  const merged = { ...record } as unknown as Record<string, unknown>;
  for (const key of OPENING_BALANCE_KEYS) {
    if (other[key] === undefined) delete merged[key];
    else merged[key] = other[key];
  }
  return merged as T;
}

/** True when the two records disagree on any opening-balance field. */
export function openingBalanceDiffers(a: OpeningBalanceFields, b: OpeningBalanceFields): boolean {
  return JSON.stringify(OPENING_BALANCE_KEYS.map((k) => a[k])) !== JSON.stringify(OPENING_BALANCE_KEYS.map((k) => b[k]));
}

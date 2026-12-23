import { roundMoney } from '@/lib/utils/money';
import { createId } from '@/lib/utils/id';
import { recordDateKey } from '@/lib/utils/date';

/**
 * Opening balances live on the Customer / Supplier record as a small,
 * append-only history:
 *
 *   - Every change (first entry or a correction) appends an immutable entry to
 *     `openingBalanceHistory` and bumps `openingBalanceVersion`. The "current"
 *     fields mirror the effective entry.
 *   - Two copies of a record are merged by HISTORY, never by overwriting:
 *       * one history contains the other (normal case, a stale copy): the
 *         longer one wins, so an old device can never roll a correction back;
 *       * the histories diverge (two devices recorded different entries while
 *         apart): BOTH sets of entries are kept. The effective entry is picked
 *         the same way on every device (earliest recorded, then lowest amount),
 *         the other entries are marked `disputed`, and the record is flagged
 *         `openingBalanceNeedsReview` until someone appends a correction.
 *     No entry is ever dropped. Other fields (name, phone, notes) keep their
 *     normal merge behaviour.
 */
export interface OpeningBalanceEntry {
  /** Unique per entry. Older entries without one are keyed by version + time. */
  id?: string;
  version: number;
  amount: number;
  asOfDate: string; // YYYY-MM-DD
  note?: string;
  /** Required for corrections (any entry after the first). */
  reason?: string;
  recordedAt: string;
  /** Set when two devices recorded competing entries; kept for review, not applied. */
  disputed?: boolean;
}

export interface OpeningBalanceFields {
  openingBalance?: number;
  openingBalanceDate?: string;
  openingBalanceNote?: string;
  openingBalanceRecordedAt?: string;
  openingBalanceVersion?: number;
  openingBalanceHistory?: OpeningBalanceEntry[];
  /** True while competing entries from different devices await a correction. */
  openingBalanceNeedsReview?: boolean;
}

export const OPENING_BALANCE_KEYS = [
  'openingBalance',
  'openingBalanceDate',
  'openingBalanceNote',
  'openingBalanceRecordedAt',
  'openingBalanceVersion',
  'openingBalanceHistory',
  'openingBalanceNeedsReview',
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

export function entryKey(entry: OpeningBalanceEntry): string {
  return entry.id ?? `${entry.version}|${entry.recordedAt}|${entry.amount}`;
}

/** The history of a record, including a pre-versioning amount as its own entry. */
export function historyOf(record: OpeningBalanceFields): OpeningBalanceEntry[] {
  const history = record.openingBalanceHistory ?? [];
  // A bare amount counts as an entry only when it carries the date it was
  // recorded for. A ledger row defaults the amount to 0 with no date when
  // nothing was ever entered: that must not become a made-up 1970 entry.
  if (history.length === 0 && record.openingBalance !== undefined && record.openingBalanceDate) {
    return [{
      version: 1,
      amount: record.openingBalance,
      asOfDate: record.openingBalanceDate,
      note: record.openingBalanceNote,
      recordedAt: record.openingBalanceRecordedAt ?? `${record.openingBalanceDate}T00:00:00.000Z`,
    }];
  }
  return history;
}

/** Append a new entry and update the current fields. Pure: returns a new record. */
export function applyOpeningBalanceEntry<T extends OpeningBalanceFields>(
  record: T,
  input: { amount: number; asOfDate: string; note?: string; reason?: string },
  recordedAt: string,
): T {
  const base = historyOf(record);
  const nextVersion = Math.max(openingBalanceVersionOf(record), ...base.map((e) => e.version), 0) + 1;
  const note = input.note?.trim() || undefined;
  const reason = input.reason?.trim() || undefined;
  const amount = roundMoney(input.amount);
  return {
    ...record,
    openingBalance: amount,
    openingBalanceDate: input.asOfDate,
    openingBalanceNote: note,
    openingBalanceRecordedAt: recordedAt,
    openingBalanceVersion: nextVersion,
    // A new entry above everything resolves any earlier dispute.
    openingBalanceNeedsReview: false,
    openingBalanceHistory: [
      ...base,
      { id: createId('ob'), version: nextVersion, amount, asOfDate: input.asOfDate, note, reason, recordedAt },
    ],
  };
}

function sameKeys(a: OpeningBalanceEntry[], b: OpeningBalanceEntry[]): boolean {
  const keys = new Set(a.map(entryKey));
  return b.every((e) => keys.has(entryKey(e)));
}

/** Deterministic: earliest recorded entry wins, then the lower amount. Same answer on every device. */
function pickEffective(entries: OpeningBalanceEntry[]): OpeningBalanceEntry {
  return [...entries].sort(
    (x, y) => x.recordedAt.localeCompare(y.recordedAt) || x.amount - y.amount || entryKey(x).localeCompare(entryKey(y)),
  )[0];
}

function withEffective<T extends OpeningBalanceFields>(
  record: T,
  history: OpeningBalanceEntry[],
  effective: OpeningBalanceEntry,
  version: number,
  needsReview: boolean,
): T {
  return {
    ...record,
    openingBalance: effective.amount,
    openingBalanceDate: effective.asOfDate,
    openingBalanceNote: effective.note,
    openingBalanceRecordedAt: effective.recordedAt,
    openingBalanceVersion: version,
    openingBalanceNeedsReview: needsReview,
    openingBalanceHistory: history,
  };
}

/**
 * Merge the opening-balance group of `other` (usually the cloud copy) into
 * `record`. See the file comment for the rules. Never touches non-opening
 * fields. Pure and symmetric in outcome: both devices converge on the same
 * history, effective entry and version.
 */
export function mergeOpeningBalance<T extends OpeningBalanceFields>(
  record: T,
  other: OpeningBalanceFields | undefined,
): T {
  if (!other) return record;
  const mine = historyOf(record);
  const theirs = historyOf(other);
  if (theirs.length === 0) return record;
  if (mine.length === 0) return withEffective(record, theirs, effectiveOf(other, theirs), openingBalanceVersionOf(other), Boolean(other.openingBalanceNeedsReview));

  const mineInTheirs = sameKeys(theirs, mine);
  const theirsInMine = sameKeys(mine, theirs);
  if (mineInTheirs && theirsInMine) return record; // identical entries
  if (mineInTheirs) {
    // other is ahead: take it whole
    return withEffective(record, theirs, effectiveOf(other, theirs), Math.max(openingBalanceVersionOf(other), openingBalanceVersionOf(record)), Boolean(other.openingBalanceNeedsReview));
  }
  if (theirsInMine) return record; // record is ahead

  // Diverged: keep everything, mark the non-effective chain disputed.
  const union = new Map<string, OpeningBalanceEntry>();
  for (const e of [...mine, ...theirs]) union.set(entryKey(e), e);
  const all = [...union.values()].sort((a, b) => a.recordedAt.localeCompare(b.recordedAt) || a.version - b.version);
  // The common prefix stays undisputed; everything recorded on one side only after the split competes.
  const common = all.filter((e) => mine.some((m) => entryKey(m) === entryKey(e)) && theirs.some((t) => entryKey(t) === entryKey(e)));
  const competing = all.filter((e) => !common.includes(e));
  const winner = pickEffective(competing);
  // Entries from the loser's side of the split are disputed; the winner's side is applied.
  const winnerSide = mine.some((m) => entryKey(m) === entryKey(winner)) ? mine : theirs;
  const winnerKeys = new Set(winnerSide.map(entryKey));
  const history = all.map((e) => (common.includes(e) || winnerKeys.has(entryKey(e)) ? e : { ...e, disputed: true }));
  const applied = history.filter((e) => !e.disputed);
  const effective = applied[applied.length - 1];
  const version = Math.max(openingBalanceVersionOf(record), openingBalanceVersionOf(other), ...all.map((e) => e.version)) + 1;
  return withEffective(record, history, effective, version, true);
}

function effectiveOf(other: OpeningBalanceFields, history: OpeningBalanceEntry[]): OpeningBalanceEntry {
  if (other.openingBalance !== undefined) {
    return {
      version: openingBalanceVersionOf(other),
      amount: other.openingBalance,
      asOfDate: other.openingBalanceDate ?? '1970-01-01',
      note: other.openingBalanceNote,
      recordedAt: other.openingBalanceRecordedAt ?? '1970-01-01T00:00:00.000Z',
    };
  }
  return history.filter((e) => !e.disputed).slice(-1)[0] ?? history[history.length - 1];
}

/** True when the two records disagree on any opening-balance field. */
export function openingBalanceDiffers(a: OpeningBalanceFields, b: OpeningBalanceFields): boolean {
  return JSON.stringify(OPENING_BALANCE_KEYS.map((k) => a[k] ?? null)) !== JSON.stringify(OPENING_BALANCE_KEYS.map((k) => b[k] ?? null));
}

export interface OpeningStatementRow {
  id: string;
  /** Local day (YYYY-MM-DD) the row belongs to in a statement. */
  date: string;
  kind: 'opening' | 'adjustment';
  /** Increases what is owed (positive delta). */
  debit: number;
  /** Reduces what is owed (negative delta). */
  credit: number;
  note?: string;
}

/**
 * Statement rows for the full opening-balance history: the first entry is an
 * opening debit on its as-of date, and every later (undisputed) entry is an
 * adjustment for the DIFFERENCE from the previous one, dated the day it was
 * recorded. The rows always add up to the current opening balance, and no
 * earlier entry is hidden or rewritten.
 */
export function openingBalanceStatementRows(record: OpeningBalanceFields): OpeningStatementRow[] {
  const chain = historyOf(record).filter((e) => !e.disputed);
  const rows: OpeningStatementRow[] = [];
  let previous = 0;
  chain.forEach((entry, index) => {
    const delta = roundMoney(entry.amount - previous);
    previous = entry.amount;
    if (index > 0 && delta === 0) return;
    rows.push({
      id: `opening-${entryKey(entry)}`,
      date: index === 0 ? entry.asOfDate : recordDateKey(entry.recordedAt),
      kind: index === 0 ? 'opening' : 'adjustment',
      debit: delta > 0 ? delta : 0,
      credit: delta < 0 ? -delta : 0,
      note: entry.reason ?? entry.note,
    });
  });
  return rows;
}

import { describe, expect, it } from 'vitest';
import {
  applyOpeningBalanceEntry,
  mergeOpeningBalance,
  openingBalanceStatementRows,
  openingBalanceVersionOf,
  type OpeningBalanceFields,
} from '@/lib/utils/opening-balance';

type Party = OpeningBalanceFields & { id: string; name: string };
const base: Party = { id: 'c1', name: 'Old Debtor' };
const v1 = applyOpeningBalanceEntry(base, { amount: 300, asOfDate: '2026-01-01' }, '2026-01-02T00:00:00.000Z');
const v2 = applyOpeningBalanceEntry(v1, { amount: 250, asOfDate: '2026-01-05', reason: 'typo' }, '2026-01-06T00:00:00.000Z');

describe('opening balance versions and merge', () => {
  it('versions increase by one and keep the full history', () => {
    expect(openingBalanceVersionOf(base)).toBe(0);
    expect(v1.openingBalanceVersion).toBe(1);
    expect(v2.openingBalanceVersion).toBe(2);
    expect(v2.openingBalanceHistory?.map((e) => e.amount)).toEqual([300, 250]);
  });

  it('a stale copy (older version) cannot overwrite a newer correction', () => {
    const merged = mergeOpeningBalance({ ...v1, name: 'Renamed on stale device' }, v2);
    expect(merged.openingBalance).toBe(250);
    expect(merged.openingBalanceVersion).toBe(2);
    expect(merged.name).toBe('Renamed on stale device'); // non-opening fields are not touched
  });

  it('a stale copy with no opening balance at all picks up the cloud one', () => {
    expect(mergeOpeningBalance(base, v1).openingBalance).toBe(300);
  });

  it('a newer local copy is kept against an older cloud copy', () => {
    expect(mergeOpeningBalance(v2, v1).openingBalance).toBe(250);
  });

  it('competing first entries from two devices are BOTH kept; the earliest is applied, the other is disputed, and the record is flagged', () => {
    const a = applyOpeningBalanceEntry(base, { amount: 300, asOfDate: '2026-01-01' }, '2026-01-02T08:00:00.000Z');
    const b = applyOpeningBalanceEntry(base, { amount: 350, asOfDate: '2026-01-01' }, '2026-01-02T09:00:00.000Z');
    const onA = mergeOpeningBalance(a, b);
    const onB = mergeOpeningBalance(b, a);
    for (const merged of [onA, onB]) {
      expect(merged.openingBalance).toBe(300);
      expect(merged.openingBalanceNeedsReview).toBe(true);
      expect(merged.openingBalanceHistory).toHaveLength(2);
      expect(merged.openingBalanceHistory?.filter((e) => e.disputed).map((e) => e.amount)).toEqual([350]);
      expect(merged.openingBalanceVersion).toBe(2);
    }
    // both devices converge on identical state
    expect(onA.openingBalanceHistory).toEqual(onB.openingBalanceHistory);
    // once merged, either copy is a subset of the other, so a later merge changes nothing
    expect(mergeOpeningBalance(a, onA)).toMatchObject({ openingBalance: 300, openingBalanceNeedsReview: true });
    expect(mergeOpeningBalance(onA, a)).toBe(onA);
  });

  it('a correction after a dispute clears the flag and keeps every entry', () => {
    const a = applyOpeningBalanceEntry(base, { amount: 300, asOfDate: '2026-01-01' }, '2026-01-02T08:00:00.000Z');
    const b = applyOpeningBalanceEntry(base, { amount: 350, asOfDate: '2026-01-01' }, '2026-01-02T09:00:00.000Z');
    const merged = mergeOpeningBalance(a, b);
    const fixed = applyOpeningBalanceEntry(merged, { amount: 320, asOfDate: '2026-01-01', reason: 'checked paper ledger' }, '2026-01-03T00:00:00.000Z');
    expect(fixed.openingBalanceNeedsReview).toBe(false);
    expect(fixed.openingBalanceHistory).toHaveLength(3);
    expect(fixed.openingBalanceVersion).toBe(3);
  });

  it('divergence after a shared first entry: both corrections are kept', () => {
    const shared = v1;
    const a = applyOpeningBalanceEntry(shared, { amount: 280, asOfDate: '2026-01-05', reason: 'A fix' }, '2026-01-06T08:00:00.000Z');
    const b = applyOpeningBalanceEntry(shared, { amount: 260, asOfDate: '2026-01-05', reason: 'B fix' }, '2026-01-06T09:00:00.000Z');
    const m = mergeOpeningBalance(b, a);
    expect(m.openingBalance).toBe(280);
    expect(m.openingBalanceHistory?.map((e) => [e.amount, Boolean(e.disputed)])).toEqual([[300, false], [280, false], [260, true]]);
  });

  it('statement rows: first entry is an opening debit, corrections are dated adjustments that add up to the current balance', () => {
    const rows = openingBalanceStatementRows(v2);
    expect(rows.map((r) => [r.kind, r.date, r.debit, r.credit])).toEqual([
      ['opening', '2026-01-01', 300, 0],
      ['adjustment', '2026-01-06', 0, 50],
    ]);
    const total = rows.reduce((n, r) => n + r.debit - r.credit, 0);
    expect(total).toBe(v2.openingBalance);
    expect(openingBalanceStatementRows(base)).toEqual([]);
  });

  it('a record written before versioning counts as version 1 and keeps its value in the history', () => {
    const legacy: Party = { ...base, openingBalance: 100, openingBalanceDate: '2026-01-01', openingBalanceRecordedAt: '2026-01-01T00:00:00.000Z' };
    expect(openingBalanceVersionOf(legacy)).toBe(1);
    const corrected = applyOpeningBalanceEntry(legacy, { amount: 120, asOfDate: '2026-01-01', reason: 'fix' }, '2026-01-03T00:00:00.000Z');
    expect(corrected.openingBalanceVersion).toBe(2);
    expect(corrected.openingBalanceHistory?.map((e) => [e.version, e.amount])).toEqual([[1, 100], [2, 120]]);
  });
});

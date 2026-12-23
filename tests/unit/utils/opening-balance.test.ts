import { describe, expect, it } from 'vitest';
import {
  applyOpeningBalanceEntry,
  mergeOpeningBalance,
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

  it('a tie keeps the cloud copy when told to, otherwise the local one', () => {
    const other = applyOpeningBalanceEntry(base, { amount: 999, asOfDate: '2026-02-01' }, '2026-02-02T00:00:00.000Z');
    expect(mergeOpeningBalance(v1, other, true).openingBalance).toBe(999);
    expect(mergeOpeningBalance(v1, other, false).openingBalance).toBe(300);
  });

  it('a record written before versioning counts as version 1 and keeps its value in the history', () => {
    const legacy: Party = { ...base, openingBalance: 100, openingBalanceDate: '2026-01-01', openingBalanceRecordedAt: '2026-01-01T00:00:00.000Z' };
    expect(openingBalanceVersionOf(legacy)).toBe(1);
    const corrected = applyOpeningBalanceEntry(legacy, { amount: 120, asOfDate: '2026-01-01', reason: 'fix' }, '2026-01-03T00:00:00.000Z');
    expect(corrected.openingBalanceVersion).toBe(2);
    expect(corrected.openingBalanceHistory?.map((e) => [e.version, e.amount])).toEqual([[1, 100], [2, 120]]);
  });
});

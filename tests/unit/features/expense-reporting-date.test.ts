import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { filterExpensesForReport, summarizeReportExpenses } from '@/features/reports/utils/report-summary';
import type { Expense } from '@/types/domain';

// FIN-001 regression: a date-only expenseDate ("2026-12-21") must be treated as
// that LOCAL calendar day, not as UTC midnight. Cash expenses recorded on
// 21 Dec were missing from the "today" report.
const expense = (over: Partial<Expense>): Expense => ({
  id: 'e', category: 'other', amount: 30, paymentMethod: 'cash',
  createdAt: '2026-12-21T16:40:00.000Z', ...over,
});

// The shared test setup pins TZ=UTC, which hides local-vs-UTC bugs. Run the
// date-boundary cases under real business/device zones by switching TZ at runtime.
const ZONES = ['UTC', 'Asia/Gaza', 'America/New_York', 'Pacific/Auckland'];

describe.each(ZONES)('FIN-001 expense reporting date boundaries (%s)', (zone) => {
  const originalTz = process.env.TZ;
  beforeEach(() => { process.env.TZ = zone; });
  afterEach(() => {
    vi.useRealTimers();
    process.env.TZ = originalTz;
  });

  it('includes an expense dated today in the today report (local day)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 21, 19, 30)); // 21 Dec local
    const rows = [
      expense({ id: 'internet', amount: 50, category: 'internet', expenseDate: '2026-12-21' }),
      expense({ id: 'lunch', amount: 30, expenseDate: '2026-12-21' }),
      expense({ id: 'yesterday', amount: 99, expenseDate: '2026-12-20' }),
    ];
    const filtered = filterExpensesForReport(rows, { range: 'today', customFrom: '', customTo: '' });
    expect(filtered.map((e) => e.id).sort()).toEqual(['internet', 'lunch']);
    const s = summarizeReportExpenses(filtered);
    expect(s.total).toBe(80);
    expect(s.expenseCount).toBe(2);
  });

  it('custom range is inclusive of both local days', () => {
    const rows = [expense({ id: 'a', expenseDate: '2026-12-21' })];
    expect(filterExpensesForReport(rows, { range: 'custom', customFrom: '2026-12-21', customTo: '2026-12-21' })).toHaveLength(1);
  });
});

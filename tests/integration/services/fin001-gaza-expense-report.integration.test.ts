import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db/schema';
import { resetTestDb, seedSettings } from '@/tests/helpers/db';
import { filterExpensesForReport, summarizeReportExpenses } from '@/features/reports/utils/report-summary';
import { buildCashDrawerReconciliation } from '@/features/reports/utils/accounting-reconciliation';
import { localDateKey } from '@/lib/utils/date';

vi.mock('@/lib/services/subscription-service', () => ({
  assertSubscriptionCanWrite: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('@/lib/services/permission-service', () => ({
  assertPermission: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/services/audit-service', () => ({ logAudit: vi.fn().mockResolvedValue(undefined) }));

const { openShift } = await import('@/lib/services/shift-service');
const { recordExpense, listExpenses } = await import('@/lib/services/expense-service');

// FIN-001: replay of the 21 Dec Gaza onboarding session through the real
// service layer (fake-indexeddb) and the same report pipeline the Reports page uses.
describe('FIN-001 Gaza 21 Dec scenario (Asia/Gaza, cash expenses, open shift)', () => {
  const originalTz = process.env.TZ;
  beforeEach(async () => {
    process.env.TZ = 'Asia/Gaza';
    await resetTestDb();
    await seedSettings({ requireShift: true });
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    process.env.TZ = originalTz;
  });

  async function runDay() {
    vi.setSystemTime(new Date(2026, 11, 21, 9, 0)); // 21 Dec 09:00 Gaza
    const shift = await openShift({ openingCash: 500, cashierName: 'Owner' });
    vi.setSystemTime(new Date(2026, 11, 21, 18, 40));
    const lunch = await recordExpense({ category: 'other', amount: 30, paymentMethod: 'cash', payee: 'Shop workers', note: 'Lunch meal', expenseDate: localDateKey() });
    vi.setSystemTime(new Date(2026, 11, 21, 19, 8));
    const internet = await recordExpense({ category: 'internet', amount: 50, paymentMethod: 'cash', payee: 'Hassan', expenseDate: localDateKey() });
    return { shift, lunch, internet };
  }

  it('reports both cash expenses for "today", week, month and custom range, and reduces expected cash once', async () => {
    const { shift, lunch, internet } = await runDay();
    expect(lunch.shiftId).toBe(shift.id);
    expect(internet.shiftId).toBe(shift.id);

    vi.setSystemTime(new Date(2026, 11, 21, 21, 0));
    const stored = await db.expenses.orderBy('createdAt').reverse().toArray(); // exactly what the Reports page queries
    for (const filters of [
      { range: 'today' as const, customFrom: '', customTo: '' },
      { range: 'week' as const, customFrom: '', customTo: '' },
      { range: 'month' as const, customFrom: '', customTo: '' },
      { range: 'custom' as const, customFrom: '2026-12-21', customTo: '2026-12-21' },
    ]) {
      const s = summarizeReportExpenses(filterExpensesForReport(stored, filters));
      expect(s.total, filters.range).toBe(80);
      expect(s.expenseCount, filters.range).toBe(2);
    }
    // gross profit 129 - expenses 80 = 49
    expect(129 - summarizeReportExpenses(stored).total).toBe(49);

    const rec = buildCashDrawerReconciliation({
      bills: [], purchases: [], customerPayments: [], supplierPayments: [],
      expenses: await listExpenses({ shiftId: shift.id }), cashMovements: [], shifts: [shift],
    });
    expect(rec.expenseCashOut).toBe(80);
    expect(rec.expectedDrawer).toBe(420);
  });

  it('an expense created without an explicit expenseDate near midnight falls on the right local day', async () => {
    vi.setSystemTime(new Date(2026, 11, 21, 23, 50));
    await openShift({ openingCash: 0, cashierName: 'Owner' });
    const e = await recordExpense({ category: 'other', amount: 10, paymentMethod: 'cash' });
    const today = filterExpensesForReport([e], { range: 'today', customFrom: '', customTo: '' });
    expect(today).toHaveLength(1);
    vi.setSystemTime(new Date(2026, 11, 22, 0, 10));
    expect(filterExpensesForReport([e], { range: 'today', customFrom: '', customTo: '' })).toHaveLength(0);
  });

  it('persists across reload (no in-memory state) and is not duplicated by re-queuing', async () => {
    await runDay();
    db.close();
    await db.open();
    expect(await db.expenses.count()).toBe(2);
    const queue = await db.syncQueue.where('entity').equals('expense').toArray();
    expect(queue).toHaveLength(2);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db/schema';
import { getSyncQueueId } from '@/lib/services/sync-queue-service';
import { resetTestDb, seedSettings } from '@/tests/helpers/db';
import { buildFinancialSummary } from '@/features/reports/utils/financial-summary';
import { buildCashDrawerReconciliation } from '@/features/reports/utils/accounting-reconciliation';
import { filterExpensesForReport, summarizeReportExpenses } from '@/features/reports/utils/report-summary';
import { summarizeExpenseList } from '@/features/expenses/utils/expense-filters';

vi.mock('@/lib/services/subscription-service', () => ({ assertSubscriptionCanWrite: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/services/audit-service', () => ({ logAudit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/services/permission-service', () => ({ assertPermission: vi.fn().mockResolvedValue(undefined) }));

const { openShift, computeExpectedCash } = await import('@/lib/services/shift-service');
const { recordExpense, reverseExpense, listExpenses, getShiftCashExpensesTotal } = await import('@/lib/services/expense-service');
const { assertPermission } = await import('@/lib/services/permission-service');
const { logAudit } = await import('@/lib/services/audit-service');

describe('expense reversal (EXP-003)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await resetTestDb();
    await seedSettings({ requireShift: false });
  });

  it('keeps the original, adds one reversal, and nets cash, reports and counts to zero exactly once', async () => {
    const shift = await openShift({ openingCash: 500, cashierName: 'Owner' });
    const keep = await recordExpense({ category: 'rent', amount: 100, paymentMethod: 'cash', payee: 'Landlord' });
    const wrong = await recordExpense({ category: 'meals', amount: 80, paymentMethod: 'cash', payee: 'Cafe' });
    expect((await computeExpectedCash(shift)).expectedCash).toBe(320);

    const reversal = await reverseExpense({ expenseId: wrong.id, reason: 'entered twice' });

    // original untouched, reversal is a separate row pointing at it
    expect(await db.expenses.get(wrong.id)).toEqual(wrong);
    expect(reversal).toMatchObject({ reversalOf: wrong.id, amount: -80, paymentMethod: 'cash', payee: 'Cafe', note: 'entered twice', shiftId: shift.id });
    expect(await db.expenses.count()).toBe(3);

    // drawer: the 80 comes back once
    expect(await getShiftCashExpensesTotal(shift.id)).toBe(100);
    expect((await computeExpectedCash(shift)).expectedCash).toBe(400);

    const rows = await listExpenses();
    expect(summarizeReportExpenses(rows)).toMatchObject({ total: 100, cashPaidOut: 100, expenseCount: 1 });
    // backward compatibility: a build that knows nothing about reversals and just sums amounts still nets to 100
    expect(rows.reduce((n, e) => n + e.amount, 0)).toBe(100);
    const fin = buildFinancialSummary({ bills: [], purchases: [], customerPayments: [], supplierPayments: [], expenses: rows });
    expect(fin.profitability.operatingExpenses).toBe(100);
    expect(fin.profitability.expenseCount).toBe(1);
    expect(fin.movement.payments.expenses.cash).toBe(100);
    const rec = buildCashDrawerReconciliation({
      bills: [], purchases: [], customerPayments: [], supplierPayments: [], expenses: rows, cashMovements: [], shifts: [shift],
    });
    expect(rec.expenseCashOut).toBe(100);
    const list = summarizeExpenseList(rows);
    expect(list.total).toBe(100);
    expect(list.count).toBe(1);
    expect(list.byBeneficiary.map((b) => b.name)).toEqual(['Landlord']);
    expect(keep.id).toBeTruthy();

    expect(await db.syncQueue.get(getSyncQueueId('expense', reversal.id))).toBeTruthy();
    expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ category: 'expense', action: 'expense_reverse', entityId: wrong.id, reason: 'entered twice' }));
  });

  it('bank expense reversal nets the bank movement and never touches the drawer', async () => {
    const shift = await openShift({ openingCash: 200, cashierName: 'Owner' });
    const e = await recordExpense({ category: 'utilities', amount: 60, paymentMethod: 'bank' });
    await reverseExpense({ expenseId: e.id, reason: 'wrong account' });
    const rows = await listExpenses();
    const fin = buildFinancialSummary({ bills: [], purchases: [], customerPayments: [], supplierPayments: [], expenses: rows });
    expect(fin.profitability.operatingExpenses).toBe(0);
    expect(fin.movement.payments.expenses.bank).toBe(0);
    expect((await computeExpectedCash(shift)).expectedCash).toBe(200);
  });

  it('the reversal lands in the original report day even when made later', async () => {
    const original = await recordExpense({ category: 'rent', amount: 50, paymentMethod: 'credit', expenseDate: '2026-12-01' });
    const reversal = await reverseExpense({ expenseId: original.id, reason: 'duplicate' });
    expect(reversal.expenseDate).toBe('2026-12-01');
    const december = filterExpensesForReport(await listExpenses(), { range: 'custom', customFrom: '2026-12-01', customTo: '2026-12-01' });
    expect(december).toHaveLength(2);
    expect(summarizeReportExpenses(december).total).toBe(0);
  });

  it('rejects a second reversal, a reversal of a reversal, a missing reason, an unknown id and a denied role', async () => {
    const e = await recordExpense({ category: 'other', amount: 10, paymentMethod: 'cash' });
    await expect(reverseExpense({ expenseId: e.id, reason: '  ' })).rejects.toMatchObject({ code: 'EXPENSE_REVERSAL_REASON_REQUIRED' });
    const reversal = await reverseExpense({ expenseId: e.id, reason: 'mistake' });
    await expect(reverseExpense({ expenseId: e.id, reason: 'again' })).rejects.toMatchObject({ code: 'EXPENSE_ALREADY_REVERSED' });
    await expect(reverseExpense({ expenseId: reversal.id, reason: 'undo' })).rejects.toMatchObject({ code: 'EXPENSE_NOT_REVERSIBLE' });
    await expect(reverseExpense({ expenseId: 'nope', reason: 'x' })).rejects.toMatchObject({ code: 'EXPENSE_NOT_REVERSIBLE' });
    expect(await db.expenses.count()).toBe(2);

    const other = await recordExpense({ category: 'other', amount: 5, paymentMethod: 'cash' });
    vi.mocked(assertPermission).mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'PERMISSION_DENIED' }));
    await expect(reverseExpense({ expenseId: other.id, reason: 'x' })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(assertPermission).toHaveBeenCalledWith('canVoid');
    expect(await db.expenses.count()).toBe(3);
  });

  it('a cash reversal needs an open shift when shifts are required, and never writes into a closed shift', async () => {
    await seedSettings({ requireShift: true });
    const shift = await openShift({ openingCash: 100, cashierName: 'Owner' });
    const e = await recordExpense({ category: 'other', amount: 20, paymentMethod: 'cash' });
    await db.shifts.update(shift.id, { status: 'closed' });
    await expect(reverseExpense({ expenseId: e.id, reason: 'x' })).rejects.toMatchObject({ code: 'SHIFT_REQUIRED_FOR_CASH_ACTION' });
    expect(await db.expenses.count()).toBe(1);
  });

  it('a cash expense that never touched a drawer does not credit a later shift when reversed', async () => {
    const orphan = await recordExpense({ category: 'other', amount: 80, paymentMethod: 'cash' }); // no open shift
    expect(orphan.shiftId).toBeUndefined();
    const shift = await openShift({ openingCash: 300, cashierName: 'Owner' });
    const reversal = await reverseExpense({ expenseId: orphan.id, reason: 'entered by mistake' });
    expect(reversal.shiftId).toBeUndefined();
    expect((await computeExpectedCash(shift)).expectedCash).toBe(300);
  });

  it('when the original shift is closed, the reversal goes to the current open shift', async () => {
    const first = await openShift({ openingCash: 100, cashierName: 'Owner' });
    const e = await recordExpense({ category: 'other', amount: 20, paymentMethod: 'cash' });
    await db.shifts.update(first.id, { status: 'closed' });
    const second = await openShift({ openingCash: 100, cashierName: 'Owner' });
    const reversal = await reverseExpense({ expenseId: e.id, reason: 'refunded by supplier' });
    expect(reversal.shiftId).toBe(second.id);
    expect((await computeExpectedCash(second)).expectedCash).toBe(120);
  });

  it('listExpenses has no hidden 500-row cap, so totals and reversal flags see every row', async () => {
    const rows = Array.from({ length: 620 }, (_, n) => ({
      id: `exp_bulk_${n}`, category: 'other' as const, amount: 1, paymentMethod: 'bank' as const,
      createdAt: new Date(2026, 0, 1, 0, 0, n).toISOString(), syncStatus: 'synced' as const,
    }));
    await db.expenses.bulkAdd(rows);
    const all = await listExpenses();
    expect(all).toHaveLength(620);
    expect(summarizeReportExpenses(all).total).toBe(620);
    expect(await listExpenses({}, 50)).toHaveLength(50); // an explicit preview limit still works
    // the OLDEST row can still be reversed and is netted
    await reverseExpense({ expenseId: 'exp_bulk_0', reason: 'oldest row' });
    expect(summarizeReportExpenses(await listExpenses()).total).toBe(619);
  });
});

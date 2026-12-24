import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db/schema';
import { resetTestDb, seedSettings } from '@/tests/helpers/db';
import { buildPeriodReport } from '@/features/reports/utils/period-report';
import { buildSyncQueueItem, getSyncQueueId } from '@/lib/services/sync-queue-service';
import type { Bill, Customer, Expense, Shift, Supplier } from '@/types/domain';

vi.mock('@/lib/services/subscription-service', () => ({ assertSubscriptionCanWrite: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/services/audit-service', () => ({ logAudit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/services/permission-service', () => ({ assertPermission: vi.fn().mockResolvedValue(undefined) }));

const { getCustomerLedger } = await import('@/lib/services/customer-ledger-service');
const { getSupplierLedger } = await import('@/lib/services/supplier-ledger-service');
const { closeShift, cancelEmptyShift, getActiveShift, computeExpectedCash } = await import('@/lib/services/shift-service');
const { reverseExpense, listExpenses } = await import('@/lib/services/expense-service');

/**
 * Records exactly as the CURRENT PRODUCTION build writes them: none of the
 * fields added in this PR exist (opening balances, returnEvents, reversalOf,
 * cancelledAt...). They are put straight into IndexedDB at the same schema
 * version, with no migration step, then used through the new code.
 */
const T = '2026-12-20T09:00:00.000Z';
const legacyCustomer = { id: 'cust1', name: 'Old Debtor', createdAt: T, updatedAt: T, syncStatus: 'synced' } as Customer;
const legacySupplier = { id: 'sup1', name: 'Old Supplier', createdAt: T, updatedAt: T, syncStatus: 'synced' } as Supplier;
const legacyShift = { id: 'sh-old', openedAt: T, openedByCashierName: 'Sara', openingCash: 100, status: 'open', syncStatus: 'synced' } as Shift;
const legacyReturnedBill = {
  id: 'b-old', billNumber: 'INV-1', createdAt: T, cashierName: 'Sara', paymentMethod: 'credit', subtotal: 300, discountAmount: 0,
  taxAmount: 0, totalAmount: 300, paidAmount: 0, changeAmount: 0, cashAmount: 0, cardAmount: 0, creditAmount: 300, totalProfit: 90,
  itemCount: 3, status: 'finalized', customerId: 'cust1', customerName: 'Old Debtor', shiftId: 'sh-old', syncStatus: 'synced',
  returnedAmount: 100, returnedProfit: 30, lastReturnAt: '2026-12-21T09:00:00.000Z',
} as Bill;
const legacyExpense = { id: 'e-old', category: 'meals', amount: 40, paymentMethod: 'cash', createdAt: T, shiftId: 'sh-old', syncStatus: 'synced' } as Expense;

describe('upgrading production data to this PR (no migration)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await resetTestDb();
    await seedSettings({ requireShift: false });
    await db.customers.put(legacyCustomer);
    await db.suppliers.put(legacySupplier);
    await db.shifts.put(legacyShift);
    await db.bills.put(legacyReturnedBill);
    await db.expenses.put(legacyExpense);
    // a job still waiting to sync when the device was updated
    await db.syncQueue.put(buildSyncQueueItem({ entity: 'expense', entityId: 'e-old', operation: 'create' }));
  });

  it('needs no schema change: the Dexie version is unchanged by this PR', () => {
    expect(db.verno).toBe(18);
  });

  it('keeps balances: legacy customers and suppliers have no opening balance and the old debt is unchanged', async () => {
    const customers = await getCustomerLedger();
    const row = customers.find((c) => c.key === 'cust1');
    expect(row).toMatchObject({ openingBalance: 0, openingBalanceIsSet: false, openingBalanceHistory: [], balanceDue: 200 });
    const suppliers = await getSupplierLedger();
    expect(suppliers.find((s) => s.key === 'sup1')).toMatchObject({ openingBalance: 0, openingBalanceIsSet: false, balanceOwed: 0 });
  });

  it('reports treat a bill returned before return events existed as one return, with unchanged profit', async () => {
    const r = buildPeriodReport(
      { bills: [legacyReturnedBill], purchases: [], customerPayments: [], supplierPayments: [], expenses: [legacyExpense], cashMovements: [], shifts: [legacyShift] },
      { range: 'all', customFrom: '', customTo: '' },
    );
    expect(r.financial.sales.grossSales).toBe(300);
    expect(r.financial.sales.returns).toBe(100);
    expect(r.financial.sales.netSales).toBe(200);
    expect(r.financial.profitability.grossProfit).toBe(60); // 90 - 30 from the FIFO snapshot, untouched
    expect(r.financial.profitability.operatingExpenses).toBe(40);
    expect(r.reconciliation.expectedDrawer).toBe(60); // 100 opening - 40 expense
  });

  it('a shift opened by the old build can still be closed, and cannot be cancelled once it has records', async () => {
    expect((await getActiveShift())?.id).toBe('sh-old');
    await expect(cancelEmptyShift({ shiftId: 'sh-old', reason: 'x' })).rejects.toMatchObject({ code: 'SHIFT_HAS_ACTIVITY' });
    expect((await computeExpectedCash(legacyShift)).expectedCash).toBe(60);
    const closed = await closeShift({ shiftId: 'sh-old', countedCash: 60 });
    expect(closed).toMatchObject({ status: 'closed', cashDifference: 0 });
    expect(closed.cancelledAt).toBeUndefined();
  });

  it('a legacy expense can be reversed once; the original row and the waiting sync job are untouched', async () => {
    await reverseExpense({ expenseId: 'e-old', reason: 'duplicate' });
    expect(await db.expenses.get('e-old')).toEqual(legacyExpense);
    expect(await db.syncQueue.get(getSyncQueueId('expense', 'e-old'))).toBeTruthy();
    const rows = await listExpenses();
    expect(rows.reduce((n, e) => n + e.amount, 0)).toBe(0); // older builds that just sum amounts also net to 0
  });
});

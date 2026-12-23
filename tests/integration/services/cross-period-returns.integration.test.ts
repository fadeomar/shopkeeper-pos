import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db/schema';
import { makeBillDraftItem, makeBillForm } from '@/tests/helpers/builders';
import { resetTestDb, seedProduct, seedSettings } from '@/tests/helpers/db';
import { buildPeriodReport } from '@/features/reports/utils/period-report';
import { buildDailyBreakdown } from '@/features/reports/utils/financial-summary';
import { summarizeReportBills } from '@/features/reports/utils/report-summary';
import { billReturnEvents } from '@/lib/utils/bill-returns';
import { localDateKey } from '@/lib/utils/date';
import type { Bill } from '@/types/domain';

vi.mock('@/lib/services/subscription-service', () => ({ assertSubscriptionCanWrite: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/services/audit-service', () => ({ logAudit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/services/permission-service', () => ({
  assertPermission: vi.fn().mockResolvedValue(undefined),
  getCurrentPermissions: vi.fn().mockResolvedValue({
    canVoid: true, canReturn: true, canDiscount: true, canViewProfit: true, canEditCost: true,
    canExport: true, canManageSettings: true, canManageRolePermissions: true,
  }),
}));

const { createFinalizedBill, returnBillItem } = await import('@/lib/services/billing-service');

const empty = { purchases: [], customerPayments: [], supplierPayments: [], expenses: [], cashMovements: [], shifts: [] };
const day = (d: number) => ({ range: 'custom' as const, customFrom: `2026-03-${String(d).padStart(2, '0')}`, customTo: `2026-03-${String(d).padStart(2, '0')}` });

describe('refunds are reported in the period they were paid (cross-period returns)', () => {
  beforeEach(async () => {
    await resetTestDb();
    await seedSettings({ requireShift: false });
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  afterEach(() => vi.useRealTimers());

  async function saleOnDay1ReturnOnDay3() {
    const product = await seedProduct({ quantityInStock: 10, buyPrice: 2, sellPrice: 5 });
    vi.setSystemTime(new Date(2026, 2, 1, 10, 0));
    const sale = await createFinalizedBill({
      items: [makeBillDraftItem(product, { quantity: 4 })],
      form: makeBillForm({ paidAmount: 20 }),
    });
    vi.setSystemTime(new Date(2026, 2, 3, 15, 0));
    await returnBillItem({ billId: sale.bill.id, itemId: sale.billItems[0].id, quantity: 1, reason: 'Changed mind' });
    return db.bills.toArray();
  }

  it('the sale day keeps its full figures; the refund reduces the day it was paid; both add up to the net', async () => {
    const bills = await saleOnDay1ReturnOnDay3();
    const d1 = buildPeriodReport({ ...empty, bills }, day(1));
    const d3 = buildPeriodReport({ ...empty, bills }, day(3));
    const both = buildPeriodReport({ ...empty, bills }, { range: 'custom', customFrom: '2026-03-01', customTo: '2026-03-03' });

    // day 1: 4 x 5 = 20 sold, nothing returned yet; profit 4 x 3 = 12; cash 20
    expect(d1.financial.sales).toMatchObject({ grossSales: 20, returns: 0, netSales: 20, invoiceCount: 1 });
    expect(d1.financial.profitability.grossProfit).toBe(12);
    expect(d1.reconciliation.salesCash).toBe(20);
    // day 3: no sale, one refund of 5 (profit 3) paid out of the drawer
    expect(d3.financial.sales).toMatchObject({ grossSales: 0, returns: 5, netSales: -5, invoiceCount: 0 });
    expect(d3.financial.profitability.grossProfit).toBe(-3);
    expect(d3.reconciliation.salesCash).toBe(-5);
    expect(d3.salesView).toMatchObject({ sales: -5, profit: -3, billCount: 0, returnedBills: 1 });
    expect(d3.financial.movement.receipts.sales.cash).toBe(-5);
    // additivity: the two days sum to the whole-range figure, which equals the bill net of its return
    expect(both.financial.sales.netSales).toBe(15);
    expect(both.financial.profitability.grossProfit).toBe(9);
    expect(both.reconciliation.salesCash).toBe(15);
    expect(d1.financial.sales.netSales + d3.financial.sales.netSales).toBe(both.financial.sales.netSales);
    // daily breakdown follows the same rule
    const rows = buildDailyBreakdown({ bills: both.bills, expenses: [], returnEvents: both.returnEvents });
    expect(rows.map((r) => [r.date, r.netSales])).toEqual([[localDateKey(new Date(2026, 2, 3)), -5], [localDateKey(new Date(2026, 2, 1)), 20]]);
  });

  it('a closed period no longer changes when an old sale is returned later', async () => {
    const product = await seedProduct({ quantityInStock: 10, buyPrice: 2, sellPrice: 5 });
    vi.setSystemTime(new Date(2026, 2, 1, 10, 0));
    const sale = await createFinalizedBill({ items: [makeBillDraftItem(product, { quantity: 4 })], form: makeBillForm({ paidAmount: 20 }) });
    const before = buildPeriodReport({ ...empty, bills: await db.bills.toArray() }, day(1)).financial.sales.netSales;
    vi.setSystemTime(new Date(2026, 2, 9, 10, 0));
    await returnBillItem({ billId: sale.bill.id, itemId: sale.billItems[0].id, quantity: 2, reason: 'late return' });
    const after = buildPeriodReport({ ...empty, bills: await db.bills.toArray() }, day(1)).financial.sales.netSales;
    expect(after).toBe(before);
  });

  it('several returns on different days are each placed on their own day', async () => {
    const product = await seedProduct({ quantityInStock: 10, buyPrice: 2, sellPrice: 5 });
    vi.setSystemTime(new Date(2026, 2, 1, 10, 0));
    const sale = await createFinalizedBill({ items: [makeBillDraftItem(product, { quantity: 4 })], form: makeBillForm({ paidAmount: 20 }) });
    vi.setSystemTime(new Date(2026, 2, 2, 10, 0));
    await returnBillItem({ billId: sale.bill.id, itemId: sale.billItems[0].id, quantity: 1, reason: 'a' });
    vi.setSystemTime(new Date(2026, 2, 4, 10, 0));
    await returnBillItem({ billId: sale.bill.id, itemId: sale.billItems[0].id, quantity: 2, reason: 'b' });
    const bills = await db.bills.toArray();
    expect(billReturnEvents(bills[0]).map((e) => e.amount)).toEqual([5, 10]);
    expect(buildPeriodReport({ ...empty, bills }, day(2)).financial.sales.returns).toBe(5);
    expect(buildPeriodReport({ ...empty, bills }, day(3)).financial.sales.returns).toBe(0);
    expect(buildPeriodReport({ ...empty, bills }, day(4)).financial.sales.returns).toBe(10);
  });

  it('same-day sale and return gives exactly the numbers the older sale-date summary gave', async () => {
    const product = await seedProduct({ quantityInStock: 10, buyPrice: 2, sellPrice: 5 });
    vi.setSystemTime(new Date(2026, 2, 1, 10, 0));
    const sale = await createFinalizedBill({ items: [makeBillDraftItem(product, { quantity: 4 })], form: makeBillForm({ paidAmount: 20 }) });
    vi.setSystemTime(new Date(2026, 2, 1, 16, 0));
    await returnBillItem({ billId: sale.bill.id, itemId: sale.billItems[0].id, quantity: 1, reason: 'same day' });
    const bills = await db.bills.toArray();
    const p = buildPeriodReport({ ...empty, bills }, day(1));
    const legacy = summarizeReportBills(bills);
    expect(p.salesView.sales).toBe(legacy.sales);
    expect(p.salesView.profit).toBe(legacy.profit);
    expect(p.salesView.cashExpected).toBe(legacy.cashExpected);
    expect(p.salesView.billCount).toBe(legacy.billCount);
    expect(p.salesView.byPayment.cash).toBe(legacy.byPayment.cash);
  });

  it('bills returned before events existed use their last return time; returns an older build made are not lost', () => {
    const base = { id: 'b', billNumber: 'INV-1', createdAt: new Date(2026, 2, 1, 10).toISOString(), cashierName: 'x', paymentMethod: 'cash', subtotal: 20, discountAmount: 0, taxAmount: 0, totalAmount: 20, paidAmount: 20, changeAmount: 0, cashAmount: 20, cardAmount: 0, creditAmount: 0, totalProfit: 12, itemCount: 4, status: 'partially_returned' } as Bill;
    const legacy = { ...base, returnedAmount: 5, returnedProfit: 3, lastReturnAt: new Date(2026, 2, 3, 9).toISOString() };
    expect(billReturnEvents(legacy)).toEqual([expect.objectContaining({ amount: 5, profit: 3, at: legacy.lastReturnAt })]);
    // an older build later returned 5 more without writing an event: the gap becomes an event
    const stale = { ...legacy, returnEvents: [{ id: 'e1', at: legacy.lastReturnAt!, amount: 5, profit: 3 }], returnedAmount: 10, returnedProfit: 6, lastReturnAt: new Date(2026, 2, 7).toISOString() };
    expect(billReturnEvents(stale).map((e) => e.amount)).toEqual([5, 5]);
    expect(billReturnEvents({ ...base, status: 'voided', returnedAmount: 20 })).toEqual([]);
  });
});

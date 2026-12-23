import { describe, expect, it } from 'vitest';
import { buildPeriodReport } from '@/features/reports/utils/period-report';
import { billRefundSummary } from '@/lib/utils/bill-returns';
import { buildReceiptText } from '@/features/bills/utils/receipt-format';
import { openingBalanceStatementRows } from '@/lib/utils/opening-balance';
import { en } from '@/lib/i18n/en';
import { ar } from '@/lib/i18n/ar';
import type { Bill, CustomerPayment, Expense, Shift } from '@/types/domain';

const AT = '2026-12-21T10:00:00.000Z';
const range = { range: 'all' as const, customFrom: '', customTo: '' };
const none = { bills: [], purchases: [], customerPayments: [], supplierPayments: [], expenses: [], cashMovements: [], shifts: [] as Shift[] };

const customerPay = (amount: number, paymentMethod: CustomerPayment['paymentMethod']): CustomerPayment =>
  ({ id: `cp-${amount}-${paymentMethod}`, customerKey: 'c', customerName: 'C', amount, paymentMethod, createdAt: AT });
const cashExpense = (amount: number): Expense => ({ id: `e-${amount}`, category: 'other', amount, paymentMethod: 'cash', createdAt: AT, shiftId: 's1' });
const shift: Shift = { id: 's1', openedAt: AT, openedByCashierName: 'Sara', openingCash: 0, status: 'open' };

describe('Reports summary cards (QA P0)', () => {
  it('customer payments received counts every method; the drawer figure stays cash only', () => {
    const r = buildPeriodReport({ ...none, customerPayments: [customerPay(100, 'bank'), customerPay(40, 'cash'), customerPay(10, 'card')] }, range);
    expect(r.customerPaymentsTotal).toBe(150); // what the card shows
    expect(r.reconciliation.customerCashIn).toBe(40); // drawer cash only
    // debt collection is a receipt, never sales revenue
    expect(r.financial.sales.netSales).toBe(0);
    expect(r.financial.movement.receipts.customerPayments.bank).toBe(100);
  });

  it('expected drawer cash can be negative and is NOT the same figure as cash taken from sales', () => {
    const bill = {
      id: 'b1', billNumber: 'INV-1', createdAt: AT, cashierName: 'c', paymentMethod: 'cash', subtotal: 160, discountAmount: 0,
      taxAmount: 0, totalAmount: 160, paidAmount: 160, changeAmount: 0, cashAmount: 160, cardAmount: 0, creditAmount: 0,
      totalProfit: 40, itemCount: 1, status: 'finalized', shiftId: 's1',
    } as Bill;
    const r = buildPeriodReport({ ...none, bills: [bill], expenses: [cashExpense(600)], shifts: [shift] }, range);
    expect(r.salesView.cashExpected).toBe(160); // cash from sales only
    expect(r.reconciliation.expectedDrawer).toBe(-440); // the physical drawer
  });
});

describe('Opening balance statement (QA P1)', () => {
  it('a ledger row with the default 0 and no date produces no fabricated 1970 entry', () => {
    expect(openingBalanceStatementRows({ openingBalance: 0 })).toEqual([]);
    expect(openingBalanceStatementRows({})).toEqual([]);
  });
});

describe('Return receipt clarity (QA P1)', () => {
  const returned = {
    id: 'b2', billNumber: 'INV-2', createdAt: AT, cashierName: 'c', paymentMethod: 'card', electronicChannel: 'bank',
    subtotal: 320, discountAmount: 0, taxAmount: 0, totalAmount: 320, paidAmount: 320, changeAmount: 0,
    cashAmount: 0, cardAmount: 320, creditAmount: 0, totalProfit: 80, itemCount: 4, status: 'finalized',
    returnedAmount: 80, returnedProfit: 20, lastReturnAt: '2026-12-22T09:00:00.000Z',
  } as Bill;

  it('separates what was paid, what was refunded and the net, without touching the snapshot', () => {
    const before = JSON.stringify(returned);
    expect(billRefundSummary(returned)).toEqual({ paidAtSale: 320, refunded: 80, debtReduced: 0, netPaid: 240 });
    expect(JSON.stringify(returned)).toBe(before);
  });

  it('a return on a part-credit bill reduces the debt instead of refunding cash', () => {
    const mixed = { ...returned, cashAmount: 100, cardAmount: 0, creditAmount: 220, paymentMethod: 'cash', electronicChannel: undefined } as Bill;
    expect(billRefundSummary(mixed)).toEqual({ paidAtSale: 100, refunded: 25, debtReduced: 55, netPaid: 75 });
  });

  it('the shared receipt text shows the original total, returned value, net total, paid at sale, refund and net paid', () => {
    const labels = {
      receipt: 'Receipt', billNumber: 'No', dateTime: 'Date', cashier: 'Cashier', customer: 'Customer', payment: 'Payment',
      subtotal: 'Subtotal', discount: 'Discount', tax: 'Tax', total: 'Total', returnedAmount: 'Returned', netTotal: 'Net total',
      status: 'Status', billStatus: 'Finalized', paid: 'Paid', change: 'Change', cashLabel: 'Cash', cardLabel: 'Bank',
      creditLabel: 'Credit', qty: 'Qty', thankYou: 'Thanks', walkin: 'Walk-in', paymentMethod: 'Bank',
      paidAtSale: 'Paid at sale', refundedToCustomer: 'Refunded', debtReduced: 'Debt reduced', netPaid: 'Net paid',
    };
    const text = buildReceiptText({ bill: returned, items: [], labels });
    expect(text).toContain('Total: ');
    expect(text).toContain('Returned: -');
    expect(text).toContain('Net total: ');
    expect(text).toContain('Paid at sale: ');
    expect(text).toContain('Refunded: -');
    expect(text).toContain('Net paid: ');
    expect(text).not.toContain('Debt reduced');
    // a bill with no returns is unchanged
    const plain = buildReceiptText({ bill: { ...returned, returnedAmount: 0 }, items: [], labels });
    expect(plain).toContain('Paid: ');
    expect(plain).not.toContain('Refunded');
  });
});

describe('Translations (QA P1)', () => {
  function placeholders(dict: unknown, path = ''): string[] {
    if (typeof dict === 'string') return /(?<!\{)\{\w+\}(?!\})/.test(dict) ? [path] : [];
    if (dict && typeof dict === 'object') {
      return Object.entries(dict as Record<string, unknown>).flatMap(([k, v]) => placeholders(v, path ? `${path}.${k}` : k));
    }
    return [];
  }

  it('no string uses a single-brace {placeholder}, which the translator would show literally', () => {
    expect(placeholders(en)).toEqual([]);
    expect(placeholders(ar)).toEqual([]);
  });

  it('the inventory movement count interpolates in both languages', () => {
    expect(en.inventory.movementCount).toContain('{{count}}');
    expect(ar.inventory.movementCount).toContain('{{count}}');
  });

  it('the Arabic expense button says cancel the expense, not the ambiguous "reverse"', () => {
    expect(ar.expenses.reverse).toBe('إلغاء المصروف');
  });
});

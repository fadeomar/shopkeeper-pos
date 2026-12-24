import { describe, expect, it } from 'vitest';
import { buildFinancialSummary, type FinancialSummaryInput } from '@/features/reports/utils/financial-summary';
import { buildCashDrawerReconciliation } from '@/features/reports/utils/accounting-reconciliation';
import type { Bill, CustomerPayment, Expense, Purchase, SupplierPayment } from '@/types/domain';

const empty: FinancialSummaryInput = { bills: [], purchases: [], customerPayments: [], supplierPayments: [], expenses: [] };

function bill(o: Partial<Bill> & { total: number; profit: number; split: 'cash' | 'card' | 'bank' | 'credit' }): Bill {
  const { total, profit, split, ...rest } = o;
  return {
    id: `b-${Math.random()}`, billNumber: 'INV-1', createdAt: '2026-12-21T10:00:00.000Z', cashierName: 'c',
    paymentMethod: split === 'bank' ? 'card' : split, subtotal: total, discountAmount: 0, taxAmount: 0,
    totalAmount: total, paidAmount: split === 'credit' ? 0 : total, changeAmount: 0,
    cashAmount: split === 'cash' ? total : 0, cardAmount: split === 'card' || split === 'bank' ? total : 0,
    creditAmount: split === 'credit' ? total : 0, electronicChannel: split === 'bank' ? 'bank' : undefined,
    totalProfit: profit, itemCount: 1, status: 'finalized', ...rest,
  } as Bill;
}
const expense = (amount: number, paymentMethod: Expense['paymentMethod']): Expense => ({
  id: `e-${Math.random()}`, category: 'other', amount, paymentMethod, createdAt: '2026-12-21T10:00:00.000Z',
});
const purchase = (total: number, paid: number, method: 'cash' | 'bank' = 'cash'): Purchase => ({
  id: `p-${Math.random()}`, purchaseNumber: 'PUR-1', createdAt: '2026-12-21T10:00:00.000Z', cashierName: 'c',
  paymentMethod: paid >= total ? (method === 'bank' ? 'card' : 'cash') : 'credit', subtotal: total, discountAmount: 0, taxAmount: 0,
  totalAmount: total, paidAmount: paid, changeAmount: 0,
  cashAmount: method === 'cash' ? paid : 0, cardAmount: method === 'bank' ? paid : 0, creditAmount: total - paid,
  electronicChannel: method === 'bank' ? 'bank' : undefined, itemCount: 1, status: 'finalized',
} as Purchase);
const supplierPay = (amount: number, paymentMethod: SupplierPayment['paymentMethod']): SupplierPayment =>
  ({ id: `sp-${Math.random()}`, supplierKey: 's', supplierName: 'S', amount, paymentMethod, createdAt: '2026-12-21T10:00:00.000Z' });
const customerPay = (amount: number, paymentMethod: CustomerPayment['paymentMethod']): CustomerPayment =>
  ({ id: `cp-${Math.random()}`, customerKey: 'c', customerName: 'C', amount, paymentMethod, createdAt: '2026-12-21T10:00:00.000Z' });

describe('buildFinancialSummary', () => {
  it('T04 customer scenario: 129 gross profit - 80 expenses = 49 net operating profit', () => {
    const s = buildFinancialSummary({ ...empty, bills: [bill({ total: 693, profit: 129, split: 'cash' })], expenses: [expense(50, 'cash'), expense(30, 'cash')] });
    expect(s.profitability.grossProfit).toBe(129);
    expect(s.profitability.operatingExpenses).toBe(80);
    expect(s.profitability.expenseCount).toBe(2);
    expect(s.profitability.netOperatingProfit).toBe(49);
  });

  it('T05 bank-transfer expense with no sales gives -50 and does not touch cash', () => {
    const s = buildFinancialSummary({ ...empty, expenses: [expense(50, 'bank')] });
    expect(s.profitability.netOperatingProfit).toBe(-50);
    expect(s.movement.payments.expenses.bank).toBe(50);
    expect(s.movement.payments.expenses.cash).toBe(0);
  });

  it('T06/T07 cash expense reduces expected drawer, bank expense does not', () => {
    const base = { bills: [], purchases: [], customerPayments: [], supplierPayments: [], cashMovements: [], shifts: [{ openingCash: 500 } as never] };
    expect(buildCashDrawerReconciliation({ ...base, expenses: [expense(50, 'cash')] }).expectedDrawer).toBe(450);
    expect(buildCashDrawerReconciliation({ ...base, expenses: [expense(50, 'bank')] }).expectedDrawer).toBe(500);
  });

  it('T08/T09 cash sale is a cash receipt; bank-transfer sale is sales + bank receipt, not cash', () => {
    const s = buildFinancialSummary({ ...empty, bills: [bill({ total: 100, profit: 40, split: 'cash' }), bill({ total: 200, profit: 80, split: 'bank' })] });
    expect(s.sales.netSales).toBe(300);
    expect(s.movement.receipts.sales.cash).toBe(100);
    expect(s.movement.receipts.sales.bank).toBe(200);
    expect(s.movement.receipts.sales.card).toBe(0);
    const rec = buildCashDrawerReconciliation({ bills: [bill({ total: 200, profit: 80, split: 'bank' })], purchases: [], customerPayments: [], supplierPayments: [], expenses: [], cashMovements: [], shifts: [] });
    expect(rec.expectedDrawer).toBe(0);
  });

  it('legacy bill with no electronicChannel is read as card, never as bank', () => {
    const legacy = bill({ total: 50, profit: 10, split: 'card' });
    delete (legacy as { electronicChannel?: unknown }).electronicChannel;
    const s = buildFinancialSummary({ ...empty, bills: [legacy] });
    expect(s.movement.receipts.sales.card).toBe(50);
    expect(s.movement.receipts.sales.bank).toBe(0);
  });

  it('T10/T11 credit sale adds sales + receivable, no receipt; later collection is a receipt, not a sale', () => {
    const credit = buildFinancialSummary({ ...empty, bills: [bill({ total: 300, profit: 100, split: 'credit' })] });
    expect(credit.sales.netSales).toBe(300);
    expect(credit.receivables.receivableAccrued).toBe(300);
    expect(credit.movement.receipts.total.total).toBe(0);
    const later = buildFinancialSummary({ ...empty, customerPayments: [customerPay(120, 'bank')] });
    expect(later.sales.netSales).toBe(0);
    expect(later.sales.invoiceCount).toBe(0);
    expect(later.movement.receipts.customerPayments.bank).toBe(120);
    expect(later.receivables.customerCollections).toBe(120);
  });

  it('T12-T15 supplier partial payments: purchase value, payable and payments stay separate and are not expenses', () => {
    const s = buildFinancialSummary({
      ...empty,
      purchases: [purchase(1000, 500, 'bank')],
      supplierPayments: [supplierPay(200, 'bank'), supplierPay(300, 'cash')],
    });
    expect(s.purchases.purchaseValue).toBe(1000);
    expect(s.purchases.payableAccrued).toBe(500);
    expect(s.purchases.supplierPayments).toBe(500);
    expect(s.profitability.operatingExpenses).toBe(0);
    expect(s.profitability.netOperatingProfit).toBe(0);
    // the initial 500 is counted once (as purchase payment), later 500 once (as supplier payment)
    expect(s.movement.payments.total.total).toBe(1000);
  });

  it('T16 expenses and supplier payments never change net sales', () => {
    const bills = [bill({ total: 1000, profit: 350, split: 'cash' })];
    const a = buildFinancialSummary({ ...empty, bills });
    const b = buildFinancialSummary({ ...empty, bills, expenses: [expense(80, 'cash')], supplierPayments: [supplierPay(500, 'cash')], purchases: [purchase(2000, 0)] });
    expect(b.sales.netSales).toBe(a.sales.netSales);
  });

  it('spec example: sales 1000, COGS 650, expenses 80, purchases 2000, supplier payment 500', () => {
    const s = buildFinancialSummary({
      ...empty,
      bills: [bill({ total: 1000, profit: 350, split: 'cash' })],
      expenses: [expense(80, 'cash')],
      purchases: [purchase(2000, 0)],
      supplierPayments: [supplierPay(500, 'cash')],
    });
    expect(s.profitability.costOfGoodsSold).toBe(650);
    expect(s.profitability.grossProfit).toBe(350);
    expect(s.profitability.netOperatingProfit).toBe(270);
    expect(s.purchases.purchaseValue).toBe(2000);
    expect(s.purchases.payableAccrued).toBe(2000);
    expect(s.movement.receipts.total.total).toBe(1000);
    expect(s.movement.payments.total.total).toBe(580);
    expect(s.movement.netFinancialMovement).toBe(420);
  });

  it('T19/T20/T21 partial return, full return and void adjust revenue, cost and profit', () => {
    const partial = bill({ total: 100, profit: 40, split: 'cash', returnedAmount: 25, returnedProfit: 10, status: 'partially_returned' });
    const full = bill({ total: 100, profit: 40, split: 'cash', returnedAmount: 100, returnedProfit: 40, status: 'returned' });
    const voided = bill({ total: 100, profit: 40, split: 'cash', returnedAmount: 100, returnedProfit: 40, status: 'voided' });
    const s = buildFinancialSummary({ ...empty, bills: [partial, full, voided] });
    expect(s.sales.netSales).toBe(75);
    expect(s.sales.returns).toBe(125);
    expect(s.profitability.grossProfit).toBe(30);
    expect(s.profitability.costOfGoodsSold).toBe(45);
    expect(s.sales.invoiceCount).toBe(2);
    expect(s.movement.receipts.sales.cash).toBe(75);
  });

  it('T22/T23 discount reduces net sales and profit; tax is reported separately and is not profit', () => {
    const b = bill({ total: 110, profit: 30, split: 'cash', subtotal: 120, discountAmount: 20, taxAmount: 10 });
    const s = buildFinancialSummary({ ...empty, bills: [b] });
    expect(s.sales.grossSales).toBe(120);
    expect(s.sales.discounts).toBe(20);
    expect(s.sales.netSales).toBe(100);
    expect(s.sales.taxCollected).toBe(10);
    expect(s.profitability.grossProfit).toBe(30);
    expect(s.profitability.costOfGoodsSold).toBe(70);
  });

  it('payments with no recorded method are reported as unspecified, not cash', () => {
    const s = buildFinancialSummary({ ...empty, customerPayments: [customerPay(40, undefined)], supplierPayments: [supplierPay(10, undefined)] });
    expect(s.movement.receipts.customerPayments.unspecified).toBe(40);
    expect(s.movement.receipts.customerPayments.cash).toBe(0);
    expect(s.movement.payments.supplierPayments.unspecified).toBe(10);
  });

  it('credit-method expense is recognised but is not an actual payment yet', () => {
    const s = buildFinancialSummary({ ...empty, expenses: [expense(60, 'credit')] });
    expect(s.profitability.operatingExpenses).toBe(60);
    expect(s.movement.payments.total.total).toBe(0);
  });

  it('T29 rounding stays at 2 decimals across many small amounts', () => {
    const expenses = Array.from({ length: 30 }, () => expense(0.1, 'cash'));
    expect(buildFinancialSummary({ ...empty, expenses }).profitability.operatingExpenses).toBe(3);
  });
});

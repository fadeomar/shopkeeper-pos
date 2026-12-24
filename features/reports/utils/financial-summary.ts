import { signedExpenseAmount, expenseCountDelta } from '@/lib/utils/expense-amount';
import type { ReturnEventRef } from '@/lib/utils/bill-returns';
import type { Bill, CustomerPayment, Expense, Purchase, SupplierPayment } from '@/types/domain';
import { getBillNetProfit, getBillNetTotal } from '@/features/bills/utils/bill-summary';
import { netSplitField, normalizeBillSplit } from '@/lib/utils/bill-split';
import { channelOf } from '@/lib/utils/payment-channel';
import { roundMoney } from '@/lib/utils/money';
import { localDateKey, recordDateKey } from '@/lib/utils/date';

/**
 * Single source of truth for the financial report formulas. Every figure is
 * derived from underlying events (invoices, payments, expenses); nothing is
 * read from current product prices, so historical results never move when the
 * catalogue changes.
 *
 * Keep these concepts SEPARATE (they are different questions):
 *   sales performance  netSales, grossSales, discounts, returns
 *   profitability      cogs (historical FIFO), grossProfit, operatingExpenses, netOperatingProfit
 *   purchases          purchaseValue (inventory bought) - NOT an expense
 *   money movement     receipts / payments by method, netFinancialMovement
 *   physical cash      cash column only (see accounting-reconciliation.ts)
 *
 * Rules enforced here:
 *   - A supplier payment is settlement of a payable, never an expense.
 *   - A customer debt collection is a receipt, never a sale.
 *   - The credit leg of a sale/purchase moves no money until it is paid.
 *   - An expense paid on 'credit' is recognised as an expense but is NOT an
 *     actual payment yet.
 *   - A payment with no recorded method is reported as `unspecified`, it is
 *     never silently counted as cash.
 */

export interface MethodTotals {
  cash: number;
  card: number;
  bank: number;
  other: number;
  unspecified: number;
  total: number;
}

export function emptyMethodTotals(): MethodTotals {
  return { cash: 0, card: 0, bank: 0, other: 0, unspecified: 0, total: 0 };
}

function add(totals: MethodTotals, key: keyof Omit<MethodTotals, 'total'>, amount: number): void {
  if (!(Math.abs(amount) > 0)) return;
  totals[key] = roundMoney(totals[key] + amount);
  totals.total = roundMoney(totals.total + amount);
}

function mergeTotals(...parts: MethodTotals[]): MethodTotals {
  const out = emptyMethodTotals();
  for (const p of parts) {
    out.cash = roundMoney(out.cash + p.cash);
    out.card = roundMoney(out.card + p.card);
    out.bank = roundMoney(out.bank + p.bank);
    out.other = roundMoney(out.other + p.other);
    out.unspecified = roundMoney(out.unspecified + p.unspecified);
    out.total = roundMoney(out.total + p.total);
  }
  return out;
}

type PaymentRecordMethod = 'cash' | 'card' | 'bank' | 'other' | undefined;

function bucketOf(bill: Bill): keyof SalesByMethod {
  if (bill.paymentMethod === 'card') return channelOf(bill) === 'bank' ? 'bank' : 'card';
  return bill.paymentMethod;
}

function methodKey(method: PaymentRecordMethod): keyof Omit<MethodTotals, 'total'> {
  return method ?? 'unspecified';
}

export interface FinancialSummaryInput {
  /** Already restricted to the reporting period (by createdAt). */
  bills: Bill[];
  purchases: Purchase[];
  customerPayments: CustomerPayment[];
  supplierPayments: SupplierPayment[];
  /** Already restricted to the reporting period (by expenseDate, else createdAt). */
  expenses: Expense[];
  /**
   * Refund events dated inside the period, from bills of ANY date. When given,
   * every bill in `bills` is counted at its full sale value and returns are
   * taken ONLY from these events, so a refund lands in the period it was paid
   * and a closed period never changes afterwards. When omitted, each bill is
   * counted net of its own returns (the older, sale-date basis).
   */
  returnEvents?: ReturnEventRef[];
}

export interface SalesByMethod {
  cash: number;
  card: number;
  bank: number;
  mixed: number;
  credit: number;
}

export interface FinancialSummary {
  sales: {
    grossSales: number;
    discounts: number;
    returns: number;
    /** grossSales - discounts - returns. Excludes tax collected. */
    netSales: number;
    taxCollected: number;
    invoiceCount: number;
    averageInvoice: number;
    /** Net sales including tax, by how each invoice was paid. */
    byPaymentMethod: SalesByMethod;
  };
  profitability: {
    costOfGoodsSold: number;
    grossProfit: number;
    operatingExpenses: number;
    expenseCount: number;
    netOperatingProfit: number;
    /** grossProfit / netSales, as a percentage (0 when there are no sales). */
    grossMarginPct: number;
  };
  purchases: {
    /** Inventory bought in the period, net of returns to supplier. */
    purchaseValue: number;
    /** Part of purchaseValue left unpaid at purchase time (a payable). */
    payableAccrued: number;
    /** Later payments to suppliers. Settlement, not expense and not purchase. */
    supplierPayments: number;
  };
  receivables: {
    /** Credit-sale amounts left unpaid at sale time, net of returns. */
    receivableAccrued: number;
    /** Later customer debt collections. Receipt, not a sale. */
    customerCollections: number;
  };
  movement: {
    receipts: { sales: MethodTotals; customerPayments: MethodTotals; total: MethodTotals };
    payments: {
      purchases: MethodTotals;
      supplierPayments: MethodTotals;
      expenses: MethodTotals;
      total: MethodTotals;
    };
    /** Actual receipts minus actual payments. NOT a profit figure. */
    netFinancialMovement: number;
    /** Bank-transfer receipts minus bank-transfer payments. NOT a bank balance. */
    netBankMovement: number;
    /** Cash receipts minus cash payments. Excludes the opening float. */
    netCashMovement: number;
  };
}

export function buildFinancialSummary(input: FinancialSummaryInput): FinancialSummary {
  // ---- sales & profitability -------------------------------------------
  let gross = 0;
  let discounts = 0;
  let returns = 0;
  let tax = 0;
  let netRevenue = 0;
  let netProfit = 0;
  let invoiceCount = 0;
  const salesReceipts = emptyMethodTotals();
  let receivableAccrued = 0;

  const byMethod: SalesByMethod = { cash: 0, card: 0, bank: 0, mixed: 0, credit: 0 };
  const eventMode = input.returnEvents !== undefined;

  // One bill (or refund) contributes `f` of its value. `profit` is passed in
  // because refunds carry their own profit figure.
  const contribute = (bill: Bill, f: number, profit: number, sale: boolean) => {
    const total = Number(bill.totalAmount) || 0;
    const subtotal = Number(bill.subtotal) || 0;
    const discount = Number(bill.discountAmount) || 0;
    const billTax = Number(bill.taxAmount) || 0;
    tax += billTax * f;
    netRevenue += (subtotal - discount) * f;
    netProfit += profit;
    byMethod[bucketOf(bill)] += total * f;
    add(salesReceipts, 'cash', (Number(bill.cashAmount) || 0) * f);
    add(salesReceipts, channelOf(bill), (Number(bill.cardAmount) || 0) * f);
    receivableAccrued += (Number(bill.creditAmount) || 0) * f;
    if (sale) {
      gross += subtotal;
      discounts += discount;
    } else {
      returns += (subtotal - discount) * -f;
    }
  };

  for (const raw of input.bills) {
    if (raw.status === 'voided') continue; // a void contributes nothing anywhere
    const bill = normalizeBillSplit(raw) as Bill;
    invoiceCount += 1;
    const total = Number(bill.totalAmount) || 0;
    if (eventMode) {
      contribute(bill, 1, Number(bill.totalProfit) || 0, true);
    } else {
      const ratio = total > 0 ? getBillNetTotal(bill) / total : 0;
      contribute(bill, ratio, getBillNetProfit(bill), true);
      returns += ((Number(bill.subtotal) || 0) - (Number(bill.discountAmount) || 0)) * (1 - ratio);
    }
  }
  for (const { bill: raw, event } of input.returnEvents ?? []) {
    if (raw.status === 'voided') continue;
    const bill = normalizeBillSplit(raw) as Bill;
    const total = Number(bill.totalAmount) || 0;
    const f = total > 0 ? -Math.min(1, event.amount / total) : 0;
    contribute(bill, f, -event.profit, false);
  }

  const netSales = roundMoney(netRevenue);
  const grossProfit = roundMoney(netProfit);
  const cogs = roundMoney(netRevenue - netProfit);

  // ---- expenses ----------------------------------------------------------
  let operatingExpenses = 0;
  const expensePayments = emptyMethodTotals();
  for (const e of input.expenses) {
    const amount = signedExpenseAmount(e);
    operatingExpenses += amount;
    // 'credit' = recognised but not yet paid: no money has moved.
    if (e.paymentMethod === 'cash') add(expensePayments, 'cash', amount);
    else if (e.paymentMethod === 'card') add(expensePayments, 'card', amount);
    else if (e.paymentMethod === 'bank') add(expensePayments, 'bank', amount);
  }

  // ---- purchases -----------------------------------------------------------
  let purchaseValue = 0;
  let payableAccrued = 0;
  const purchasePayments = emptyMethodTotals();
  for (const raw of input.purchases) {
    if (raw.status === 'voided') continue;
    const p = normalizeBillSplit(raw) as Purchase;
    purchaseValue += Math.max(0, p.totalAmount - (p.returnedAmount ?? 0));
    add(purchasePayments, 'cash', netSplitField(p, p.cashAmount));
    add(purchasePayments, channelOf(p), netSplitField(p, p.cardAmount));
    payableAccrued += netSplitField(p, p.creditAmount);
  }

  // ---- later settlements -----------------------------------------------------
  const customerReceipts = emptyMethodTotals();
  for (const p of input.customerPayments) add(customerReceipts, methodKey(p.paymentMethod), Number(p.amount) || 0);
  const supplierPaid = emptyMethodTotals();
  for (const p of input.supplierPayments) add(supplierPaid, methodKey(p.paymentMethod), Number(p.amount) || 0);

  const receiptsTotal = mergeTotals(salesReceipts, customerReceipts);
  const paymentsTotal = mergeTotals(purchasePayments, supplierPaid, expensePayments);

  return {
    sales: {
      grossSales: roundMoney(gross),
      discounts: roundMoney(discounts),
      returns: roundMoney(returns),
      netSales,
      taxCollected: roundMoney(tax),
      invoiceCount,
      averageInvoice: invoiceCount > 0 ? roundMoney(netSales / invoiceCount) : 0,
      byPaymentMethod: {
        cash: roundMoney(byMethod.cash),
        card: roundMoney(byMethod.card),
        bank: roundMoney(byMethod.bank),
        mixed: roundMoney(byMethod.mixed),
        credit: roundMoney(byMethod.credit),
      },
    },
    profitability: {
      costOfGoodsSold: cogs,
      grossProfit,
      operatingExpenses: roundMoney(operatingExpenses),
      expenseCount: Math.max(0, input.expenses.reduce((n, e) => n + expenseCountDelta(e), 0)),
      netOperatingProfit: roundMoney(grossProfit - operatingExpenses),
      grossMarginPct: netSales > 0 ? roundMoney((grossProfit / netSales) * 100) : 0,
    },
    purchases: {
      purchaseValue: roundMoney(purchaseValue),
      payableAccrued: roundMoney(payableAccrued),
      supplierPayments: supplierPaid.total,
    },
    receivables: {
      receivableAccrued: roundMoney(receivableAccrued),
      customerCollections: customerReceipts.total,
    },
    movement: {
      receipts: { sales: salesReceipts, customerPayments: customerReceipts, total: receiptsTotal },
      payments: {
        purchases: purchasePayments,
        supplierPayments: supplierPaid,
        expenses: expensePayments,
        total: paymentsTotal,
      },
      netFinancialMovement: roundMoney(receiptsTotal.total - paymentsTotal.total),
      netBankMovement: roundMoney(receiptsTotal.bank - paymentsTotal.bank),
      netCashMovement: roundMoney(receiptsTotal.cash - paymentsTotal.cash),
    },
  };
}

export interface DailyBreakdownRow {
  /** Local calendar day, YYYY-MM-DD. */
  date: string;
  invoiceCount: number;
  netSales: number;
  grossProfit: number;
  operatingExpenses: number;
  netOperatingProfit: number;
}

/**
 * One row per local calendar day that has sales or expenses, newest first.
 * Built from the same formulas as the period totals, so the rows always add up
 * to the headline figures.
 */
export function buildDailyBreakdown(input: Pick<FinancialSummaryInput, 'bills' | 'expenses' | 'returnEvents'>): DailyBreakdownRow[] {
  const days = new Map<string, { bills: Bill[]; expenses: Expense[]; events: ReturnEventRef[] }>();
  const bucket = (key: string) => {
    const existing = days.get(key);
    if (existing) return existing;
    const created = { bills: [] as Bill[], expenses: [] as Expense[], events: [] as ReturnEventRef[] };
    days.set(key, created);
    return created;
  };
  for (const bill of input.bills) bucket(localDateKey(new Date(bill.createdAt))).bills.push(bill);
  for (const ref of input.returnEvents ?? []) bucket(localDateKey(new Date(ref.event.at))).events.push(ref);
  for (const e of input.expenses) bucket(e.expenseDate || recordDateKey(e.createdAt)).expenses.push(e);
  return Array.from(days.entries())
    .map(([date, rows]) => {
      const s = buildFinancialSummary({ bills: rows.bills, purchases: [], customerPayments: [], supplierPayments: [], expenses: rows.expenses, returnEvents: input.returnEvents ? rows.events : undefined });
      return {
        date,
        invoiceCount: s.sales.invoiceCount,
        netSales: s.sales.netSales,
        grossProfit: s.profitability.grossProfit,
        operatingExpenses: s.profitability.operatingExpenses,
        netOperatingProfit: s.profitability.netOperatingProfit,
      };
    })
    .sort((a, b) => b.date.localeCompare(a.date));
}

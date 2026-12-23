import type {
  Bill,
  CashMovement,
  CustomerPayment,
  Expense,
  Purchase,
  Shift,
  SupplierPayment,
} from '@/types/domain';
import { roundMoney } from '@/lib/utils/money';
import { returnEventsInRange } from '@/lib/utils/bill-returns';
import { buildCashDrawerReconciliation } from '@/features/reports/utils/accounting-reconciliation';
import { buildFinancialSummary } from '@/features/reports/utils/financial-summary';
import {
  filterBillsForReport,
  filterByDateRange,
  filterExpensesForReport,
  getReportRange,
  summarizeReportCashMovements,
  summarizeReportExpenses,
  summarizeReportPurchases,
  type ReportFilters,
} from '@/features/reports/utils/report-summary';

export interface PeriodReportData {
  bills: Bill[];
  purchases: Purchase[];
  customerPayments: CustomerPayment[];
  supplierPayments: SupplierPayment[];
  expenses: Expense[];
  cashMovements: CashMovement[];
  shifts: Shift[];
}

/**
 * The ONE place a report period is computed. The Reports page and the Z report
 * both call this, so they can never show different numbers for the same period.
 *
 * Basis: sales and purchases are placed by their own date; a REFUND is placed
 * by the date it was paid (see lib/utils/bill-returns.ts), so an old sale
 * returned today reduces today, and a closed period never changes afterwards.
 * Voided bills are excluded from the period of the sale (voids are corrections).
 */
export function buildPeriodReport(data: PeriodReportData, filters: ReportFilters) {
  const { from, to } = getReportRange(filters);
  const inRange = <T extends { createdAt: string }>(rows: T[]): T[] =>
    rows.filter((row) => {
      const created = new Date(row.createdAt);
      if (from && created < from) return false;
      if (to && created >= to) return false;
      return true;
    });

  const bills = filterBillsForReport(data.bills, filters);
  const purchases = filterByDateRange(data.purchases, filters);
  const supplierPayments = filterByDateRange(data.supplierPayments, filters);
  const customerPayments = inRange(data.customerPayments);
  const expenses = filterExpensesForReport(data.expenses, filters);
  const cashMovements = inRange(data.cashMovements);
  const returnEvents = returnEventsInRange(data.bills, from, to);

  // A shift can open before midnight and still hold today's records: count any
  // shift that overlaps the window.
  // A cancelled (empty, opened-by-mistake) shift never held a float, so it must
  // not add its opening cash to the expected drawer.
  const shifts = data.shifts.filter((s) => {
    if (s.cancelledAt) return false;
    const opened = new Date(s.openedAt);
    const closed = s.closedAt ? new Date(s.closedAt) : new Date();
    if (from && closed <= from) return false;
    if (to && opened >= to) return false;
    return true;
  });

  const financial = buildFinancialSummary({
    bills,
    purchases,
    customerPayments,
    supplierPayments,
    expenses,
    returnEvents,
  });
  const reconciliation = buildCashDrawerReconciliation({
    bills,
    purchases,
    customerPayments,
    supplierPayments,
    expenses,
    cashMovements,
    shifts,
    returnEvents,
  });

  const sales = roundMoney(financial.sales.netSales + financial.sales.taxCollected);
  const salesView = {
    /** Net sales including tax, after refunds paid in the period. */
    sales,
    profit: financial.profitability.grossProfit,
    billCount: financial.sales.invoiceCount,
    averageBill: financial.sales.invoiceCount > 0 ? roundMoney(sales / financial.sales.invoiceCount) : 0,
    cashExpected: financial.movement.receipts.sales.cash,
    voidedBills: bills.filter((b) => b.status === 'voided').length,
    returnedBills: new Set(returnEvents.map((r) => r.bill.id)).size,
    byPayment: financial.sales.byPaymentMethod,
  };

  return {
    from,
    to,
    bills,
    purchases,
    supplierPayments,
    customerPayments,
    expenses,
    cashMovements,
    shifts,
    returnEvents,
    financial,
    reconciliation,
    salesView,
    purchaseSummary: summarizeReportPurchases(purchases, supplierPayments),
    expenseSummary: summarizeReportExpenses(expenses),
    cashSummary: summarizeReportCashMovements(cashMovements),
    customerPaymentsTotal: roundMoney(customerPayments.reduce((n, p) => n + (Number(p.amount) || 0), 0)),
  };
}

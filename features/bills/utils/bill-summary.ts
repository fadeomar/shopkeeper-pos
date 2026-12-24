import type { Bill, BillItem, BillStatus, PaymentMethod } from "@/types/domain";
import { netSplitField, normalizeBillSplit } from "@/lib/utils/bill-split";

export type BillDateFilter =
  | "all"
  | "today"
  | "yesterday"
  | "week"
  | "month"
  | "custom";
// "bank" is a bank-transfer bill: stored as paymentMethod "card" with
// electronicChannel "bank" (see lib/utils/payment-channel.ts).
export type PaymentFilter = "all" | PaymentMethod | "bank";
export type BillStatusFilter = "all" | BillStatus;

export interface BillFilters {
  query: string;
  dateFilter: BillDateFilter;
  paymentFilter: PaymentFilter;
  statusFilter: BillStatusFilter;
  cashierFilter: string;
  customFrom: string;
  customTo: string;
}

function startOfDay(date: Date) {
  const next = new Date(date);
  next.setHours(0, 0, 0, 0);
  return next;
}

function addDays(date: Date, days: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

function getDateRange(filter: BillFilters): { from?: Date; to?: Date } {
  const today = startOfDay(new Date());

  if (filter.dateFilter === "today")
    return { from: today, to: addDays(today, 1) };
  if (filter.dateFilter === "yesterday")
    return { from: addDays(today, -1), to: today };
  if (filter.dateFilter === "week")
    return { from: addDays(today, -6), to: addDays(today, 1) };
  if (filter.dateFilter === "month") {
    const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
    return { from: monthStart, to: addDays(today, 1) };
  }
  if (filter.dateFilter === "custom") {
    return {
      from: filter.customFrom
        ? startOfDay(new Date(filter.customFrom))
        : undefined,
      to: filter.customTo
        ? addDays(startOfDay(new Date(filter.customTo)), 1)
        : undefined,
    };
  }

  return {};
}

export function filterBills(bills: Bill[], filters: BillFilters) {
  const query = filters.query.trim().toLowerCase();
  const { from, to } = getDateRange(filters);

  return bills.filter((bill) => {
    if (filters.paymentFilter !== "all") {
      const isBank = bill.paymentMethod === "card" && bill.electronicChannel === "bank";
      if (filters.paymentFilter === "bank") {
        if (!isBank) return false;
      } else if (filters.paymentFilter === "card") {
        if (bill.paymentMethod !== "card" || isBank) return false;
      } else if (bill.paymentMethod !== filters.paymentFilter) {
        return false;
      }
    }

    if (filters.statusFilter !== "all" && bill.status !== filters.statusFilter) {
      return false;
    }

    if (filters.cashierFilter !== "all") {
      const cashier = bill.cashierName?.trim() || "__unknown__";
      if (cashier !== filters.cashierFilter) return false;
    }

    const created = new Date(bill.createdAt);
    if (from && created < from) return false;
    if (to && created >= to) return false;

    if (!query) return true;
    return [
      bill.billNumber,
      bill.customerName,
      bill.customerPhone,
      bill.cashierName,
      bill.paymentMethod,
    ]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(query));
  });
}

export function getBillNetTotal(bill: Bill): number {
  if (bill.status === "voided") return 0;
  return Math.max(0, bill.totalAmount - (bill.returnedAmount ?? 0));
}

export function getBillNetProfit(bill: Bill): number {
  if (bill.status === "voided") return 0;
  return bill.totalProfit - (bill.returnedProfit ?? 0);
}

export function getBillReturnedItemCount(items: BillItem[]): number {
  return items.reduce((sum, item) => sum + (item.quantityReturned ?? 0), 0);
}

export function getBillNetItemCount(bill: Bill): number {
  if (bill.status === "voided" || bill.status === "returned") return 0;
  const itemCount = Number(bill.itemCount) || 0;
  const total = Number(bill.totalAmount) || 0;
  if (itemCount <= 0) return 0;
  if (total <= 0) return itemCount;

  const netRatio = getBillNetTotal(bill) / total;
  return Math.max(0, Math.round(itemCount * netRatio));
}

export function summarizeBills(bills: Bill[]) {
  return bills.reduce(
    (summary, bill) => {
      const billWithSplit = normalizeBillSplit(bill) as Bill;
      summary.billCount += 1;
      summary.itemCount += getBillNetItemCount(billWithSplit);
      const netTotal = getBillNetTotal(billWithSplit);
      const netProfit = getBillNetProfit(billWithSplit);
      summary.totalSales += netTotal;
      summary.totalProfit += netProfit;
      // Revenue retained = cash kept + card collected, net of returns/voids.
      // Excludes the unpaid creditAmount portion (that's debt, not retained
      // revenue). Voided bills naturally yield 0 because returnedAmount =
      // totalAmount makes every netSplitField call return 0.
      summary.totalPaid +=
        netSplitField(billWithSplit, billWithSplit.cashAmount) +
        netSplitField(billWithSplit, billWithSplit.cardAmount);
      const bucket =
        billWithSplit.paymentMethod === "card" && billWithSplit.electronicChannel === "bank"
          ? "bank"
          : billWithSplit.paymentMethod;
      summary.byPayment[bucket] += netTotal;
      return summary;
    },
    {
      billCount: 0,
      itemCount: 0,
      totalSales: 0,
      totalProfit: 0,
      totalPaid: 0,
      byPayment: { cash: 0, card: 0, bank: 0, mixed: 0, credit: 0 } as Record<
        PaymentMethod | "bank",
        number
      >,
    },
  );
}

import type { Bill, ReturnEvent } from '@/types/domain';
import { normalizeBillSplit } from '@/lib/utils/bill-split';
import { roundMoney } from '@/lib/utils/money';

/**
 * Return events of a bill. New returns record their own event. A bill returned
 * before events existed has only cumulative `returnedAmount`, so it is treated
 * as ONE event at its last return time (the best date available; earlier
 * partial returns on a different day cannot be recovered). Voided bills have
 * no events: a void removes the sale itself.
 */
export function billReturnEvents(bill: Bill): ReturnEvent[] {
  if (bill.status === 'voided') return [];
  const events = bill.returnEvents ?? [];
  const recorded = events.reduce((n, e) => n + e.amount, 0);
  const recordedProfit = events.reduce((n, e) => n + e.profit, 0);
  const missing = roundMoney((Number(bill.returnedAmount) || 0) - recorded);
  if (missing <= 0.005) return events;
  // Returns the events do not cover (a bill returned before events existed, or
  // returned by an older app build): one event at the last return time.
  return [
    ...events,
    {
      id: `legacy_${bill.id}`,
      at: bill.lastReturnAt ?? bill.createdAt,
      amount: missing,
      profit: roundMoney((Number(bill.returnedProfit) || 0) - recordedProfit),
    },
  ];
}

export interface ReturnEventRef {
  bill: Bill;
  event: ReturnEvent;
}

/** Every return event dated inside [from, to), from bills of ANY date. */
export function returnEventsInRange(bills: Bill[], from?: Date, to?: Date): ReturnEventRef[] {
  const out: ReturnEventRef[] = [];
  for (const bill of bills) {
    for (const event of billReturnEvents(bill)) {
      const at = new Date(event.at);
      if (from && at < from) continue;
      if (to && at >= to) continue;
      out.push({ bill, event });
    }
  }
  return out;
}

/** How a refund splits across the original payment legs (proportional to the sale). */
export function refundLegs(bill: Bill, event: ReturnEvent): { cash: number; electronic: number; credit: number } {
  const b = normalizeBillSplit(bill);
  const total = Number(b.totalAmount) || 0;
  const f = total > 0 ? Math.min(1, event.amount / total) : 0;
  return {
    cash: roundMoney(b.cashAmount * f),
    electronic: roundMoney(b.cardAmount * f),
    credit: roundMoney(b.creditAmount * f),
  };
}

/**
 * What a customer actually paid and got back on a bill with returns. The sale
 * itself is never rewritten (the invoice snapshot keeps the original totals and
 * payment split); this only reads it together with the return events.
 *
 *   paidAtSale   cash + card/bank legs of the original sale
 *   refunded     part of the returns paid back through cash/card/bank
 *   debtReduced  part of the returns that reduced the credit (debt) leg instead
 *   netPaid      paidAtSale - refunded
 */
export function billRefundSummary(bill: Bill): {
  paidAtSale: number;
  refunded: number;
  debtReduced: number;
  netPaid: number;
} {
  const b = normalizeBillSplit(bill);
  const paidAtSale = roundMoney((Number(b.cashAmount) || 0) + (Number(b.cardAmount) || 0));
  let refunded = 0;
  let debtReduced = 0;
  for (const event of billReturnEvents(bill)) {
    const legs = refundLegs(bill, event);
    refunded += legs.cash + legs.electronic;
    debtReduced += legs.credit;
  }
  refunded = roundMoney(refunded);
  return {
    paidAtSale,
    refunded,
    debtReduced: roundMoney(debtReduced),
    netPaid: roundMoney(paidAtSale - refunded),
  };
}

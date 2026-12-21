import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { filterBillsForReport, getReportRange } from '@/features/reports/utils/report-summary';
import { buildDailyBreakdown, buildFinancialSummary } from '@/features/reports/utils/financial-summary';
import type { Bill, Expense } from '@/types/domain';

const ZONES = ['UTC', 'Asia/Gaza', 'America/New_York'];

describe.each(ZONES)('FIN-006 report periods (%s)', (zone) => {
  const originalTz = process.env.TZ;
  beforeEach(() => { process.env.TZ = zone; vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); process.env.TZ = originalTz; });

  const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m, d, h, min).toISOString();
  const bill = (id: string, createdAt: string): Bill => ({ id, createdAt, totalAmount: 10, subtotal: 10, status: 'finalized' } as Bill);
  const ids = (rows: Bill[]) => rows.map((b) => b.id).sort();

  it('start-inclusive / end-exclusive around midnight for today and yesterday', () => {
    vi.setSystemTime(new Date(2026, 11, 21, 15, 0));
    const rows = [
      bill('before', at(2026, 11, 20, 23, 59)),
      bill('start', at(2026, 11, 21, 0, 0)),
      bill('late', at(2026, 11, 21, 23, 59)),
      bill('next', at(2026, 11, 22, 0, 0)),
    ];
    expect(ids(filterBillsForReport(rows, { range: 'today', customFrom: '', customTo: '' }))).toEqual(['late', 'start']);
    expect(ids(filterBillsForReport(rows, { range: 'yesterday', customFrom: '', customTo: '' }))).toEqual(['before']);
  });

  it('last month and cross-year ranges', () => {
    vi.setSystemTime(new Date(2027, 0, 5, 10, 0)); // 5 Jan 2027
    const rows = [bill('dec1', at(2026, 11, 1, 0, 0)), bill('dec31', at(2026, 11, 31, 23, 59)), bill('jan1', at(2027, 0, 1, 0, 0))];
    expect(ids(filterBillsForReport(rows, { range: 'lastMonth', customFrom: '', customTo: '' }))).toEqual(['dec1', 'dec31']);
    expect(ids(filterBillsForReport(rows, { range: 'custom', customFrom: '2026-12-31', customTo: '2027-01-01' }))).toEqual(['dec31', 'jan1']);
    const { from, to } = getReportRange({ range: 'month', customFrom: '', customTo: '' });
    expect(from?.getDate()).toBe(1);
    expect(to?.getDate()).toBe(6);
  });

  it('daily breakdown rows add up to the period totals', () => {
    vi.setSystemTime(new Date(2026, 11, 21, 15, 0));
    const mk = (id: string, createdAt: string, total: number, profit: number): Bill => ({
      id, billNumber: id, createdAt, cashierName: 'c', paymentMethod: 'cash', subtotal: total, discountAmount: 0, taxAmount: 0,
      totalAmount: total, paidAmount: total, changeAmount: 0, cashAmount: total, cardAmount: 0, creditAmount: 0, totalProfit: profit, itemCount: 1, status: 'finalized',
    } as Bill);
    const bills = [mk('a', at(2026, 11, 20, 10), 100, 40), mk('b', at(2026, 11, 21, 9), 200, 50), mk('c', at(2026, 11, 21, 20), 50, 10)];
    const expenses: Expense[] = [{ id: 'e', category: 'other', amount: 30, paymentMethod: 'cash', expenseDate: '2026-12-21', createdAt: at(2026, 11, 21, 18) }];
    const rows = buildDailyBreakdown({ bills, expenses });
    expect(rows.map((r) => r.date)).toEqual(['2026-12-21', '2026-12-20']);
    const total = buildFinancialSummary({ bills, purchases: [], customerPayments: [], supplierPayments: [], expenses });
    expect(rows.reduce((s, r) => s + r.netSales, 0)).toBe(total.sales.netSales);
    expect(rows.reduce((s, r) => s + r.netOperatingProfit, 0)).toBe(total.profitability.netOperatingProfit);
    expect(rows[0]).toMatchObject({ invoiceCount: 2, netSales: 250, grossProfit: 60, operatingExpenses: 30, netOperatingProfit: 30 });
  });
});

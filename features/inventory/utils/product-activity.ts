import type { Bill, BillItem, BillItemCostAllocation, Product, StockMovement } from '@/types/domain';
import { filterBillsForReport, summarizeProductSales, type ReportFilters } from '@/features/reports/utils/report-summary';
import { getReportRange } from '@/features/reports/utils/report-summary';
import { roundMoney } from '@/lib/utils/money';

/**
 * Per-product activity for a period.
 *
 * Quantities are in the product's BASE unit (pieces, grams, or base pieces for
 * multi-unit products) so different sale units are never added together raw.
 * Sale-side figures belong to the sale date: sales made in the period, net of
 * any later returns of those sales. Voided invoices are excluded entirely
 * (their stock is restored, so they are neither a sale nor a return).
 * `currentStock` is live and deliberately separate from the period figures.
 */
export interface ProductActivity {
  currentStock: number;
  soldQty: number;
  returnedQty: number;
  netSoldQty: number;
  purchasedQty: number;
  netSales: number;
  costOfGoodsSold: number;
  grossProfit: number;
  invoiceCount: number;
  invoiceNumbers: string[];
}

export function summarizeProductActivity(input: {
  product: Product;
  bills: Bill[];
  billItems: BillItem[];
  allocations: BillItemCostAllocation[];
  /** Stock movements of this product only. */
  movements: StockMovement[];
  filters: ReportFilters;
}): ProductActivity {
  const { product, filters } = input;
  const rangeBills = filterBillsForReport(input.bills, filters).filter((b) => b.status !== 'voided');
  const billIds = new Set(rangeBills.map((b) => b.id));
  const items = input.billItems.filter((i) => i.originalProductId === product.id && billIds.has(i.billId));

  let sold = 0;
  let returned = 0;
  for (const item of items) {
    const base = item.saleType === 'weight' || item.saleType === 'multi_unit';
    sold += base ? item.baseQuantitySold ?? item.quantitySold : item.quantitySold;
    returned += base ? item.baseQuantityReturned ?? 0 : item.quantityReturned ?? 0;
  }

  const rows = summarizeProductSales(rangeBills, items, [product], input.allocations);
  const netSales = roundMoney(rows.reduce((s, r) => s + r.revenue, 0));
  const profit = roundMoney(rows.reduce((s, r) => s + r.profit, 0));
  const cost = roundMoney(rows.reduce((s, r) => s + (r.cost ?? 0), 0));

  const { from, to } = getReportRange(filters);
  const purchasedQty = input.movements
    .filter((m) => m.movementType === 'purchase' && m.quantityChange > 0)
    .filter((m) => {
      const at = new Date(m.createdAt);
      return !(from && at < from) && !(to && at >= to);
    })
    .reduce((s, m) => s + m.quantityChange, 0);

  const invoiceIds = new Set(items.map((i) => i.billId));
  return {
    currentStock: product.quantityInStock,
    soldQty: sold,
    returnedQty: returned,
    netSoldQty: Math.max(0, sold - returned),
    purchasedQty,
    netSales,
    costOfGoodsSold: cost,
    grossProfit: profit,
    invoiceCount: invoiceIds.size,
    invoiceNumbers: rangeBills.filter((b) => invoiceIds.has(b.id)).map((b) => b.billNumber),
  };
}

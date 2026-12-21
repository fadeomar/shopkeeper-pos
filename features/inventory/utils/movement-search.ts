import { db } from '@/lib/db/schema';
import type { Product, StockMovement, StockMovementType } from '@/types/domain';
import { parseDateKeyLocal } from '@/lib/utils/date';

/** Case/whitespace/Unicode-folded text for matching Arabic and English alike. */
export function foldSearchText(value: string | undefined): string {
  return (value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

export function matchProductIds(products: Product[], query: string): string[] {
  const q = foldSearchText(query);
  if (!q) return [];
  return products
    .filter((p) => [p.name, p.barcode, p.category].some((field) => foldSearchText(field).includes(q)))
    .map((p) => p.id);
}

export interface MovementQuery {
  text: string;
  /** Exact product (from the product picker). Overrides text product matching. */
  productId?: string;
  type: 'all' | StockMovementType;
  from: string; // local date key, inclusive
  to: string;
  limit?: number;
}

/**
 * Searches the WHOLE movement history, not just a visible page:
 *  - product name / barcode / category -> indexed lookup by productId
 *  - invoice or purchase number, note text -> note scan (only for text >= 2 chars)
 *  - supplier name -> purchases by supplier, then indexed lookup by referenceId
 * Results are capped (default 1000, newest first) to keep low-powered devices responsive.
 */
export async function queryStockMovements(query: MovementQuery, products: Product[]): Promise<StockMovement[]> {
  const limit = query.limit ?? 1000;
  const q = foldSearchText(query.text);
  const from = parseDateKeyLocal(query.from);
  const toExclusive = parseDateKeyLocal(query.to);
  if (toExclusive) toExclusive.setDate(toExclusive.getDate() + 1);

  const inRange = (m: StockMovement): boolean => {
    if (query.type !== 'all' && m.movementType !== query.type) return false;
    const at = new Date(m.createdAt);
    if (from && at < from) return false;
    if (toExclusive && at >= toExclusive) return false;
    return true;
  };

  const found = new Map<string, StockMovement>();
  const take = (rows: StockMovement[]) => {
    for (const m of rows) if (inRange(m)) found.set(m.id, m);
  };

  if (query.productId) {
    take(await db.stockMovements.where('productId').equals(query.productId).toArray());
  } else if (!q) {
    take(await db.stockMovements.orderBy('createdAt').reverse().limit(limit * 3).toArray());
  } else {
    const ids = matchProductIds(products, q);
    if (ids.length) take(await db.stockMovements.where('productId').anyOf(ids).toArray());
    if (q.length >= 2) {
      take(await db.stockMovements.filter((m) => foldSearchText(m.note).includes(q)).toArray());
      const purchaseIds = (
        await db.purchases.filter((p) => foldSearchText(p.supplierName).includes(q) || foldSearchText(p.purchaseNumber).includes(q)).toArray()
      ).map((p) => p.id);
      if (purchaseIds.length) take(await db.stockMovements.where('referenceId').anyOf(purchaseIds).toArray());
      const billIds = (await db.bills.filter((b) => foldSearchText(b.billNumber).includes(q)).toArray()).map((b) => b.id);
      if (billIds.length) take(await db.stockMovements.where('referenceId').anyOf(billIds).toArray());
    }
  }
  return Array.from(found.values())
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db/schema';
import { makeBillDraftItem, makeBillForm, makePurchaseDraftItem, makePurchaseForm } from '@/tests/helpers/builders';
import { resetTestDb, seedProduct, seedSettings } from '@/tests/helpers/db';
import { queryStockMovements } from '@/features/inventory/utils/movement-search';
import { summarizeProductActivity } from '@/features/inventory/utils/product-activity';

vi.mock('@/lib/services/subscription-service', () => ({ assertSubscriptionCanWrite: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/services/audit-service', () => ({ logAudit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/services/permission-service', () => ({
  assertPermission: vi.fn().mockResolvedValue(undefined),
  getCurrentPermissions: vi.fn().mockResolvedValue({
    canVoid: true, canReturn: true, canDiscount: true, canViewProfit: true, canEditCost: true,
    canExport: true, canManageSettings: true, canManageRolePermissions: true,
  }),
}));

const { createFinalizedBill, returnBillItem, voidBill } = await import('@/lib/services/billing-service');
const { createFinalizedPurchase } = await import('@/lib/services/purchase-service');

const all = { range: 'all' as const, customFrom: '', customTo: '' };
const noFilters = { text: '', type: 'all' as const, from: '', to: '' };

describe('inventory movement search (INV-002)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await resetTestDb();
    await seedSettings();
  });

  async function seed() {
    const shirt = await seedProduct({ id: 'shirt', name: 'Blue Cotton Shirt', barcode: '6290001', quantityInStock: 50, buyPrice: 10, sellPrice: 25 });
    const dress = await seedProduct({ id: 'dress', name: 'فستان سهرة', barcode: '6290002', quantityInStock: 20, buyPrice: 40, sellPrice: 90 });
    const sale = await createFinalizedBill({ items: [makeBillDraftItem(shirt, { quantity: 2 })], form: makeBillForm({ paidAmount: 50 }) });
    const buy = await createFinalizedPurchase({
      items: [makePurchaseDraftItem(dress, { quantity: 5, unitCost: 40 })],
      form: makePurchaseForm({ supplierName: 'Al Noor Textiles', paidAmount: 200 }),
    });
    const products = await db.products.toArray();
    return { products, sale, buy };
  }

  it('T31/T32/T34 finds movements by exact and partial English product name', async () => {
    const { products } = await seed();
    expect((await queryStockMovements({ ...noFilters, text: 'Blue Cotton Shirt' }, products)).every((m) => m.productId === 'shirt')).toBe(true);
    const partial = await queryStockMovements({ ...noFilters, text: '  cotton ' }, products);
    expect(partial.length).toBeGreaterThan(0);
    expect(partial.every((m) => m.productId === 'shirt')).toBe(true);
  });

  it('T33 finds movements by Arabic product name', async () => {
    const { products } = await seed();
    const rows = await queryStockMovements({ ...noFilters, text: 'فستان' }, products);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((m) => m.productId === 'dress')).toBe(true);
  });

  it('T35 finds by barcode', async () => {
    const { products } = await seed();
    const rows = await queryStockMovements({ ...noFilters, text: '6290002' }, products);
    expect(rows.every((m) => m.productId === 'dress')).toBe(true);
    expect(rows.length).toBeGreaterThan(0);
  });

  it('T36 invoice-number and supplier search still work', async () => {
    const { products, sale, buy } = await seed();
    const byInvoice = await queryStockMovements({ ...noFilters, text: sale.bill.billNumber }, products);
    expect(byInvoice.length).toBeGreaterThan(0);
    expect(byInvoice.every((m) => m.referenceId === sale.bill.id)).toBe(true);
    const bySupplier = await queryStockMovements({ ...noFilters, text: 'al noor' }, products);
    expect(bySupplier.map((m) => m.referenceId)).toContain(buy.purchase.id);
  });

  it('searches the whole history, not just the newest rows, and combines with filters', async () => {
    const { products } = await seed();
    for (let i = 0; i < 150; i++) {
      await db.stockMovements.add({ id: `fill-${i}`, productId: 'dress', movementType: 'adjustment', quantityChange: 1, referenceType: 'adjustment', referenceId: `a${i}`, createdAt: `2026-03-01T10:${String(i % 60).padStart(2, '0')}:00.000Z` });
    }
    const rows = await queryStockMovements({ ...noFilters, text: 'Blue Cotton' }, products);
    expect(rows.length).toBeGreaterThan(0); // older than 150 newer filler rows, still found
    const typed = await queryStockMovements({ ...noFilters, text: 'فستان', type: 'adjustment' }, products);
    expect(typed).toHaveLength(150);
    const dated = await queryStockMovements({ ...noFilters, text: 'فستان', type: 'adjustment', from: '2026-03-02' }, products);
    expect(dated).toHaveLength(0);
  });
});

describe('product activity (INV-001)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await resetTestDb();
    await seedSettings();
  });

  it('T37-T40: 100 in stock, 24 sold, 3 returned => sold 24, returned 3, net 21, stock 79; profit uses recorded cost', async () => {
    const product = await seedProduct({ id: 'p', name: 'Scarf', quantityInStock: 100, buyPrice: 5, sellPrice: 8 });
    const sale = await createFinalizedBill({ items: [makeBillDraftItem(product, { quantity: 24 })], form: makeBillForm({ paidAmount: 192 }) });
    await returnBillItem({ billId: sale.bill.id, itemId: sale.billItems[0].id, quantity: 3, reason: 'size' });
    // a voided invoice must count as neither a sale nor a return
    const fresh = (await db.products.get('p'))!;
    const voided = await createFinalizedBill({ items: [makeBillDraftItem(fresh, { quantity: 10 })], form: makeBillForm({ paidAmount: 80 }) });
    await voidBill({ billId: voided.bill.id, reason: 'mistake' });
    // catalogue cost edit must not change history
    await db.products.update('p', { buyPrice: 50 });

    const product2 = (await db.products.get('p'))!;
    const a = summarizeProductActivity({
      product: product2,
      bills: await db.bills.toArray(),
      billItems: await db.billItems.toArray(),
      allocations: await db.billItemCostAllocations.toArray(),
      movements: await db.stockMovements.where('productId').equals('p').toArray(),
      filters: all,
    });
    expect(a.soldQty).toBe(24);
    expect(a.returnedQty).toBe(3);
    expect(a.netSoldQty).toBe(21);
    expect(a.currentStock).toBe(79);
    expect(a.netSales).toBe(168);
    expect(a.costOfGoodsSold).toBe(105);
    expect(a.grossProfit).toBe(63);
    expect(a.invoiceCount).toBe(1);
  });

  it('a type/date filter is applied before the limit, so an old match is not hidden behind newer rows', async () => {
    const product = await seedProduct({ id: 'p-old', name: 'Old Thing' });
    await db.stockMovements.bulkAdd([
      { id: 'old-adj', productId: product.id, movementType: 'adjustment', quantityChange: 1, referenceType: 'manual', referenceId: 'x', createdAt: '2026-01-01T10:00:00.000Z' },
      ...Array.from({ length: 30 }, (_, n) => ({
        id: `new-${n}`, productId: product.id, movementType: 'sale' as const, quantityChange: -1, referenceType: 'bill' as const, referenceId: `b${n}`,
        createdAt: new Date(2026, 5, 1, 0, 0, n).toISOString(),
      })),
    ] as never);
    const rows = await queryStockMovements({ text: '', type: 'adjustment', from: '', to: '', limit: 5 }, [product]);
    expect(rows.map((m) => m.id)).toEqual(['old-adj']);
    // paging: limit+1 tells the screen there is more
    const page = await queryStockMovements({ text: '', type: 'sale', from: '', to: '', limit: 11 }, [product]);
    expect(page).toHaveLength(11);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db/schema';
import { makeBillDraftItem, makeBillForm, makePurchaseDraftItem, makePurchaseForm } from '@/tests/helpers/builders';
import { resetTestDb, seedProduct, seedSettings } from '@/tests/helpers/db';
import { buildFinancialSummary } from '@/features/reports/utils/financial-summary';
import { buildCashDrawerReconciliation } from '@/features/reports/utils/accounting-reconciliation';
import { calculateInventoryCostValue } from '@/lib/services/inventory-lot-service';

vi.mock('@/lib/services/subscription-service', () => ({ assertSubscriptionCanWrite: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/services/audit-service', () => ({ logAudit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/services/permission-service', () => ({
  assertPermission: vi.fn().mockResolvedValue(undefined),
  getCurrentPermissions: vi.fn().mockResolvedValue({
    canVoid: true, canReturn: true, canDiscount: true, canViewProfit: true, canEditCost: true,
    canExport: true, canManageSettings: true, canManageRolePermissions: true,
  }),
}));

const { createFinalizedBill, returnBillItem } = await import('@/lib/services/billing-service');
const { createFinalizedPurchase } = await import('@/lib/services/purchase-service');

// Real services + fake-indexeddb: purchases create FIFO lots, a bank-transfer
// sale consumes them, and the report util reads only stored historical records.
describe('financial flow: purchases -> FIFO sale (bank transfer) -> reports', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await resetTestDb();
    await seedSettings();
  });

  async function setup() {
    const product = await seedProduct({ id: 'shirt', quantityInStock: 0, buyPrice: 0, sellPrice: 50 });
    const p1 = await createFinalizedPurchase({
      items: [makePurchaseDraftItem(product, { quantity: 10, unitCost: 20 })],
      form: makePurchaseForm({ supplierName: 'Supplier A', paymentMethod: 'card', electronicChannel: 'bank', paidAmount: 200 }),
    });
    const fresh = (await db.products.get('shirt'))!;
    const p2 = await createFinalizedPurchase({
      items: [makePurchaseDraftItem(fresh, { quantity: 10, unitCost: 30 })],
      form: makePurchaseForm({ supplierName: 'Supplier A', paymentMethod: 'credit', paidAmount: 100 }),
    });
    const afterBuy = (await db.products.get('shirt'))!;
    const sale = await createFinalizedBill({
      items: [makeBillDraftItem(afterBuy, { quantity: 12, unitSellPrice: 50 })],
      form: makeBillForm({ paymentMethod: 'card', electronicChannel: 'bank', paidAmount: 600 }),
    });
    return { p1, p2, sale };
  }

  it('FIFO example: revenue 600, cost 260, profit 340, remaining stock 8 worth 240, unaffected by a later price edit', async () => {
    const { p1, p2, sale } = await setup();
    expect(p1.purchase.electronicChannel).toBe('bank');
    expect(p2.purchase.electronicChannel).toBeUndefined();
    expect(sale.bill.electronicChannel).toBe('bank');
    expect(sale.bill.cashAmount).toBe(0);
    expect(sale.bill.cardAmount).toBe(600);

    // catalogue price changes after the sale must not move history
    await db.products.update('shirt', { buyPrice: 99, sellPrice: 120 });

    const bills = await db.bills.toArray();
    const purchases = await db.purchases.toArray();
    const s = buildFinancialSummary({ bills, purchases, customerPayments: [], supplierPayments: [], expenses: [] });
    expect(s.sales.netSales).toBe(600);
    expect(s.profitability.costOfGoodsSold).toBe(260);
    expect(s.profitability.grossProfit).toBe(340);
    expect(s.purchases.purchaseValue).toBe(500);
    expect(s.purchases.payableAccrued).toBe(200); // p2 total 300, 100 paid
    expect(await calculateInventoryCostValue()).toBe(240);
    expect((await db.products.get('shirt'))!.quantityInStock).toBe(8);

    // bank sale and bank purchase payment never touch physical cash; the 100 deposit on p2 is cash
    expect(s.movement.receipts.sales.bank).toBe(600);
    expect(s.movement.receipts.sales.cash).toBe(0);
    expect(s.movement.payments.purchases.bank).toBe(200);
    expect(s.movement.payments.purchases.cash).toBe(100);
    const rec = buildCashDrawerReconciliation({ bills, purchases, customerPayments: [], supplierPayments: [], expenses: [], cashMovements: [], shifts: [] });
    expect(rec.salesCash).toBe(0);
    expect(rec.purchaseCashOut).toBe(100);
  });

  it('T19: a partial return of the bank sale reduces net sales, cost and bank receipts exactly once', async () => {
    const { sale } = await setup();
    await returnBillItem({ billId: sale.bill.id, itemId: sale.billItems[0].id, quantity: 2, reason: 'wrong size' });
    const bills = await db.bills.toArray();
    const s = buildFinancialSummary({ bills, purchases: [], customerPayments: [], supplierPayments: [], expenses: [] });
    // 2 of 12 units returned: revenue given back = 2 x 50 = 100
    expect(s.sales.netSales).toBe(500);
    expect(s.movement.receipts.sales.bank).toBe(500);
    expect(s.sales.returns).toBe(100);
    expect(s.profitability.grossProfit + s.profitability.costOfGoodsSold).toBe(500);
    expect((await db.products.get('shirt'))!.quantityInStock).toBe(10);
  });
});

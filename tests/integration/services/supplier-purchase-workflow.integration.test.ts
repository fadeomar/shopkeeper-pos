import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db/schema';
import { makeBillDraftItem, makeBillForm, makePurchaseDraftItem, makePurchaseForm } from '@/tests/helpers/builders';
import { resetTestDb, seedProduct, seedSettings } from '@/tests/helpers/db';
import { buildFinancialSummary } from '@/features/reports/utils/financial-summary';
import { buildCashDrawerReconciliation } from '@/features/reports/utils/accounting-reconciliation';

vi.mock('@/lib/services/subscription-service', () => ({ assertSubscriptionCanWrite: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/services/audit-service', () => ({ logAudit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/services/permission-service', () => ({
  assertPermission: vi.fn().mockResolvedValue(undefined),
  getCurrentPermissions: vi.fn().mockResolvedValue({
    canVoid: true, canReturn: true, canDiscount: true, canViewProfit: true, canEditCost: true,
    canExport: true, canManageSettings: true, canManageRolePermissions: true,
  }),
}));

const { createFinalizedPurchase } = await import('@/lib/services/purchase-service');
const { createFinalizedBill } = await import('@/lib/services/billing-service');
const { getSupplierLedger, getSupplierLedgerDetails, recordSupplierPayment } = await import('@/lib/services/supplier-ledger-service');
const { getCustomerLedger, recordCustomerPayment } = await import('@/lib/services/customer-ledger-service');

describe('supplier partial payments and purchase workflow (FIN-004, PUR-001)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await resetTestDb();
    await seedSettings();
  });

  it('T12-T14 / Scenario B: 1000 invoice, 500 bank at purchase, then 200, then 300 => 500, 300, 0 outstanding; each payment counted once', async () => {
    const product = await seedProduct({ id: 'a', quantityInStock: 0, buyPrice: 0, sellPrice: 20 });
    const { purchase } = await createFinalizedPurchase({
      items: [makePurchaseDraftItem(product, { quantity: 100, unitCost: 10 })],
      form: makePurchaseForm({ supplierName: 'Al Noor', paymentMethod: 'credit', electronicChannel: 'bank', paidAmount: 500 }),
    });
    // bank deposit: non-cash leg, never the drawer
    expect(purchase).toMatchObject({ totalAmount: 1000, cashAmount: 0, cardAmount: 500, creditAmount: 500, electronicChannel: 'bank' });

    const owed = async () => (await getSupplierLedger()).find((s) => s.key === purchase.supplierId)!.balanceOwed;
    expect(await owed()).toBe(500);
    await recordSupplierPayment({ supplierKey: purchase.supplierId!, supplierName: 'Al Noor', amount: 200, paymentMethod: 'bank' });
    expect(await owed()).toBe(300);
    await recordSupplierPayment({ supplierKey: purchase.supplierId!, supplierName: 'Al Noor', amount: 300, paymentMethod: 'cash' });
    expect(await owed()).toBe(0);

    const details = await getSupplierLedgerDetails(purchase.supplierId!);
    expect(details?.paymentRows).toHaveLength(2);
    expect(details?.purchases).toHaveLength(1);

    const purchases = await db.purchases.toArray();
    const supplierPayments = await db.supplierPayments.toArray();
    const s = buildFinancialSummary({ bills: [], purchases, customerPayments: [], supplierPayments, expenses: [] });
    expect(s.purchases.purchaseValue).toBe(1000);
    expect(s.purchases.supplierPayments).toBe(500);
    expect(s.profitability.operatingExpenses).toBe(0);
    expect(s.profitability.netOperatingProfit).toBe(0);
    expect(s.movement.payments.total.total).toBe(1000); // 500 at purchase + 500 later, no double count
    expect(s.movement.payments.total.bank).toBe(700);
    expect(s.movement.payments.total.cash).toBe(300);

    const rec = buildCashDrawerReconciliation({ bills: [], purchases, customerPayments: [], supplierPayments, expenses: [], cashMovements: [], shifts: [] });
    expect(rec.purchaseCashOut).toBe(0);
    expect(rec.supplierCashOut).toBe(300);
  });

  it('T41-T45: supplier chosen once; same supplier is reused, not duplicated; product bought from two suppliers keeps both histories', async () => {
    const product = await seedProduct({ id: 'a', name: 'Jeans', quantityInStock: 0, buyPrice: 0, sellPrice: 60 });
    const first = await createFinalizedPurchase({
      items: [makePurchaseDraftItem(product, { quantity: 4, unitCost: 30 })],
      form: makePurchaseForm({ supplierName: 'Supplier One', paidAmount: 120 }),
    });
    const fresh = (await db.products.get('a'))!;
    await createFinalizedPurchase({
      items: [makePurchaseDraftItem(fresh, { quantity: 4, unitCost: 35 })],
      form: makePurchaseForm({ supplierName: 'Supplier Two', paidAmount: 140 }),
    });
    await createFinalizedPurchase({
      items: [makePurchaseDraftItem((await db.products.get('a'))!, { quantity: 1, unitCost: 31 })],
      form: makePurchaseForm({ supplierName: '  supplier one ', paidAmount: 31 }),
    });
    const suppliers = await db.suppliers.toArray();
    expect(suppliers).toHaveLength(2); // "supplier one" reuses the existing record
    // changing the product's default supplier never rewrites past purchases
    await db.products.update('a', { supplierName: 'Somebody Else' });
    expect((await db.purchases.get(first.purchase.id))!.supplierName).toBe('Supplier One');
    const lots = await db.inventoryLots.where('productId').equals('a').toArray();
    expect(lots.map((l) => l.unitCost).sort()).toEqual([30, 31, 35]);
  });

  it('T10/T11 credit sale then later bank collection: receivable drops, sales unchanged', async () => {
    const product = await seedProduct({ id: 'a', quantityInStock: 10, buyPrice: 5, sellPrice: 20 });
    const { bill } = await createFinalizedBill({
      items: [makeBillDraftItem(product, { quantity: 5 })],
      form: makeBillForm({ paymentMethod: 'credit', customerName: 'Sara', customerPhone: '0599000111', paidAmount: 20, electronicChannel: 'bank' }),
    });
    expect(bill).toMatchObject({ totalAmount: 100, cashAmount: 0, cardAmount: 20, creditAmount: 80, electronicChannel: 'bank' });
    const row = (await getCustomerLedger()).find((c) => c.name === 'Sara')!;
    expect(row.balanceDue).toBe(80);
    await recordCustomerPayment({ customerKey: row.key, customerName: 'Sara', customerPhone: '0599000111', amount: 50, paymentMethod: 'bank' });
    expect((await getCustomerLedger()).find((c) => c.name === 'Sara')!.balanceDue).toBe(30);
    const s = buildFinancialSummary({ bills: await db.bills.toArray(), purchases: [], customerPayments: await db.customerPayments.toArray(), supplierPayments: [], expenses: [] });
    expect(s.sales.netSales).toBe(100);
    expect(s.movement.receipts.total.bank).toBe(70);
    expect(s.movement.receipts.total.cash).toBe(0);
    expect(s.receivables.receivableAccrued).toBe(80);
  });
});

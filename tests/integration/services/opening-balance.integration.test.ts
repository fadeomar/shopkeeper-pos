import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db/schema';
import { getSyncQueueId } from '@/lib/services/sync-queue-service';
import { makeBillDraftItem, makeBillForm } from '@/tests/helpers/builders';
import { resetTestDb, seedProduct, seedSettings } from '@/tests/helpers/db';
import { buildFinancialSummary } from '@/features/reports/utils/financial-summary';

vi.mock('@/lib/services/subscription-service', () => ({ assertSubscriptionCanWrite: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/services/audit-service', () => ({ logAudit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/services/permission-service', () => ({
  assertPermission: vi.fn().mockResolvedValue(undefined),
  getCurrentPermissions: vi.fn().mockResolvedValue({
    canVoid: true, canReturn: true, canDiscount: true, canViewProfit: true, canEditCost: true,
    canExport: true, canManageSettings: true, canManageRolePermissions: true,
  }),
}));

const { createFinalizedBill } = await import('@/lib/services/billing-service');
const { customerRepo, supplierRepo } = await import('@/lib/db/repositories');
const {
  getCustomerLedger, getCustomerLedgerDetails, recordCustomerPayment, setCustomerOpeningBalance,
} = await import('@/lib/services/customer-ledger-service');
const {
  getSupplierLedger, recordSupplierPayment, setSupplierOpeningBalance,
} = await import('@/lib/services/supplier-ledger-service');
const { logAudit } = await import('@/lib/services/audit-service');

async function makeCustomer() {
  const created = await customerRepo.findOrCreate({ name: 'Old Debtor', phone: '0599000111' });
  return created!.customer;
}
async function makeSupplier() {
  const created = await supplierRepo.findOrCreate({ name: 'Old Supplier', phone: '0599000222' });
  return created!.supplier;
}

describe('opening balances (ONB-001)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await resetTestDb();
    await seedSettings();
  });

  it('customer: opening debt shows in the balance, payments reduce it, and new credit adds to it', async () => {
    const customer = await makeCustomer();
    await db.customers.put(customer);
    await setCustomerOpeningBalance({ customerId: customer.id, amount: 300, asOfDate: '2026-01-01', note: 'Paper ledger' });

    const row = (await getCustomerLedger()).find((r) => r.key === customer.id)!;
    expect(row).toMatchObject({ openingBalance: 300, openingBalanceDate: '2026-01-01', balanceDue: 300, creditSales: 0 });

    await recordCustomerPayment({ customerKey: customer.id, customerName: customer.name, amount: 100, paymentMethod: 'bank' });
    const after = (await getCustomerLedger()).find((r) => r.key === customer.id)!;
    expect(after.balanceDue).toBe(200);

    const product = await seedProduct({ quantityInStock: 10, sellPrice: 10 });
    await createFinalizedBill({
      items: [makeBillDraftItem(product, { quantity: 2, unitSellPrice: 10 })],
      form: makeBillForm({ paymentMethod: 'credit', paidAmount: 0, customerName: 'Old Debtor', customerPhone: '0599000111' }),
    });
    const final = await getCustomerLedgerDetails(customer.id);
    expect(final?.balanceDue).toBe(220);
    expect(final?.openingBalance).toBe(300);
  });

  it('supplier: opening payable shows in the balance and supplier payments settle it', async () => {
    const supplier = await makeSupplier();
    await setSupplierOpeningBalance({ supplierId: supplier.id, amount: 500, asOfDate: '2026-01-01' });
    const owed = async () => (await getSupplierLedger()).find((r) => r.key === supplier.id)!.balanceOwed;
    expect(await owed()).toBe(500);
    await recordSupplierPayment({ supplierKey: supplier.id, supplierName: supplier.name, amount: 200, paymentMethod: 'bank' });
    expect(await owed()).toBe(300);
    await recordSupplierPayment({ supplierKey: supplier.id, supplierName: supplier.name, amount: 300, paymentMethod: 'cash' });
    expect(await owed()).toBe(0);
  });

  it('is set once: a second attempt is rejected and the first value is kept', async () => {
    const customer = await makeCustomer();
    await setCustomerOpeningBalance({ customerId: customer.id, amount: 300, asOfDate: '2026-01-01' });
    await expect(
      setCustomerOpeningBalance({ customerId: customer.id, amount: 999, asOfDate: '2026-02-01' }),
    ).rejects.toMatchObject({ code: 'OPENING_BALANCE_ALREADY_SET' });
    expect((await db.customers.get(customer.id))?.openingBalance).toBe(300);

    const supplier = await makeSupplier();
    await setSupplierOpeningBalance({ supplierId: supplier.id, amount: 50, asOfDate: '2026-01-01' });
    await expect(
      setSupplierOpeningBalance({ supplierId: supplier.id, amount: 60, asOfDate: '2026-01-01' }),
    ).rejects.toMatchObject({ code: 'OPENING_BALANCE_ALREADY_SET' });
  });

  it('rejects zero, negative, non-numeric amounts, bad dates and unknown parties', async () => {
    const customer = await makeCustomer();
    for (const amount of [0, -5, Number.NaN]) {
      await expect(
        setCustomerOpeningBalance({ customerId: customer.id, amount, asOfDate: '2026-01-01' }),
      ).rejects.toMatchObject({ code: 'OPENING_BALANCE_INVALID' });
    }
    await expect(
      setCustomerOpeningBalance({ customerId: customer.id, amount: 10, asOfDate: '01/01/2026' }),
    ).rejects.toMatchObject({ code: 'OPENING_BALANCE_INVALID' });
    await expect(
      setCustomerOpeningBalance({ customerId: 'missing', amount: 10, asOfDate: '2026-01-01' }),
    ).rejects.toMatchObject({ code: 'CUSTOMER_REQUIRED' });
    await expect(
      setSupplierOpeningBalance({ supplierId: 'missing', amount: 10, asOfDate: '2026-01-01' }),
    ).rejects.toMatchObject({ code: 'SUPPLIER_REQUIRED' });
    expect((await db.customers.get(customer.id))?.openingBalance).toBeUndefined();
  });

  it('queues exactly one sync job, audits it, and does not touch sales, profit, cash or expenses', async () => {
    const customer = await makeCustomer();
    const supplier = await makeSupplier();
    await db.syncQueue.clear();
    await setCustomerOpeningBalance({ customerId: customer.id, amount: 300, asOfDate: '2026-01-01' });
    await setSupplierOpeningBalance({ supplierId: supplier.id, amount: 500, asOfDate: '2026-01-01' });

    expect(await db.syncQueue.get(getSyncQueueId('customer', customer.id))).toBeTruthy();
    expect(await db.syncQueue.get(getSyncQueueId('supplier', supplier.id))).toBeTruthy();
    expect(await db.syncQueue.count()).toBe(2);
    expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'opening_balance', category: 'customer' }));
    expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'opening_balance', category: 'supplier' }));

    // Nothing the reports read changes: no bills, purchases, payments, expenses or cash rows exist.
    expect(await db.bills.count()).toBe(0);
    expect(await db.purchases.count()).toBe(0);
    expect(await db.customerPayments.count()).toBe(0);
    expect(await db.supplierPayments.count()).toBe(0);
    expect(await db.expenses.count()).toBe(0);
    const s = buildFinancialSummary({ bills: [], purchases: [], customerPayments: [], supplierPayments: [], expenses: [] });
    expect(s.sales.netSales).toBe(0);
    expect(s.profitability.netOperatingProfit).toBe(0);
    expect(s.movement.netFinancialMovement).toBe(0);
  });

  it('records are untouched for parties with no opening balance (backward compatible)', async () => {
    const customer = await makeCustomer();
    const row = (await getCustomerLedger()).find((r) => r.key === customer.id)!;
    expect(row.openingBalance).toBe(0);
    expect(row.balanceDue).toBe(0);
  });
});

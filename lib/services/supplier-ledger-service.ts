import { AppError, AppErrorCode } from '@/lib/errors/app-error';
import { db } from '@/lib/db/schema';
import { SETTINGS_ID } from '@/lib/db/repositories';
import { nowIso } from '@/lib/utils/date';
import { createId } from '@/lib/utils/id';
import { buildSyncQueueItem } from '@/lib/services/sync-queue-service';
import { logAudit } from '@/lib/services/audit-service';
import { normalizeSupplierKey } from '@/lib/utils/supplier-key';
import { netSplitField, normalizeBillSplit } from '@/lib/utils/bill-split';
import type { Purchase, Supplier, SupplierPayment } from '@/types/domain';
import { assertPermission } from '@/lib/services/permission-service';
import { roundMoney } from '@/lib/utils/money';
import { applyOpeningBalanceEntry, isValidDateKey, type OpeningBalanceEntry } from '@/lib/utils/opening-balance';
import { assertSubscriptionCanWrite } from '@/lib/services/subscription-service';

/**
 * Buy-side ledger row, mirror of CustomerLedgerRow.
 *
 *   creditPurchases — sum of creditAmount across this supplier's purchases
 *                     (gross, net of returns). This is what we owe AT THE
 *                     TIME OF PURCHASE before any payments.
 *   paidOnPurchases — cash + card paid up-front on each purchase (net of
 *                     returns).
 *   payments        — subsequent SupplierPayment rows (debt settlement).
 *   balanceOwed     — creditPurchases − payments. Positive means we owe;
 *                     negative means the supplier owes us (we overpaid /
 *                     they owe a refund).
 */
export interface SupplierLedgerRow {
  key: string;
  name: string;
  phone?: string;
  totalPurchases: number;     // gross net-of-return cost across all purchases
  creditPurchases: number;    // net unpaid portion at sale time (sum of creditAmount net of returns)
  paidOnPurchases: number;    // up-front cash+card paid at purchase (net of returns)
  payments: number;           // debt-settlement payments after purchase
  openingBalance: number;     // debt carried over from before the app (0 when none)
  openingBalanceDate?: string;
  // True once an opening balance was recorded (even if later corrected to 0).
  openingBalanceIsSet: boolean;
  openingBalanceHistory: OpeningBalanceEntry[];
  // Competing entries from different devices await a correction.
  openingBalanceNeedsReview: boolean;
  balanceOwed: number;        // = creditPurchases + openingBalance − payments
  purchaseCount: number;
  lastActivityAt: string;
}

export interface SupplierLedgerDetails extends SupplierLedgerRow {
  purchases: Purchase[];
  paymentRows: SupplierPayment[];
}

function buildLegacyKeyToSupplierId(suppliers: Supplier[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const supplier of suppliers) {
    const key = normalizeSupplierKey({ name: supplier.name, phone: supplier.phone });
    if (key) map.set(key, supplier.id);
  }
  return map;
}

function canonicalPurchaseKey(purchase: Purchase, legacyToSupplierId: Map<string, string>): string {
  if (purchase.supplierId) return purchase.supplierId;
  const legacy = normalizeSupplierKey({ name: purchase.supplierName, phone: purchase.supplierPhone });
  if (!legacy) return '';
  return legacyToSupplierId.get(legacy) ?? legacy;
}

function canonicalPaymentKey(payment: SupplierPayment, legacyToSupplierId: Map<string, string>): string {
  return legacyToSupplierId.get(payment.supplierKey) ?? payment.supplierKey;
}

function createEmptyRow(key: string, name = 'Unknown supplier', phone?: string): SupplierLedgerRow {
  return {
    key,
    name,
    phone,
    totalPurchases: 0,
    creditPurchases: 0,
    paidOnPurchases: 0,
    payments: 0,
    openingBalance: 0,
    openingBalanceIsSet: false,
    openingBalanceHistory: [],
    openingBalanceNeedsReview: false,
    balanceOwed: 0,
    purchaseCount: 0,
    lastActivityAt: '',
  };
}

function updateRowFromPurchase(row: SupplierLedgerRow, purchase: Purchase): SupplierLedgerRow {
  // Purchases share the bill-split shape, so the existing helpers apply.
  // We just rename "credit" semantically — for purchases, credit means
  // "owed to supplier" rather than "owed by customer".
  const withSplit = normalizeBillSplit(purchase);
  const netCredit = netSplitField(withSplit, withSplit.creditAmount);
  const netCashAtPurchase = netSplitField(withSplit, withSplit.cashAmount);
  const netCardAtPurchase = netSplitField(withSplit, withSplit.cardAmount);
  const netPaid = netCashAtPurchase + netCardAtPurchase;
  return {
    ...row,
    name: purchase.supplierName?.trim() || row.name,
    phone: purchase.supplierPhone?.trim() || row.phone,
    totalPurchases: row.totalPurchases + netCredit + netPaid,
    creditPurchases: row.creditPurchases + netCredit,
    paidOnPurchases: row.paidOnPurchases + netPaid,
    purchaseCount: row.purchaseCount + 1,
    lastActivityAt: purchase.createdAt > row.lastActivityAt ? purchase.createdAt : row.lastActivityAt,
  };
}

function updateRowFromPayment(row: SupplierLedgerRow, payment: SupplierPayment): SupplierLedgerRow {
  return {
    ...row,
    name: payment.supplierName || row.name,
    phone: payment.supplierPhone || row.phone,
    payments: row.payments + payment.amount,
    lastActivityAt: payment.createdAt > row.lastActivityAt ? payment.createdAt : row.lastActivityAt,
  };
}

function buildSupplierLedger(
  purchases: Purchase[],
  payments: SupplierPayment[],
  suppliers: Supplier[],
): SupplierLedgerRow[] {
  const legacyToSupplierId = buildLegacyKeyToSupplierId(suppliers);
  const suppliersById = new Map(suppliers.map((s) => [s.id, s]));
  const rows = new Map<string, SupplierLedgerRow>();

  for (const supplier of suppliers) {
    rows.set(supplier.id, {
      ...createEmptyRow(supplier.id, supplier.name, supplier.phone),
      openingBalance: supplier.openingBalance ?? 0,
      openingBalanceDate: supplier.openingBalanceDate,
      openingBalanceIsSet: supplier.openingBalance !== undefined,
      openingBalanceHistory: supplier.openingBalanceHistory ?? [],
      openingBalanceNeedsReview: Boolean(supplier.openingBalanceNeedsReview),
    });
  }

  for (const purchase of purchases) {
    if (purchase.status === 'voided') continue;
    const key = canonicalPurchaseKey(purchase, legacyToSupplierId);
    if (!key) continue;
    const supplier = suppliersById.get(key);
    const row = rows.get(key) ?? createEmptyRow(
      key,
      supplier?.name || purchase.supplierName || 'Unknown supplier',
      supplier?.phone || purchase.supplierPhone,
    );
    rows.set(key, updateRowFromPurchase(row, purchase));
  }

  for (const payment of payments) {
    const key = canonicalPaymentKey(payment, legacyToSupplierId);
    const supplier = suppliersById.get(key);
    const row = rows.get(key) ?? createEmptyRow(
      key,
      supplier?.name || payment.supplierName,
      supplier?.phone || payment.supplierPhone,
    );
    rows.set(key, updateRowFromPayment(row, payment));
  }

  return Array.from(rows.values())
    .map((row) => ({
      ...row,
      balanceOwed: row.creditPurchases + row.openingBalance - row.payments,
    }))
    .sort(
      (a, b) =>
        b.balanceOwed - a.balanceOwed ||
        b.lastActivityAt.localeCompare(a.lastActivityAt) ||
        a.name.localeCompare(b.name),
    );
}

/**
 * List every supplier with their running balance. Suppliers that exist in the
 * directory but have no activity yet still appear (with zero balances and an
 * empty lastActivityAt) — symmetric with the customer ledger.
 */
export async function getSupplierLedger(): Promise<SupplierLedgerRow[]> {
  const [purchases, payments, suppliers] = await Promise.all([
    db.purchases.toArray(),
    db.supplierPayments.toArray(),
    db.suppliers.toArray(),
  ]);
  return buildSupplierLedger(purchases, payments, suppliers);
}

export async function getSupplierLedgerDetails(
  supplierKey: string,
): Promise<SupplierLedgerDetails | null> {
  const [purchases, payments, suppliers] = await Promise.all([
    db.purchases.toArray(),
    db.supplierPayments.toArray(),
    db.suppliers.toArray(),
  ]);

  const ledger = buildSupplierLedger(purchases, payments, suppliers);
  const row = ledger.find((item) => item.key === supplierKey);
  if (!row) return null;

  const legacyToSupplierId = buildLegacyKeyToSupplierId(suppliers);

  const supplierPurchases = purchases
    .filter((purchase) => purchase.status !== 'voided')
    .filter((purchase) => canonicalPurchaseKey(purchase, legacyToSupplierId) === supplierKey)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const supplierPaymentRows = payments
    .filter((payment) => canonicalPaymentKey(payment, legacyToSupplierId) === supplierKey)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  return { ...row, purchases: supplierPurchases, paymentRows: supplierPaymentRows };
}

/**
 * Record a payment we made to a supplier against their debt — mirror of
 * recordCustomerPayment with two important differences:
 *
 * 1. shiftId is set automatically when a shift is open on this device, so
 *    the cash leaves the drawer for end-of-shift reconciliation.
 * 2. Overpayment is allowed but the UI surface (supplier ledger workspace)
 *    nudges the cashier with a confirmation banner.
 */
export async function recordSupplierPayment(input: {
  supplierKey: string;
  supplierName: string;
  supplierPhone?: string;
  amount: number;
  note?: string;
  paymentMethod?: SupplierPayment['paymentMethod'];
}): Promise<SupplierPayment> {
  await assertSubscriptionCanWrite();
  const amount = Number(input.amount);
  if (!input.supplierKey) throw new AppError(AppErrorCode.SUPPLIER_REQUIRED);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new AppError(AppErrorCode.PAYMENT_AMOUNT_INVALID);
  }

  const now = nowIso();
  const paymentMethod = input.paymentMethod ?? 'cash';
  const [settings, activeShift] = await Promise.all([
    db.settings.get(SETTINGS_ID),
    db.shifts.where('status').equals('open').first(),
  ]);
  if (settings?.requireShift && paymentMethod === 'cash' && !activeShift) {
    throw new AppError(AppErrorCode.SHIFT_REQUIRED_FOR_CASH_ACTION);
  }

  const payment: SupplierPayment = {
    id: createId('supp_pay'),
    supplierKey: input.supplierKey,
    supplierName: input.supplierName.trim() || 'Supplier',
    supplierPhone: input.supplierPhone?.trim() || undefined,
    amount,
    note: input.note?.trim() || undefined,
    paymentMethod,
    createdAt: now,
    shiftId: activeShift?.id,
    syncStatus: 'pending',
  };

  await db.transaction('rw', [db.supplierPayments, db.syncQueue], async () => {
    await db.supplierPayments.add(payment);
    await db.syncQueue.put(
      buildSyncQueueItem({
        entity: 'supplierPayment',
        entityId: payment.id,
        operation: 'create',
      }),
    );
  });

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('shopkeeper:sync-requested'));
  }

  void logAudit({
    category: 'supplier',
    action: 'payment',
    entityId: input.supplierKey,
    entityLabel: payment.supplierName,
    summary: `${amount} (${payment.paymentMethod})`,
    reason: payment.note,
    shiftId: payment.shiftId,
  });

  return payment;
}

/**
 * Record, or correct, what we already owed a supplier before the shop started
 * using the app. Same rules as the customer version: the first entry needs an
 * amount above zero, later entries are reasoned corrections appended to the
 * history (version bumped so a stale device cannot roll them back). It is not
 * a purchase: no stock, cost or cash moves.
 */
async function writeSupplierOpeningBalance(
  input: {
    supplierId: string;
    amount: number;
    asOfDate: string; // YYYY-MM-DD
    note?: string;
    reason?: string;
  },
  mode: 'set' | 'correct',
): Promise<Supplier> {
  await assertSubscriptionCanWrite();
  await assertPermission('canEditCost');
  const amount = roundMoney(Number(input.amount));
  if (!input.supplierId) throw new AppError(AppErrorCode.SUPPLIER_REQUIRED);
  const minimum = mode === 'set' ? 0.005 : 0;
  if (!Number.isFinite(amount) || amount < minimum || !isValidDateKey(input.asOfDate)) {
    throw new AppError(AppErrorCode.OPENING_BALANCE_INVALID);
  }
  if (mode === 'correct' && !input.reason?.trim()) {
    throw new AppError(AppErrorCode.OPENING_BALANCE_REASON_REQUIRED);
  }

  const now = nowIso();
  const { updated, previous } = await db.transaction('rw', [db.suppliers, db.syncQueue], async () => {
    const existing = await db.suppliers.get(input.supplierId);
    if (!existing) throw new AppError(AppErrorCode.SUPPLIER_REQUIRED);
    if (mode === 'set' && existing.openingBalance !== undefined) {
      throw new AppError(AppErrorCode.OPENING_BALANCE_ALREADY_SET);
    }
    if (mode === 'correct' && existing.openingBalance === undefined) {
      throw new AppError(AppErrorCode.OPENING_BALANCE_NOT_SET);
    }
    const next: Supplier = {
      ...applyOpeningBalanceEntry(existing, { ...input, amount }, now),
      updatedAt: now,
      syncStatus: 'pending',
      lastSyncError: undefined,
    };
    await db.suppliers.put(next);
    await db.syncQueue.put(
      buildSyncQueueItem({ entity: 'supplier', entityId: next.id, operation: 'upsert' }),
    );
    return { updated: next, previous: existing.openingBalance };
  });

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('shopkeeper:sync-requested'));
  }

  void logAudit({
    category: 'supplier',
    action: 'opening_balance',
    entityId: updated.id,
    entityLabel: updated.name,
    summary:
      mode === 'set'
        ? `${amount} as of ${input.asOfDate}`
        : `${previous} -> ${amount} as of ${input.asOfDate} (v${updated.openingBalanceVersion})`,
    reason: mode === 'set' ? updated.openingBalanceNote : input.reason?.trim(),
  });

  return updated;
}

export function setSupplierOpeningBalance(input: {
  supplierId: string;
  amount: number;
  asOfDate: string;
  note?: string;
}): Promise<Supplier> {
  return writeSupplierOpeningBalance(input, 'set');
}

export function correctSupplierOpeningBalance(input: {
  supplierId: string;
  amount: number;
  asOfDate: string;
  reason: string;
  note?: string;
}): Promise<Supplier> {
  return writeSupplierOpeningBalance(input, 'correct');
}

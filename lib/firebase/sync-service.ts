import { writeBatch, doc, collection, getDocs, setDoc, getDoc, runTransaction } from 'firebase/firestore';
import { firestore } from './config';
import { db } from '@/lib/db/schema';
import { nowIso } from '@/lib/utils/date';
import { detectProductCloudConflict, detectSettingsCloudConflict } from '@/lib/firebase/cloud-merge-service';
import { mergedSequences } from '@/lib/services/settings-sync-fields';
import { mergeOpeningBalance, openingBalanceDiffers, OPENING_BALANCE_KEYS, type OpeningBalanceFields } from '@/lib/utils/opening-balance';
import type { AuditEvent, Bill, BillItem, BillItemCostAllocation, CashMovement, Customer, Expense, InventoryLot, Product, ProductUnit, Purchase, PurchaseItem, Settings, Shift, StockMovement, CustomerPayment, Supplier, SupplierPayment, SyncQueueItem } from '@/types/domain';

const BATCH_SIZE = 400; // Firestore max is 500; stay under

export interface SyncMeta {
  lastSyncedAt: string;
  recordCounts: {
    bills: number;
    billItems: number;
    products: number;
    productUnits?: number;
    stockMovements: number;
    customerPayments?: number;
    customers?: number;
    shifts?: number;
    suppliers?: number;
    purchases?: number;
    purchaseItems?: number;
    supplierPayments?: number;
    auditEvents?: number;
    cashMovements?: number;
    expenses?: number;
    inventoryLots?: number;
    billItemCostAllocations?: number;
    settings?: number;
  };
}

function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item)) as T;
  }
  if (value && typeof value === 'object') {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (item !== undefined) output[key] = stripUndefined(item);
    }
    return output as T;
  }
  return value;
}

function asSyncedRecord<T extends { syncStatus?: string; syncedAt?: string; lastSyncError?: string }>(
  record: T,
  syncedAt: string,
): T {
  return stripUndefined({
    ...record,
    syncStatus: 'synced',
    syncedAt,
    lastSyncError: undefined,
  }) as T;
}

function numberOrZero(value: unknown): number {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : 0;
}

function newestIso(...values: Array<string | undefined>): string {
  const valid = values.filter((value): value is string => Boolean(value));
  if (valid.length === 0) return nowIso();
  return valid.sort((a, b) => Date.parse(b) - Date.parse(a))[0];
}

function appliedMovementIds(value: unknown): Set<string> {
  if (!Array.isArray(value)) return new Set<string>();
  return new Set(value.filter((id): id is string => typeof id === 'string' && id.length > 0));
}

async function commitInBatches(
  writes: Array<{ ref: ReturnType<typeof doc>; data: object }>,
): Promise<void> {
  for (let i = 0; i < writes.length; i += BATCH_SIZE) {
    const batch = writeBatch(firestore);
    writes.slice(i, i + BATCH_SIZE).forEach(({ ref, data }) => batch.set(ref, stripUndefined(data)));
    await batch.commit();
  }
}

/**
 * Stale-device guard for opening balances. Customers and suppliers are pushed
 * as whole records, so a device that has not synced for a while could write an
 * old copy over a newer opening balance or correction. Before pushing, read
 * the cloud copy and keep whichever opening-balance group has the higher
 * version (see lib/utils/opening-balance.ts). If the cloud is ahead, the local
 * row is brought up to date too, so the two never diverge. If the cloud cannot
 * be read we push the local copy unchanged, exactly as before.
 */
async function reconcileOpeningBalances<T extends { id: string } & OpeningBalanceFields>(
  uid: string,
  collectionName: 'customers' | 'suppliers',
  records: T[],
): Promise<T[]> {
  // One read for the whole collection when several records are pushed (full
  // sync); a single record (the usual queued job) is read on its own.
  let cloudById: Map<string, OpeningBalanceFields> | undefined;
  if (records.length > 1) {
    try {
      const all = await getDocs(collection(firestore, `users/${uid}/${collectionName}`));
      cloudById = new Map(all.docs.map((d) => [d.id, d.data() as OpeningBalanceFields]));
    } catch {
      cloudById = undefined;
    }
  }
  const out: T[] = [];
  for (const record of records) {
    let merged = record;
    try {
      let cloud: OpeningBalanceFields | undefined;
      if (cloudById) cloud = cloudById.get(record.id);
      else if (records.length === 1) {
        const snap = await getDoc(doc(firestore, `users/${uid}/${collectionName}/${record.id}`));
        cloud = snap.exists() ? (snap.data() as OpeningBalanceFields) : undefined;
      }
      if (cloud) {
        merged = mergeOpeningBalance(record, cloud, true);
        if (openingBalanceDiffers(merged, record)) {
          const patch: OpeningBalanceFields = {};
          for (const key of OPENING_BALANCE_KEYS) (patch as Record<string, unknown>)[key] = merged[key];
          const apply = (row: object) => void Object.assign(row, patch);
          if (collectionName === 'customers') await db.customers.where('id').equals(record.id).modify(apply);
          else await db.suppliers.where('id').equals(record.id).modify(apply);
        }
      }
    } catch {
      /* offline or unreadable: push the local copy as before */
    }
    out.push(merged);
  }
  return out;
}

async function mergeSettingsSequenceFromCloud(uid: string, settings: Settings): Promise<Settings> {
  try {
    const snap = await getDoc(doc(firestore, `users/${uid}/settings/${settings.id}`));
    if (!snap.exists()) return settings;
    const cloud = snap.data() as Settings;
    return {
      ...settings,
      // Both bill + purchase counters are monotonic — keep the higher of each.
      ...mergedSequences(settings, cloud),
    };
  } catch {
    return settings;
  }
}

export async function syncBillToCloud(
  uid: string,
  bill: Bill,
  items: BillItem[],
  movements: StockMovement[] = [],
): Promise<string> {
  const syncedAt = nowIso();
  const writes = [
    { ref: doc(firestore, `users/${uid}/bills/${bill.id}`), data: asSyncedRecord(bill, syncedAt) },
    ...items.map((item) => ({
      ref: doc(firestore, `users/${uid}/billItems/${item.id}`),
      data: stripUndefined(item),
    })),
    ...movements.map((movement) => ({
      ref: doc(firestore, `users/${uid}/stockMovements/${movement.id}`),
      data: asSyncedRecord(movement, syncedAt),
    })),
  ];
  await commitInBatches(writes);
  return syncedAt;
}

/**
 * Apply bill/return stock movements to cloud products as idempotent deltas.
 * This prevents an offline sale from overwriting product names, prices, or other
 * fields that may have changed in the cloud while this device was offline.
 */
export async function applyStockMovementDeltasToCloudProducts(
  uid: string,
  products: Product[],
  movements: StockMovement[],
): Promise<{ syncedAt: string; products: Product[] }> {
  const productsById = new Map(products.map((product) => [product.id, product]));
  const movementsByProduct = new Map<string, StockMovement[]>();
  for (const movement of movements) {
    if (!movement.productId) continue;
    const list = movementsByProduct.get(movement.productId) ?? [];
    list.push(movement);
    movementsByProduct.set(movement.productId, list);
  }

  const syncedAt = nowIso();
  const syncedProducts: Product[] = [];

  for (const [productId, productMovements] of movementsByProduct) {
    const localProduct = productsById.get(productId);
    if (!localProduct) continue;

    const productRef = doc(firestore, `users/${uid}/products/${productId}`);
    const nextProduct = await runTransaction(firestore, async (transaction) => {
      const cloudSnap = await transaction.get(productRef);
      const cloudProduct = cloudSnap.exists()
        ? (cloudSnap.data() as Product & { appliedStockMovementIds?: unknown })
        : null;
      const appliedIds = appliedMovementIds(cloudProduct?.appliedStockMovementIds);
      const unappliedMovements = productMovements.filter((movement) => !appliedIds.has(movement.id));
      const delta = unappliedMovements.reduce((sum, movement) => sum + numberOrZero(movement.quantityChange), 0);
      const nextAppliedIds = Array.from(new Set([
        ...Array.from(appliedIds),
        ...unappliedMovements.map((movement) => movement.id),
      ])).slice(-1000);

      const record = cloudProduct
        ? {
            ...cloudProduct,
            quantityInStock: numberOrZero(cloudProduct.quantityInStock) + delta,
            lastUpdated: newestIso(cloudProduct.lastUpdated, localProduct.lastUpdated, syncedAt),
            syncStatus: 'synced',
            syncedAt,
            lastSyncError: undefined,
            appliedStockMovementIds: nextAppliedIds,
          }
        : {
            ...asSyncedRecord(localProduct, syncedAt),
            appliedStockMovementIds: nextAppliedIds,
          };

      transaction.set(productRef, stripUndefined(record));
      return record as Product;
    });

    syncedProducts.push(nextProduct);
  }

  return { syncedAt, products: syncedProducts };
}

export async function syncProductsToCloud(
  uid: string,
  products: Product[],
): Promise<string | null> {
  if (products.length === 0) return null;
  const syncedAt = nowIso();
  const writes = products.map((p) => ({
    ref: doc(firestore, `users/${uid}/products/${p.id}`),
    data: asSyncedRecord(p, syncedAt),
  }));
  await commitInBatches(writes);
  return syncedAt;
}

export async function syncStockMovementsToCloud(
  uid: string,
  movements: StockMovement[],
): Promise<string | null> {
  if (movements.length === 0) return null;
  const syncedAt = nowIso();
  const writes = movements.map((movement) => ({
    ref: doc(firestore, `users/${uid}/stockMovements/${movement.id}`),
    data: asSyncedRecord(movement, syncedAt),
  }));
  await commitInBatches(writes);
  return syncedAt;
}

export async function syncCustomerPaymentsToCloud(
  uid: string,
  payments: CustomerPayment[],
): Promise<string | null> {
  if (payments.length === 0) return null;
  const syncedAt = nowIso();
  const writes = payments.map((payment) => ({
    ref: doc(firestore, `users/${uid}/customerPayments/${payment.id}`),
    data: asSyncedRecord(payment, syncedAt),
  }));
  await commitInBatches(writes);
  return syncedAt;
}

export async function syncSupplierPaymentsToCloud(
  uid: string,
  payments: SupplierPayment[],
): Promise<string | null> {
  if (payments.length === 0) return null;
  const syncedAt = nowIso();
  const writes = payments.map((payment) => ({
    ref: doc(firestore, `users/${uid}/supplierPayments/${payment.id}`),
    data: asSyncedRecord(payment, syncedAt),
  }));
  await commitInBatches(writes);
  return syncedAt;
}

export async function syncAuditEventsToCloud(
  uid: string,
  events: AuditEvent[],
): Promise<string | null> {
  if (events.length === 0) return null;
  const syncedAt = nowIso();
  const writes = events.map((event) => ({
    ref: doc(firestore, `users/${uid}/auditEvents/${event.id}`),
    data: asSyncedRecord(event, syncedAt),
  }));
  await commitInBatches(writes);
  return syncedAt;
}

export async function syncCashMovementsToCloud(
  uid: string,
  movements: CashMovement[],
): Promise<string | null> {
  if (movements.length === 0) return null;
  const syncedAt = nowIso();
  const writes = movements.map((mv) => ({
    ref: doc(firestore, `users/${uid}/cashMovements/${mv.id}`),
    data: asSyncedRecord(mv, syncedAt),
  }));
  await commitInBatches(writes);
  return syncedAt;
}

export async function syncExpensesToCloud(
  uid: string,
  expenses: Expense[],
): Promise<string | null> {
  if (expenses.length === 0) return null;
  const syncedAt = nowIso();
  const writes = expenses.map((expense) => ({
    ref: doc(firestore, `users/${uid}/expenses/${expense.id}`),
    data: asSyncedRecord(expense, syncedAt),
  }));
  await commitInBatches(writes);
  return syncedAt;
}

export async function syncInventoryLotsToCloud(
  uid: string,
  lots: InventoryLot[],
): Promise<string | null> {
  if (lots.length === 0) return null;
  const syncedAt = nowIso();
  const writes = lots.map((lot) => ({
    ref: doc(firestore, `users/${uid}/inventoryLots/${lot.id}`),
    data: asSyncedRecord(lot, syncedAt),
  }));
  await commitInBatches(writes);
  return syncedAt;
}

export async function syncBillItemCostAllocationsToCloud(
  uid: string,
  allocations: BillItemCostAllocation[],
): Promise<string | null> {
  if (allocations.length === 0) return null;
  const syncedAt = nowIso();
  const writes = allocations.map((allocation) => ({
    ref: doc(firestore, `users/${uid}/billItemCostAllocations/${allocation.id}`),
    data: asSyncedRecord(allocation, syncedAt),
  }));
  await commitInBatches(writes);
  return syncedAt;
}

export async function syncProductUnitsToCloud(
  uid: string,
  units: ProductUnit[],
): Promise<string | null> {
  if (units.length === 0) return null;
  const syncedAt = nowIso();
  const writes = units.map((unit) => ({
    ref: doc(firestore, `users/${uid}/productUnits/${unit.id}`),
    data: asSyncedRecord(unit, syncedAt),
  }));
  await commitInBatches(writes);
  return syncedAt;
}

export async function syncCustomersToCloud(
  uid: string,
  customers: Customer[],
): Promise<string | null> {
  if (customers.length === 0) return null;
  const syncedAt = nowIso();
  const safeCustomers = await reconcileOpeningBalances(uid, 'customers', customers);
  const writes = safeCustomers.map((customer) => ({
    ref: doc(firestore, `users/${uid}/customers/${customer.id}`),
    data: asSyncedRecord(customer, syncedAt),
  }));
  await commitInBatches(writes);
  return syncedAt;
}

export async function syncShiftsToCloud(
  uid: string,
  shifts: Shift[],
): Promise<string | null> {
  if (shifts.length === 0) return null;
  const syncedAt = nowIso();
  const writes = shifts.map((shift) => ({
    ref: doc(firestore, `users/${uid}/shifts/${shift.id}`),
    data: asSyncedRecord(shift, syncedAt),
  }));
  await commitInBatches(writes);
  return syncedAt;
}

export async function syncSuppliersToCloud(
  uid: string,
  suppliers: Supplier[],
): Promise<string | null> {
  if (suppliers.length === 0) return null;
  const syncedAt = nowIso();
  const safeSuppliers = await reconcileOpeningBalances(uid, 'suppliers', suppliers);
  const writes = safeSuppliers.map((supplier) => ({
    ref: doc(firestore, `users/${uid}/suppliers/${supplier.id}`),
    data: asSyncedRecord(supplier, syncedAt),
  }));
  await commitInBatches(writes);
  return syncedAt;
}

/**
 * Mirror of syncBillToCloud: push the purchase document and its items
 * together so a reader never sees a half-purchase. Stock movements ride on
 * a separate sync entity (movement) so they cross-link naturally with
 * other movement sources.
 */
export async function syncPurchaseToCloud(
  uid: string,
  purchase: Purchase,
  items: PurchaseItem[],
  movements: StockMovement[] = [],
): Promise<string> {
  const syncedAt = nowIso();
  const writes = [
    { ref: doc(firestore, `users/${uid}/purchases/${purchase.id}`), data: asSyncedRecord(purchase, syncedAt) },
    ...items.map((item) => ({
      ref: doc(firestore, `users/${uid}/purchaseItems/${item.id}`),
      data: stripUndefined(item),
    })),
    ...movements.map((movement) => ({
      ref: doc(firestore, `users/${uid}/stockMovements/${movement.id}`),
      data: asSyncedRecord(movement, syncedAt),
    })),
  ];
  await commitInBatches(writes);
  return syncedAt;
}

/** Push a single settings document to Firestore. */
export async function syncSettingsToCloud(uid: string, settings: Settings): Promise<string> {
  const syncedAt = nowIso();
  const settingsToSync = await mergeSettingsSequenceFromCloud(uid, settings);
  await setDoc(
    doc(firestore, `users/${uid}/settings/${settings.id}`),
    asSyncedRecord(settingsToSync, syncedAt),
  );
  if (
    settingsToSync.nextBillSequence !== settings.nextBillSequence ||
    settingsToSync.nextPurchaseSequence !== settings.nextPurchaseSequence
  ) {
    await db.settings.update(settings.id, {
      nextBillSequence: settingsToSync.nextBillSequence,
      nextPurchaseSequence: settingsToSync.nextPurchaseSequence,
    });
  }
  return syncedAt;
}

/**
 * Merge only the monotonic sequence counters after an offline bill OR purchase.
 * This keeps bill/purchase numbers monotonic across devices without
 * overwriting store settings (payment methods, tax mode, etc.) from another
 * device. Both counters are max-merged regardless of which one advanced.
 */
export async function syncSettingsSequencesToCloud(uid: string, settings: Settings): Promise<Settings> {
  const syncedAt = nowIso();
  const settingsRef = doc(firestore, `users/${uid}/settings/${settings.id}`);
  return runTransaction(firestore, async (transaction) => {
    const snap = await transaction.get(settingsRef);
    const cloud = snap.exists() ? (snap.data() as Settings) : null;
    const merged = asSyncedRecord(
      cloud
        ? {
            ...cloud,
            ...mergedSequences(settings, cloud),
            updatedAt: newestIso(cloud.updatedAt, settings.updatedAt, syncedAt),
          }
        : settings,
      syncedAt,
    );
    transaction.set(settingsRef, stripUndefined(merged));
    return merged;
  });
}

/**
 * Full sync of all local tables → Firestore.
 * Returns SyncMeta on success, null on failure.
 * Safe to fire-and-forget: `void syncAllToCloud(uid)`.
 */
export async function syncAllToCloud(uid: string): Promise<SyncMeta | null> {
  try {
    const [activeQueueCount, openConflictCount] = await Promise.all([
      db.syncQueue.where('status').anyOf(['pending', 'failed', 'syncing', 'conflict', 'blocked']).count(),
      db.syncConflicts.where('status').equals('open').count().catch(() => 0),
    ]);
    if (activeQueueCount > 0 || openConflictCount > 0) return null;

    const [bills, billItems, products, productUnits, stockMovements, customerPayments, customers, shifts, suppliers, purchases, purchaseItems, supplierPayments, auditEvents, cashMovements, expenses, inventoryLots, billItemCostAllocations, localSettings] = await Promise.all([
      db.bills.toArray(),
      db.billItems.toArray(),
      db.products.toArray(),
      db.productUnits.toArray(),
      db.stockMovements.toArray(),
      db.customerPayments.toArray(),
      db.customers.toArray(),
      db.shifts.toArray(),
      db.suppliers.toArray(),
      db.purchases.toArray(),
      db.purchaseItems.toArray(),
      db.supplierPayments.toArray(),
      db.auditEvents.toArray(),
      db.cashMovements.toArray(),
      db.expenses.toArray(),
      db.inventoryLots.toArray(),
      db.billItemCostAllocations.toArray(),
      db.settings.toArray(),
    ]);

    const settings = await Promise.all(
      localSettings.map((setting) => mergeSettingsSequenceFromCloud(uid, setting)),
    );

    const preflightJobs: SyncQueueItem[] = [
      ...products.map((product) => ({
        id: `sq:product:${product.id}`,
        entity: 'product' as const,
        entityId: product.id,
        operation: 'upsert' as const,
        status: 'pending' as const,
        retryCount: 0,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      })),
      ...settings.map((setting) => ({
        id: `sq:settings:${setting.id}`,
        entity: 'settings' as const,
        entityId: setting.id,
        operation: 'upsert' as const,
        status: 'pending' as const,
        retryCount: 0,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      })),
    ];

    for (const product of products) {
      const job = preflightJobs.find((item) => item.entity === 'product' && item.entityId === product.id);
      if (job) {
        const conflict = await detectProductCloudConflict(uid, product, job);
        if (conflict.hasConflict) return null;
      }
    }

    for (const setting of settings) {
      const job = preflightJobs.find((item) => item.entity === 'settings' && item.entityId === setting.id);
      if (job) {
        const conflict = await detectSettingsCloudConflict(uid, setting, job);
        if (conflict.hasConflict) return null;
      }
    }

    const syncedAt = nowIso();
    const safeCustomers = await reconcileOpeningBalances(uid, 'customers', customers);
    const safeSuppliers = await reconcileOpeningBalances(uid, 'suppliers', suppliers);
    const writes = [
      ...bills.map((b) => ({
        ref: doc(firestore, `users/${uid}/bills/${b.id}`),
        data: asSyncedRecord(b, syncedAt),
      })),
      ...billItems.map((i) => ({
        ref: doc(firestore, `users/${uid}/billItems/${i.id}`),
        data: stripUndefined(i),
      })),
      ...products.map((p) => ({
        ref: doc(firestore, `users/${uid}/products/${p.id}`),
        data: asSyncedRecord(p, syncedAt),
      })),
      ...productUnits.map((u) => ({
        ref: doc(firestore, `users/${uid}/productUnits/${u.id}`),
        data: asSyncedRecord(u, syncedAt),
      })),
      ...stockMovements.map((s) => ({
        ref: doc(firestore, `users/${uid}/stockMovements/${s.id}`),
        data: asSyncedRecord(s, syncedAt),
      })),
      ...customerPayments.map((payment) => ({
        ref: doc(firestore, `users/${uid}/customerPayments/${payment.id}`),
        data: asSyncedRecord(payment, syncedAt),
      })),
      ...safeCustomers.map((customer) => ({
        ref: doc(firestore, `users/${uid}/customers/${customer.id}`),
        data: asSyncedRecord(customer, syncedAt),
      })),
      ...shifts.map((shift) => ({
        ref: doc(firestore, `users/${uid}/shifts/${shift.id}`),
        data: asSyncedRecord(shift, syncedAt),
      })),
      ...safeSuppliers.map((supplier) => ({
        ref: doc(firestore, `users/${uid}/suppliers/${supplier.id}`),
        data: asSyncedRecord(supplier, syncedAt),
      })),
      ...purchases.map((purchase) => ({
        ref: doc(firestore, `users/${uid}/purchases/${purchase.id}`),
        data: asSyncedRecord(purchase, syncedAt),
      })),
      ...purchaseItems.map((item) => ({
        ref: doc(firestore, `users/${uid}/purchaseItems/${item.id}`),
        data: stripUndefined(item),
      })),
      ...supplierPayments.map((payment) => ({
        ref: doc(firestore, `users/${uid}/supplierPayments/${payment.id}`),
        data: asSyncedRecord(payment, syncedAt),
      })),
      ...auditEvents.map((event) => ({
        ref: doc(firestore, `users/${uid}/auditEvents/${event.id}`),
        data: asSyncedRecord(event, syncedAt),
      })),
      ...cashMovements.map((mv) => ({
        ref: doc(firestore, `users/${uid}/cashMovements/${mv.id}`),
        data: asSyncedRecord(mv, syncedAt),
      })),
      ...expenses.map((e) => ({
        ref: doc(firestore, `users/${uid}/expenses/${e.id}`),
        data: asSyncedRecord(e, syncedAt),
      })),
      ...inventoryLots.map((lot) => ({
        ref: doc(firestore, `users/${uid}/inventoryLots/${lot.id}`),
        data: asSyncedRecord(lot, syncedAt),
      })),
      ...billItemCostAllocations.map((allocation) => ({
        ref: doc(firestore, `users/${uid}/billItemCostAllocations/${allocation.id}`),
        data: asSyncedRecord(allocation, syncedAt),
      })),
      ...settings.map((s) => ({
        ref: doc(firestore, `users/${uid}/settings/${s.id}`),
        data: asSyncedRecord(s, syncedAt),
      })),
    ];

    await commitInBatches(writes);

    const meta: SyncMeta = {
      lastSyncedAt: syncedAt,
      recordCounts: {
        bills: bills.length,
        billItems: billItems.length,
        products: products.length,
        productUnits: productUnits.length,
        stockMovements: stockMovements.length,
        customerPayments: customerPayments.length,
        customers: customers.length,
        shifts: shifts.length,
        suppliers: suppliers.length,
        purchases: purchases.length,
        purchaseItems: purchaseItems.length,
        supplierPayments: supplierPayments.length,
        auditEvents: auditEvents.length,
        cashMovements: cashMovements.length,
        expenses: expenses.length,
        inventoryLots: inventoryLots.length,
        billItemCostAllocations: billItemCostAllocations.length,
        settings: settings.length,
      },
    };
    await setDoc(doc(firestore, `users/${uid}/meta/sync`), meta);

    await db.transaction('rw', [db.bills, db.billItems, db.products, db.productUnits, db.stockMovements, db.customerPayments, db.customers, db.shifts, db.suppliers, db.purchases, db.purchaseItems, db.supplierPayments, db.auditEvents, db.cashMovements, db.expenses, db.inventoryLots, db.billItemCostAllocations, db.settings, db.syncQueue], async () => {
      await Promise.all([
        db.bills.toCollection().modify({ syncStatus: 'synced', syncedAt, lastSyncError: undefined }),
        db.billItems.toCollection().modify({ syncStatus: 'synced', syncedAt, lastSyncError: undefined }),
        db.products.toCollection().modify({ syncStatus: 'synced', syncedAt, lastSyncError: undefined }),
        db.productUnits.toCollection().modify({ syncStatus: 'synced', syncedAt, lastSyncError: undefined }),
        db.stockMovements.toCollection().modify({ syncStatus: 'synced', syncedAt, lastSyncError: undefined }),
        db.customerPayments.toCollection().modify({ syncStatus: 'synced', syncedAt, lastSyncError: undefined }),
        db.customers.toCollection().modify({ syncStatus: 'synced', syncedAt, lastSyncError: undefined }),
        db.shifts.toCollection().modify({ syncStatus: 'synced', syncedAt, lastSyncError: undefined }),
        db.suppliers.toCollection().modify({ syncStatus: 'synced', syncedAt, lastSyncError: undefined }),
        db.purchases.toCollection().modify({ syncStatus: 'synced', syncedAt, lastSyncError: undefined }),
        db.purchaseItems.toCollection().modify({ syncStatus: 'synced', syncedAt, lastSyncError: undefined }),
        db.supplierPayments.toCollection().modify({ syncStatus: 'synced', syncedAt, lastSyncError: undefined }),
        db.auditEvents.toCollection().modify({ syncStatus: 'synced', syncedAt, lastSyncError: undefined }),
        db.cashMovements.toCollection().modify({ syncStatus: 'synced', syncedAt, lastSyncError: undefined }),
        db.expenses.toCollection().modify({ syncStatus: 'synced', syncedAt, lastSyncError: undefined }),
        db.inventoryLots.toCollection().modify({ syncStatus: 'synced', syncedAt, lastSyncError: undefined }),
        db.billItemCostAllocations.toCollection().modify({ syncStatus: 'synced', syncedAt, lastSyncError: undefined }),
        settings.length
          ? db.settings.bulkPut(settings.map((setting) => asSyncedRecord(setting, syncedAt)))
          : Promise.resolve(),
        db.syncQueue.where('status').anyOf(['pending', 'failed', 'syncing', 'blocked']).modify({ status: 'synced', syncedAt, updatedAt: syncedAt, lastError: undefined }),
      ]);
    });

    // Cache locally so Settings page can read it without a Firestore round-trip
    try {
      localStorage.setItem(`shopkeeper_last_sync_${uid}`, JSON.stringify(meta));
    } catch { /* non-fatal */ }

    return meta;
  } catch (e) {
    if (process.env.NODE_ENV === 'development') console.warn('[sync] syncAllToCloud failed', e);
    return null;
  }
}

import type { OpeningBalanceEntry } from '@/lib/utils/opening-balance';
export type EntityStatus = 'active' | 'inactive';

/**
 * How a product is sold and tracked.
 *  - 'unit'   : sold by piece/count (the original and default behavior).
 *  - 'weight' : sold by weight. For these products the existing numeric fields
 *               are reinterpreted: `quantityInStock` and `minimumStockAlert`
 *               are GRAMS (integer), and `buyPrice`/`sellPrice` are price PER
 *               KILOGRAM. A missing `saleType` always means 'unit', so every
 *               pre-existing product keeps its current meaning.
 *  - 'multi_unit' : sold/bought in related units (pill/strip/box). Stock is
 *               tracked in the smallest BASE unit (a piece — see ProductUnit),
 *               so `quantityInStock`/`minimumStockAlert` are base-unit counts.
 *               Per-unit prices live on the product's ProductUnit rows; the
 *               legacy buyPrice/sellPrice hold the base-unit values. The base
 *               unit is a 'piece' lot, so FIFO/stock math is identical to a
 *               unit product (conversion factor 1).
 */
export type ProductSaleType = 'unit' | 'weight' | 'multi_unit';

/**
 * Base (integer) unit a lot/line is tracked in. Pieces for unit products,
 * grams for weight products. Absent === 'piece' for backward compatibility
 * with lots created before weight support.
 */
export type LotBaseUnit = 'piece' | 'gram';
export type UserRole = 'administration' | 'owner' | 'manager' | 'cashier' | 'accountant';
export type StoreRole = UserRole;

/**
 * Store scope for multi-user shops. Existing single-user accounts keep working
 * because missing storeId falls back to uid. Admin-created staff users should
 * get the creator's storeId, so all devices sync the same business data.
 */
export function resolveStoreId(user: Pick<AppUser, 'uid' | 'storeId'> | null | undefined): string | null {
  if (!user?.uid) return null;
  return (typeof user.storeId === 'string' && user.storeId.trim()) || user.uid;
}
export type AccountType = 'standard' | 'trial';
export type SubscriptionStatus = 'trial' | 'active' | 'expired' | 'suspended';

export function isUserRole(value: unknown): value is UserRole {
  return (
    value === 'administration' ||
    value === 'owner' ||
    value === 'manager' ||
    value === 'cashier' ||
    value === 'accountant'
  );
}

export interface RolePermissions {
  canVoid: boolean;
  canReturn: boolean;
  canDiscount: boolean;
  canViewProfit: boolean;
  canEditCost: boolean;
  canExport: boolean;
  canManageSettings: boolean;
  canManageRolePermissions: boolean;
}

export const DEFAULT_ROLE_PERMISSIONS: Record<UserRole, RolePermissions> = {
  // System administration is our internal POS-system administrator. It is not a
  // normal store employee role, but it can access all store-level tooling when
  // used by support/operations.
  administration: {
    canVoid: true,
    canReturn: true,
    canDiscount: true,
    canViewProfit: true,
    canEditCost: true,
    canExport: true,
    canManageSettings: true,
    canManageRolePermissions: true,
  },
  // Store owner is the highest customer-side role. It can run the whole store,
  // manage users/settings, and keep using the current POS workflow normally.
  owner: {
    canVoid: true,
    canReturn: true,
    canDiscount: true,
    canViewProfit: true,
    canEditCost: true,
    canExport: true,
    canManageSettings: true,
    canManageRolePermissions: true,
  },
  // Manager runs daily operations but does not manage users or store settings.
  manager: {
    canVoid: true,
    canReturn: true,
    canDiscount: true,
    canViewProfit: true,
    canEditCost: false,
    canExport: true,
    canManageSettings: false,
    canManageRolePermissions: false,
  },
  // Cashier is intentionally narrow: sell, return, open/close shift. It cannot
  // manage catalog, settings, users, or financial reports.
  cashier: {
    canVoid: false,
    canReturn: true,
    canDiscount: false,
    canViewProfit: false,
    canEditCost: false,
    canExport: false,
    canManageSettings: false,
    canManageRolePermissions: false,
  },
  accountant: {
    canVoid: false,
    canReturn: false,
    canDiscount: false,
    canViewProfit: true,
    canEditCost: false,
    canExport: true,
    canManageSettings: false,
    canManageRolePermissions: false,
  },
};

/**
 * The "deny everything" permission set. Used as a fail-closed fallback when the
 * current user's role cannot be determined (e.g. no cached auth entry). We can
 * no longer fall back to a real role for this: assuming any concrete role would
 * fail OPEN. An unknown caller must get nothing.
 */
export const NO_PERMISSIONS: RolePermissions = {
  canVoid: false,
  canReturn: false,
  canDiscount: false,
  canViewProfit: false,
  canEditCost: false,
  canExport: false,
  canManageSettings: false,
  canManageRolePermissions: false,
};

/**
 * Meta-permissions that gate who may change settings and the role-permission
 * matrix itself. These are deliberately NOT overridable via
 * settings.rolePermissions: if they were, a low-role user who edited their
 * local settings object (IndexedDB is fully client-writable) could grant
 * themselves the very permission that protects the app, then escalate to
 * everything else. They are always resolved from DEFAULT_ROLE_PERMISSIONS for
 * the user's role and ignore any stored override.
 */
export const NON_OVERRIDABLE_PERMISSIONS = [
  'canManageSettings',
  'canManageRolePermissions',
] as const satisfies ReadonlyArray<keyof RolePermissions>;

/**
 * Resolve the effective permissions for a role: role defaults with stored
 * overrides applied on top, EXCEPT the non-overridable meta-permissions which
 * always come from the role defaults. Shared by the React hook and the
 * service-layer guard so both compute identical, escalation-proof results.
 */
export function resolveRolePermissions(
  role: unknown,
  overrides?: Partial<RolePermissions>,
): RolePermissions {
  if (!isUserRole(role)) return NO_PERMISSIONS;
  const base = DEFAULT_ROLE_PERMISSIONS[role];

  const resolved: RolePermissions = { ...base, ...(overrides ?? {}) };
  for (const key of NON_OVERRIDABLE_PERMISSIONS) {
    resolved[key] = base[key];
  }
  return resolved;
}

export type SyncStatus = 'pending' | 'syncing' | 'synced' | 'failed' | 'conflict' | 'blocked';
export type SyncEntity = 'bill' | 'product' | 'productUnit' | 'settings' | 'stockMovement' | 'customerPayment' | 'customer' | 'shift' | 'supplier' | 'purchase' | 'supplierPayment' | 'auditEvent' | 'cashMovement' | 'expense' | 'inventoryLot' | 'billItemCostAllocation';
export type SyncOperation = 'create' | 'update' | 'delete' | 'upsert';

export interface SyncQueueItem {
  id: string;
  entity: SyncEntity;
  entityId: string;
  operation: SyncOperation;
  payload?: unknown;
  status: SyncStatus;
  retryCount: number;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
  lastAttemptAt?: string;
  syncedAt?: string;
}


export type SyncConflictType = 'same_field_changed' | 'delete_vs_update' | 'duplicate_record' | 'inventory_overwrite' | 'sale_state_conflict' | 'settings_conflict' | 'unknown';
export type SyncConflictSeverity = 'low' | 'medium' | 'high' | 'critical';
export type SyncConflictResolution = 'keep_cloud' | 'keep_local' | 'merge' | 'keep_both' | 'delete' | 'manual';
export interface SyncConflict {
  id: string;
  entity: SyncEntity;
  entityId: string;
  operationId?: string;
  conflictType: SyncConflictType;
  severity: SyncConflictSeverity;
  cloudRecord: Record<string, unknown>;
  localRecord: Record<string, unknown>;
  baseRecord?: Record<string, unknown>;
  changedFields: string[];
  status: 'open' | 'resolved' | 'ignored';
  resolution?: SyncConflictResolution;
  createdAt: string;
  resolvedAt?: string;
  resolvedByUserId?: string;
}

export interface AppUser {
  uid: string;
  email: string;
  name: string;
  phone?: string;
  role: UserRole;
  /** Business/store this login belongs to. Missing means legacy single-user store = uid. */
  storeId?: string;
  /** Optional per-store role mirror. role remains the canonical current role for compatibility. */
  storeRole?: StoreRole;
  isActive: boolean;
  pendingApproval?: boolean;
  /** standard = paid/admin-created account, trial = self-service testing account. */
  accountType?: AccountType;
  /** Manual admin-managed subscription state. Legacy users without this field stay allowed. */
  subscriptionStatus?: SubscriptionStatus;
  subscriptionStartAt?: string;
  subscriptionEndAt?: string;
  /** Numeric mirror of subscriptionEndAt for local/offline checks. */
  subscriptionEndAtMs?: number;
  /** Firestore Timestamp mirror so security rules can compare against request.time. */
  subscriptionEndAtTimestamp?: unknown;
  lastRenewedAt?: string;
  renewalCount?: number;
  contactedAt?: string;
  subscriptionNote?: string;
  createdAt: string;
}

export interface AuthCacheEntry extends AppUser {
  cachedAt: string;
  lastOnlineValidatedAt?: string;
  offlineSessionExpiresAt?: string;
}
export type BillStatus = 'finalized' | 'voided' | 'partially_returned' | 'returned';
export type PaymentMethod = 'cash' | 'card' | 'mixed' | 'credit';

/**
 * Refines the non-cash ("card") leg of a bill or purchase. Absent means
 * 'card' — every record written before bank transfers were supported is
 * therefore read as card, and no historical payment method is ever invented.
 * Older app versions ignore this field and treat the leg as card.
 */
export type ElectronicChannel = 'card' | 'bank';
export type StockMovementType = 'purchase' | 'sale' | 'adjustment' | 'return' | 'damaged' | 'initial';
export type ReferenceType = 'product' | 'bill' | 'purchase' | 'adjustment' | 'seed';

export interface Product {
  id: string;
  barcode: string;
  name: string;
  category: string;
  brand?: string;
  unit: string;
  // 'unit' (or absent) → pieces. 'weight' → quantityInStock/minimumStockAlert
  // are grams and buyPrice/sellPrice are per-kilogram. 'multi_unit' →
  // quantityInStock/minimumStockAlert are base-unit (piece) counts and the
  // sellable/purchasable units live in the productUnits table. See ProductSaleType.
  saleType?: ProductSaleType;
  // multi_unit only: id of the ProductUnit used by default when selling (the
  // unit the POS adds to the cart). Absent for unit/weight products.
  defaultSaleUnitId?: string;
  quantityInStock: number;
  buyPrice: number;
  sellPrice: number;
  minimumStockAlert: number;
  supplierName?: string;
  dateAdded: string;
  lastUpdated: string;
  expiryDate?: string;
  shelfLocation?: string;
  notes?: string;
  status: EntityStatus;
  syncStatus?: SyncStatus;
  syncedAt?: string;
  lastSyncError?: string;
}

/**
 * A sellable/purchasable unit of a `multi_unit` product (e.g. pill, strip,
 * box). One Product has many ProductUnits. Stock is stored on the Product in
 * the smallest BASE unit; each ProductUnit declares how many base units it
 * equals via `conversionToBase` (a positive integer — the base unit itself has
 * conversionToBase = 1). Prices are independent per unit (a box is NOT forced
 * to equal pill price × conversion). Unit/weight products have NO ProductUnit
 * rows — a virtual `legacy-unit` is synthesized at read time (see
 * lib/utils/multi-unit.ts).
 */
export interface ProductUnit {
  id: string;
  productId: string;
  name: string;              // pill / strip / box — حبة / شريط / علبة
  conversionToBase: number;  // pill=1, strip=10, box=150 (positive integer)
  sellPrice: number;
  buyPrice?: number;
  barcode?: string;
  canSell: boolean;
  canPurchase: boolean;
  isDefaultSaleUnit?: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  syncStatus?: SyncStatus;
  syncedAt?: string;
  lastSyncError?: string;
}

/** A refund event on a bill: money given back and the profit it removes. */
export interface ReturnEvent {
  id: string;
  /** ISO time the return was made. */
  at: string;
  /** Amount returned, in the same terms as bill.returnedAmount (includes tax). */
  amount: number;
  /** Profit removed, in the same terms as bill.returnedProfit. */
  profit: number;
}

export interface Bill {
  id: string;
  billNumber: string;
  createdAt: string;
  cashierName?: string;
  // Reference into the customers table (populated for credit sales and
  // anywhere the cashier selected/created a customer). The name/phone fields
  // below stay as immutable snapshots so receipts, audit, and reports work
  // even if the customer record is later renamed.
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  paymentMethod: PaymentMethod;
  subtotal: number;
  discountAmount: number;
  taxAmount: number;
  totalAmount: number;
  paidAmount: number;
  changeAmount: number;
  // Payment-split amounts. Invariant for finalized bills:
  //   cashAmount + cardAmount + creditAmount === totalAmount
  // Returns/voids leave these gross numbers intact and reduce them via
  // returnedAmount + proportional allocation at read time. Local bills are
  // guaranteed to have these via the Dexie v6 upgrade. Cloud bills written
  // by older devices may not — readers should treat them as optional with
  // `?? 0` fallback or run them through normalizeBillSplit().
  cashAmount: number;
  cardAmount: number;
  creditAmount: number;
  /** Which kind of non-cash payment `cardAmount` is. Absent => 'card'. */
  electronicChannel?: ElectronicChannel;
  totalProfit: number;
  itemCount: number;
  status: BillStatus;
  // Set at finalize when a shift is open on this device; left undefined when
  // no shift is open (the shop doesn't use drawer reconciliation, or the
  // cashier forgot to open one). Reports/drawer math only count bills that
  // carry the active shift's id.
  shiftId?: string;
  notes?: string;
  voidedAt?: string;
  voidReason?: string;
  returnedAmount?: number;
  returnedProfit?: number;
  lastReturnAt?: string;
  /**
   * One entry per return, appended when the return is made. Lets reports put a
   * refund in the period it was PAID, not the period of the original sale.
   * Bills returned before this existed have none: see lib/utils/bill-returns.ts.
   */
  returnEvents?: ReturnEvent[];
  lastReturnReason?: string;
  syncStatus?: SyncStatus;
  syncedAt?: string;
  lastSyncError?: string;
}

/**
 * Whether a bill/purchase line is a real catalogued product or a "misc"
 * (متفرقات) ad-hoc line — a small unregistered item the cashier prices at
 * sale time. Misc lines have no barcode, don't touch stock, and don't
 * contribute product profit (their real cost isn't recorded).
 */
export type LineItemKind = 'product' | 'misc';

export interface BillItem {
  id: string;
  billId: string;
  originalProductId: string;
  barcodeAtSale: string;
  productNameAtSale: string;
  categoryAtSale: string;
  // 'misc' for ad-hoc متفرقات lines; defaults to 'product' when absent.
  itemKind?: LineItemKind;
  miscDescription?: string;
  // Snapshot of how the product was sold. Absent === 'unit'. For 'weight'
  // lines, the money fields below are in PRICING units (quantitySold is
  // kilograms — possibly fractional — and the unit prices are per-kg), so all
  // existing `price × quantity` money math keeps working unchanged. The
  // integer-gram quantities live in baseQuantitySold/baseQuantityReturned.
  saleType?: ProductSaleType;
  // multi_unit lines only: snapshot of the unit sold (pill/strip/box). Money
  // fields below are per SOLD unit and `quantitySold` is the sold-unit count,
  // so all `price × quantity` math is unchanged; `baseQuantitySold` holds the
  // integer base (piece) count that stock/FIFO consume. Old bills lack these
  // and render as plain unit lines.
  saleUnitIdAtSale?: string;
  saleUnitNameAtSale?: string;
  conversionToBaseAtSale?: number;
  quantitySold: number;
  unitBuyPriceAtSale: number;
  unitSellPriceAtSale: number;
  lineSubtotal: number;
  lineProfit: number;
  quantityReturned?: number;
  // Weight lines only: integer grams sold / returned. multi_unit lines: integer
  // base-unit (piece) count sold / returned — the inventory-accurate quantity
  // used for lot allocation and stock math.
  baseQuantitySold?: number;
  baseQuantityReturned?: number;
  createdAt: string;
  syncStatus?: SyncStatus;
  syncedAt?: string;
  lastSyncError?: string;
}

export type ShiftStatus = 'open' | 'closed';

/**
 * A cashier session bracketing the cash drawer between opening and closing.
 * Bills created while a shift is `open` carry that shift's id (Bill.shiftId);
 * at close, expected cash equals openingCash + net cash collected for those
 * bills (sales − proportional return refunds). cashDifference = counted −
 * expected, allowing variance audit.
 */
export interface Shift {
  id: string;
  openedAt: string;
  openedByCashierName: string;
  openingCash: number;
  notes?: string;
  status: ShiftStatus;
  // Populated when the shift is closed.
  closedAt?: string;
  expectedCash?: number;
  countedCash?: number;
  cashDifference?: number;
  closingNotes?: string;
  /**
   * Set when an EMPTY shift opened by mistake is cancelled. The shift is kept
   * (status stays 'closed' so older builds read it as an ordinary closed shift)
   * and is never deleted; reports and history can tell it apart by these fields.
   */
  cancelledAt?: string;
  cancelledReason?: string;
  cancelledByName?: string;
  syncStatus?: SyncStatus;
  syncedAt?: string;
  lastSyncError?: string;
}

export interface Customer {
  id: string;
  name: string;
  phone?: string;
  // Digits-only canonical phone for the Dexie index — lets dedup tolerate
  // spaces, dashes, and country-code variations.
  normalizedPhone?: string;
  notes?: string;
  /**
   * Opening balance carried over from before the shop started using the app
   * (money the customer already owed us / that we already owed the supplier).
   * Set through the ledger service and changed only by an appended, reasoned
   * correction (never edited in place), and optional so
   * existing records and older app versions are unaffected. Positive only.
   */
  openingBalance?: number;
  // Date the opening balance is "as of" (YYYY-MM-DD, local day).
  openingBalanceDate?: string;
  openingBalanceNote?: string;
  // When the latest entry was recorded in the app (ISO), for the audit trail.
  openingBalanceRecordedAt?: string;
  // Bumped on every entry; the higher version wins when copies disagree
  // (stale-device protection). See lib/utils/opening-balance.ts.
  openingBalanceVersion?: number;
  // Immutable trail of every entry and correction, oldest first.
  openingBalanceHistory?: OpeningBalanceEntry[];
  // True while competing entries from different devices await a correction.
  openingBalanceNeedsReview?: boolean;
  createdAt: string;
  updatedAt: string;
  syncStatus?: SyncStatus;
  syncedAt?: string;
  lastSyncError?: string;
}

/**
 * A supplier we buy stock from. Structurally identical to Customer — the
 * difference is direction-of-flow: a customer owes us money, we owe a
 * supplier money.
 */
export interface Supplier {
  id: string;
  name: string;
  phone?: string;
  normalizedPhone?: string;
  notes?: string;
  /**
   * Opening balance carried over from before the shop started using the app
   * (money the customer already owed us / that we already owed the supplier).
   * Set through the ledger service and changed only by an appended, reasoned
   * correction (never edited in place), and optional so
   * existing records and older app versions are unaffected. Positive only.
   */
  openingBalance?: number;
  // Date the opening balance is "as of" (YYYY-MM-DD, local day).
  openingBalanceDate?: string;
  openingBalanceNote?: string;
  // When the latest entry was recorded in the app (ISO), for the audit trail.
  openingBalanceRecordedAt?: string;
  // Bumped on every entry; the higher version wins when copies disagree
  // (stale-device protection). See lib/utils/opening-balance.ts.
  openingBalanceVersion?: number;
  // Immutable trail of every entry and correction, oldest first.
  openingBalanceHistory?: OpeningBalanceEntry[];
  // True while competing entries from different devices await a correction.
  openingBalanceNeedsReview?: boolean;
  createdAt: string;
  updatedAt: string;
  syncStatus?: SyncStatus;
  syncedAt?: string;
  lastSyncError?: string;
}

/**
 * A purchase delivery from one supplier — the buy-side mirror of Bill.
 * Same payment-split invariant: cashAmount + cardAmount + creditAmount ===
 * totalAmount. cashAmount represents money paid OUT of the drawer (negative
 * pressure on shift cash), creditAmount represents money we owe the
 * supplier. No totalProfit field — purchases produce cost, not profit.
 */
export interface Purchase {
  id: string;
  purchaseNumber: string;
  createdAt: string;
  cashierName?: string;
  supplierId?: string;
  supplierName?: string;
  supplierPhone?: string;
  supplierInvoiceNumber?: string;
  invoiceDate?: string;
  paymentDueDate?: string;
  paymentMethod: PaymentMethod;
  subtotal: number;
  discountAmount: number;
  taxAmount: number;
  totalAmount: number;
  paidAmount: number;
  changeAmount: number;
  cashAmount: number;
  cardAmount: number;
  creditAmount: number;
  /** Which kind of non-cash payment `cardAmount` is. Absent => 'card'. */
  electronicChannel?: ElectronicChannel;
  itemCount: number;
  status: BillStatus;
  shiftId?: string;
  notes?: string;
  voidedAt?: string;
  voidReason?: string;
  returnedAmount?: number;
  lastReturnAt?: string;
  lastReturnReason?: string;
  syncStatus?: SyncStatus;
  syncedAt?: string;
  lastSyncError?: string;
}

/**
 * Line item snapshot at the moment of purchase — mirror of BillItem.
 * unitCostAtPurchase is what we paid the supplier per unit. No
 * unitSellPrice or lineProfit fields — that's a sell-side concept.
 */
export interface PurchaseItem {
  id: string;
  purchaseId: string;
  originalProductId: string;
  barcodeAtPurchase: string;
  productNameAtPurchase: string;
  categoryAtPurchase: string;
  // 'misc' for ad-hoc متفرقات purchase lines; defaults to 'product' when absent.
  itemKind?: LineItemKind;
  miscDescription?: string;
  // Absent === 'unit'. For 'weight' lines, quantityPurchased is GRAMS
  // (integer) and unitCostAtPurchase is the cost PER KILOGRAM, mirroring the
  // weight lot it creates.
  saleType?: ProductSaleType;
  baseUnit?: LotBaseUnit;
  // multi_unit lines only: snapshot of the unit bought (strip/box). CONTRACT:
  // `quantityPurchased` is ALWAYS the BASE (piece) count — same as weight uses
  // grams — so stock/lots/return/void all run in base units (see
  // purchase-service.ts). `baseQuantityPurchased` mirrors it for clarity, and
  // the bought-unit count is recovered as quantityPurchased / conversionToBase.
  // `unitCostAtPurchase` is the cost per BOUGHT unit (e.g. per box), kept for
  // the receipt; `conversionToBaseAtPurchase` is that unit's conversion.
  purchaseUnitIdAtPurchase?: string;
  purchaseUnitNameAtPurchase?: string;
  conversionToBaseAtPurchase?: number;
  baseQuantityPurchased?: number;
  quantityPurchased: number;
  unitCostAtPurchase: number;
  lineSubtotal: number;
  quantityReturned?: number;
  createdAt: string;
  syncStatus?: SyncStatus;
  syncedAt?: string;
  lastSyncError?: string;
}

/**
 * A payment we made to a supplier against their debt — mirror of
 * CustomerPayment. supplierKey + supplierName/Phone are kept as snapshots
 * for the same reasons CustomerPayment keeps customerKey/Name (so old rows
 * still resolve after rename), and shiftId binds cash payments to the
 * drawer for end-of-shift reconciliation.
 */
export interface SupplierPayment {
  id: string;
  supplierKey: string;
  supplierName: string;
  supplierPhone?: string;
  amount: number;
  note?: string;
  paymentMethod?: 'cash' | 'card' | 'bank' | 'other';
  createdAt: string;
  shiftId?: string;
  syncStatus?: SyncStatus;
  syncedAt?: string;
  lastSyncError?: string;
}

export interface CustomerPayment {
  id: string;
  customerKey: string;
  customerName: string;
  customerPhone?: string;
  amount: number;
  note?: string;
  paymentMethod?: 'cash' | 'card' | 'bank' | 'other';
  shiftId?: string;
  createdAt: string;
  syncStatus?: SyncStatus;
  syncedAt?: string;
  lastSyncError?: string;
}

export interface StockMovement {
  id: string;
  productId: string;
  movementType: StockMovementType;
  quantityChange: number;
  referenceType: ReferenceType;
  referenceId: string;
  note?: string;
  createdAt: string;
  syncStatus?: SyncStatus;
  syncedAt?: string;
  lastSyncError?: string;
}

/**
 * FIFO inventory costing — an `InventoryLot` is one physically-received batch
 * of a product at a known unit cost. Every real purchase line, the migration
 * opening balance, and positive stock adjustments create a lot. Sales consume
 * lots oldest-first (FIFO) so profit is computed against the actual cost of the
 * units that left the shelf — not the product's latest `buyPrice`.
 *
 * `quantityRemaining` is the unsold/unreturned quantity still costed to this
 * lot. A lot becomes `depleted` when it reaches 0, and `voided` when a purchase
 * void/return fully reverses it before any of it was sold.
 */
export type InventoryLotSourceType =
  | 'opening_balance'
  | 'purchase'
  | 'stock_adjustment';

export type InventoryLotStatus =
  | 'open'
  | 'depleted'
  | 'voided';

export interface InventoryLot {
  id: string;
  productId: string;

  sourceType: InventoryLotSourceType;
  // For 'purchase': purchase.id. For 'opening_balance': the migration tag.
  // For 'stock_adjustment': the originating reference id.
  sourceId: string;
  // For 'purchase': the originating purchaseItem.id (lets purchase return/void
  // find exactly the lot(s) it created).
  sourceItemId?: string;
  // Human-readable label captured at creation (purchase number, "Opening
  // balance", etc.) — survives deletion of the source record.
  sourceLabel?: string;

  receivedAt: string;
  // Unit the quantities below are counted in. Absent === 'piece'. For 'gram'
  // lots, quantityReceived/quantityRemaining are GRAMS and unitCost is the
  // cost PER KILOGRAM (the pricing unit), so FIFO COGS stays integer-safe:
  // lineCost = multiplyMoney(unitCost, gramsTaken / 1000).
  baseUnit?: LotBaseUnit;
  quantityReceived: number;
  quantityRemaining: number;
  unitCost: number;

  status: InventoryLotStatus;

  createdAt: string;
  updatedAt: string;

  syncStatus?: SyncStatus;
  syncedAt?: string;
  lastSyncError?: string;
}

/**
 * Exact cost snapshot of which lot(s) a single bill item consumed. Created at
 * sale time alongside the bill item. `quantityReturned` tracks how much of this
 * specific allocation has been restored to its lot by returns/voids, so partial
 * returns can be costed against the precise lot they came from rather than a
 * line average. `lineCost = quantity * unitCost`, money-rounded.
 *
 * Old bills (created before FIFO) have no allocations — reporting falls back to
 * `BillItem.unitBuyPriceAtSale` for those.
 */
export interface BillItemCostAllocation {
  id: string;
  billId: string;
  billItemId: string;
  productId: string;
  inventoryLotId: string;

  quantity: number;
  quantityReturned?: number;

  unitCost: number;
  lineCost: number;

  createdAt: string;
  updatedAt: string;

  syncStatus?: SyncStatus;
  syncedAt?: string;
  lastSyncError?: string;
}

export interface Settings {
  id: string;
  storeName: string;
  cashierName?: string;
  currency: string;
  allowLossSale: boolean;
  nextBillSequence: number;
  nextPurchaseSequence: number;
  lowStockHighlight: boolean;
  // Business profile
  businessAddress?: string;
  businessPhone?: string;
  // POS behaviour
  taxMode?: 'inclusive' | 'exclusive' | 'none';
  defaultDiscountLimit?: number;
  requireShift?: boolean;
  // Receipt
  receiptHeader?: string;
  receiptFooter?: string;
  // Payment method toggles (undefined = enabled)
  enableCash?: boolean;
  enableCard?: boolean;
  enableCredit?: boolean;
  // Inventory alerts
  lowStockThreshold?: number;
  expiryWarningDays?: number;
  // Role-level permission overrides. Values override DEFAULT_ROLE_PERMISSIONS for future/lower POS roles. Cashier remains fixed as the top operational POS role.
  rolePermissions?: Partial<Record<Exclude<UserRole, 'administration'>, Partial<RolePermissions>>>;
  createdAt: string;
  updatedAt: string;
  syncStatus?: SyncStatus;
  syncedAt?: string;
  lastSyncError?: string;
}

/**
 * Audit log — append-only history of business-meaningful actions. Used by
 * the /audit page so an owner can see who voided a bill, when stock was
 * adjusted, when settings changed, who resolved a sync conflict, etc.
 *
 * Events are append-only — never edited or deleted from this device. Sync
 * is one-way (push to cloud) so audit history survives across devices.
 */
export type AuditCategory =
  | 'product'
  | 'inventory'
  | 'bill'
  | 'purchase'
  | 'customer'
  | 'supplier'
  | 'settings'
  | 'shift'
  | 'cash'
  | 'expense'
  | 'user'
  | 'sync';

export type AuditAction =
  | 'create'
  | 'update'
  | 'delete'
  | 'void'
  | 'return'
  | 'payment'
  | 'stock_adjust'
  | 'cash_in'
  | 'cash_out'
  | 'expense_create'
  | 'expense_reverse'
  | 'open'
  | 'close'
  | 'approve'
  | 'reject'
  | 'deactivate'
  | 'reactivate'
  | 'reset_link'
  | 'resolve_conflict'
  | 'price_change'
  | 'opening_balance'
  | 'shift_cancel';

/**
 * Manual cash drawer event — anything that moves cash in or out of the
 * register that isn't a sale, purchase, or customer/supplier payment.
 *
 *   cash_in           — positive: owner top-up, change reserve, refund float, etc.
 *   cash_out          — negative: misc payout the cashier doesn't want to
 *                       classify further.
 *   owner_withdrawal  — negative: owner takes cash from the drawer.
 *   bank_deposit      — negative: cash transferred to bank.
 *   petty_cash        — negative: small expense paid from the drawer (rent
 *                       collector, taxi, snack run). The expenses module
 *                       (sprint follow-up) will replace most of these with
 *                       categorized Expense rows, but petty_cash stays as a
 *                       quick "don't care to classify" option.
 *   drawer_correction — signed: positive if cashier found more cash than
 *                       expected, negative if less. Used during the day
 *                       (mid-shift) to reconcile without forcing a close.
 *
 * Stored with a signed `amount` so summing the column directly gives the
 * net effect on the drawer. UI surfaces present positive numbers and a
 * "money in" / "money out" toggle for clarity.
 */
export type CashMovementType =
  | 'cash_in'
  | 'cash_out'
  | 'owner_withdrawal'
  | 'bank_deposit'
  | 'petty_cash'
  | 'drawer_correction';

export interface CashMovement {
  id: string;
  type: CashMovementType;
  /** Signed amount. Positive = into drawer, negative = out of drawer. */
  amount: number;
  reason?: string;
  /** Reference label captured at the time (e.g. "Owner: Ali", "Bank slip 4421"). */
  referenceLabel?: string;
  shiftId?: string;
  cashierName?: string;
  createdAt: string;
  syncStatus?: SyncStatus;
  syncedAt?: string;
  lastSyncError?: string;
}

/**
 * Operational expense — anything the store pays for that isn't a Purchase
 * (which is inventory-affecting). Lives in its own table so reports can
 * distinguish "money spent on stock to sell" from "money spent to keep the
 * lights on".
 *
 * Note on cash-drawer interaction: a 'cash' expense recorded while a shift
 * is open is included by closeShift in the cash-out calculation, alongside
 * supplier payments and cash CashMovements. We do NOT create a separate
 * CashMovement row for it — that would double-count the drawer impact.
 */
export type ExpenseCategory =
  | 'rent'
  | 'utilities'      // electricity, water, gas
  | 'internet'
  | 'salaries'
  | 'meals'          // staff meals
  | 'packaging'
  | 'delivery'
  | 'maintenance'
  | 'marketing'
  | 'transport'
  | 'cleaning'
  | 'office'
  | 'tax'
  | 'fees'           // bank fees, license fees
  | 'other';

export type ExpensePaymentMethod = 'cash' | 'card' | 'bank' | 'credit';

export interface Expense {
  id: string;
  category: ExpenseCategory;
  amount: number;
  paymentMethod: ExpensePaymentMethod;
  /** Optional payee — supplier-like label for who got paid (e.g. "PalTel", "Landlord"). */
  payee?: string;
  note?: string;
  shiftId?: string;
  cashierName?: string;
  /** Optional date the expense applies to (e.g. rent for which month). Defaults to createdAt's date. */
  expenseDate?: string;
  /**
   * Set on a REVERSAL row only: the id of the expense it cancels. The original
   * is never changed. The reversal's `amount` is the NEGATIVE of the original's,
   * so plain sums net to zero; the reason is stored in `note`. See lib/utils/expense-amount.ts.
   */
  reversalOf?: string;
  createdAt: string;
  syncStatus?: SyncStatus;
  syncedAt?: string;
  lastSyncError?: string;
}

export interface AuditEvent {
  id: string;
  category: AuditCategory;
  action: AuditAction;
  /** ID of the affected entity (bill id, product id, etc.). Optional for global actions like settings save. */
  entityId?: string;
  /** Human-readable label (bill number, product name) — captured at event time so the log survives entity deletion. */
  entityLabel?: string;
  /** UID of the user who triggered the action (when available). */
  actorUid?: string;
  /** Display name of the actor at action time. */
  actorName?: string;
  /** Optional reason supplied by the user (void reason, return reason, etc.). */
  reason?: string;
  /** Compact human-readable summary of the change ("price 5.00 → 6.50", "stock −3"). Avoid full record dumps. */
  summary?: string;
  /** Free-form metadata, kept small. Use sparingly. */
  metadata?: Record<string, string | number | boolean | null>;
  shiftId?: string;
  createdAt: string;
  syncStatus?: SyncStatus;
  syncedAt?: string;
  lastSyncError?: string;
}

export interface ProductFormValues {
  barcode: string;
  name: string;
  category: string;
  brand?: string;
  unit: string;
  // When 'weight', the numeric fields below are entered in KILOGRAMS (stock,
  // low-stock threshold) and price-per-kg (buy/sell); the service converts
  // stock thresholds to integer grams on save. Absent === 'unit'.
  saleType?: ProductSaleType;
  quantityInStock: number;
  buyPrice: number;
  sellPrice: number;
  minimumStockAlert: number;
  supplierName?: string;
  dateAdded: string;
  expiryDate?: string;
  shelfLocation?: string;
  notes?: string;
  status: EntityStatus;
}

export interface PurchaseDraftItem {
  productId: string;
  barcode: string;
  name: string;
  category: string;
  // 'misc' for ad-hoc متفرقات purchase lines; defaults to 'product' when absent.
  itemKind?: LineItemKind;
  miscDescription?: string;
  // No availableStock check on the buy side — we're adding inventory.
  // Existing stock is shown read-only in the UI just for context.
  currentStock: number;
  // Absent === 'unit'. For 'weight' lines, `quantity` is kilograms (the
  // pricing unit, may be fractional) and `baseQuantity` is the integer grams
  // it converts to; `unitCost` is cost per kg. For 'multi_unit' lines,
  // `quantity` is the bought-unit count, `baseQuantity = quantity ×
  // conversionToBase` is the piece count, and `unitCost` is cost per bought unit.
  saleType?: ProductSaleType;
  // multi_unit only: which ProductUnit this line is bought in.
  purchaseUnitId?: string;
  purchaseUnitName?: string;
  conversionToBase?: number;
  baseQuantity?: number;
  quantity: number;
  unitCost: number;
  // Pre-purchase sell price (informational; we don't mutate sellPrice during
  // a purchase, but the cashier may want to see it for margin sanity check).
  unitSellPriceBefore: number;
}

export interface PurchaseFormValues {
  cashierName?: string;
  supplierName?: string;
  supplierPhone?: string;
  supplierInvoiceNumber?: string;
  invoiceDate?: string;
  paymentDueDate?: string;
  paymentMethod: PaymentMethod;
  discountAmount: number;
  taxAmount: number;
  paidAmount: number;
  cashAmount?: number;
  cardAmount?: number;
  electronicChannel?: ElectronicChannel;
  notes?: string;
}

export interface BillDraftItem {
  productId: string;
  barcode: string;
  name: string;
  category: string;
  // 'misc' for ad-hoc متفرقات lines; defaults to 'product' when absent.
  itemKind?: LineItemKind;
  miscDescription?: string;
  availableStock: number;
  // Absent === 'unit'. For 'weight' lines, `quantity` is kilograms (pricing
  // unit, may be fractional), `baseQuantity` is the integer grams sold, and
  // `availableStock` is in grams; unit prices are per kg. For 'multi_unit'
  // lines, `quantity` is the sold-unit count, `baseQuantity = quantity ×
  // conversionToBase` is the piece count, `availableStock` is in base pieces,
  // and unit prices are per sold unit.
  saleType?: ProductSaleType;
  // multi_unit only: which ProductUnit this line sells in. The cart is keyed by
  // productId + saleUnitId so the same product can appear as box AND strip.
  saleUnitId?: string;
  saleUnitName?: string;
  conversionToBase?: number;
  baseQuantity?: number;
  quantity: number;
  unitBuyPrice: number;
  unitSellPrice: number;
}

export interface BillFormValues {
  cashierName?: string;
  customerName?: string;
  customerPhone?: string;
  paymentMethod: PaymentMethod;
  discountAmount: number;
  taxAmount: number;
  paidAmount: number;
  // Retained for backward compatibility with old drafts/records. New UI flows
  // no longer create mixed cash/card payments.
  cashAmount?: number;
  cardAmount?: number;
  electronicChannel?: ElectronicChannel;
  notes?: string;
}

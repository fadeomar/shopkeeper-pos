"use client";

import Link from "next/link";
import { getServiceErrorMessage } from "@/lib/errors/get-error-message";
import { useEffect, useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "@/lib/db/schema";
import { settingsRepo } from "@/lib/db/repositories";
import { isLowStock } from "@/lib/utils/stock";
import { RecordSyncBadge } from "@/components/sync/record-sync-badge";
import { countProductStock } from "@/lib/services/inventory-service";
import { addMoney, formatCurrency, multiplyMoney, roundMoney } from "@/lib/utils/money";
import { Card } from "@/components/ui/card";
import { StatCard } from "@/components/ui/stat-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { QuantityStepper } from "@/components/pos/quantity-stepper";
import { DataTable } from "@/components/ui/data-table";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Modal } from "@/components/ui/modal";
import { useToast } from "@/components/ui/toast";
import { useLocale } from "@/components/providers/locale-context";
import { PageShell } from "@/components/ui/page-shell";
import { PageHeader } from "@/components/ui/page-header";
import type { Product, ProductUnit, StockMovement } from "@/types/domain";
import { formatProductStock } from "@/lib/utils/multi-unit";
import type { ColumnDef } from "@tanstack/react-table";
import { usePermissions } from "@/lib/hooks/use-permissions";
import { queryStockMovements } from "@/features/inventory/utils/movement-search";
import { summarizeProductActivity } from "@/features/inventory/utils/product-activity";
import type { ReportRange } from "@/features/reports/utils/report-summary";
import type { StockMovementType } from "@/types/domain";

const MOVEMENT_LIMIT = 1000;
const MOVEMENT_TYPES: StockMovementType[] = ["sale", "purchase", "return", "adjustment", "damaged", "initial"];

type InventoryModalMode = "count" | null;

const DEFAULT_EXPIRY_WARNING_DAYS = 30;

function daysUntil(date: string): number {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const target = new Date(date);
  target.setHours(0, 0, 0, 0);
  return Math.ceil((target.getTime() - today.getTime()) / 86_400_000);
}


function movementLabelKey(type: StockMovement["movementType"], quantityChange: number): string {
  if (type === "sale") return quantityChange < 0 ? "inventory.movementSaleStockOut" : "inventory.movementSale";
  if (type === "purchase") return quantityChange >= 0 ? "inventory.movementPurchaseStockIn" : "inventory.movementPurchase";
  if (type === "return") return quantityChange >= 0 ? "inventory.movementReturnStockIn" : "inventory.movementReturnStockOut";
  if (type === "adjustment") return quantityChange >= 0 ? "inventory.movementAdjustmentStockIn" : "inventory.movementAdjustmentStockOut";
  if (type === "damaged") return "inventory.movementDamagedStockOut";
  return "inventory.movementInitialStockIn";
}

function formatDateTime(value: string): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

export function InventoryWorkspace() {
  const { t } = useLocale();
  const { push } = useToast();
  const products = useLiveQuery(
    () => db.products.orderBy("name").toArray(),
    [],
  );
  const { canViewProfit } = usePermissions();
  // Movement search + filters. The query runs against the whole history
  // (indexed lookups), never just the rows on screen.
  const [movementText, setMovementText] = useState("");
  const [debouncedText, setDebouncedText] = useState("");
  const [movementType, setMovementType] = useState<"all" | StockMovementType>("all");
  const [movementFrom, setMovementFrom] = useState("");
  const [movementTo, setMovementTo] = useState("");
  // Product lookup (also narrows the movement history below it).
  const [movementLimit, setMovementLimit] = useState(MOVEMENT_LIMIT);
  const [lookupProductId, setLookupProductId] = useState("");
  const [lookupRange, setLookupRange] = useState<ReportRange>("today");
  const [lookupFrom, setLookupFrom] = useState("");
  const [lookupTo, setLookupTo] = useState("");
  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedText(movementText), 250);
    return () => window.clearTimeout(id);
  }, [movementText]);
  const inventoryLots = useLiveQuery(() => db.inventoryLots.toArray(), []);
  const productUnits = useLiveQuery(() => db.productUnits.toArray(), []);
  const movements = useLiveQuery(
    () =>
      products
        ? queryStockMovements(
            {
              text: debouncedText,
              productId: lookupProductId || undefined,
              type: movementType,
              from: movementFrom,
              to: movementTo,
              // one extra row tells us whether there is more to show
              limit: movementLimit + 1,
            },
            products,
          )
        : Promise.resolve([] as StockMovement[]),
    [products, debouncedText, lookupProductId, movementType, movementFrom, movementTo, movementLimit],
  );
  const hasMoreMovements = (movements?.length ?? 0) > movementLimit;
  const visibleMovements = useMemo(() => (movements ?? []).slice(0, movementLimit), [movements, movementLimit]);
  // A new search starts again from the first page.
  useEffect(() => {
    setMovementLimit(MOVEMENT_LIMIT);
  }, [debouncedText, lookupProductId, movementType, movementFrom, movementTo]);
  const lookupProduct = useMemo(
    () => (products ?? []).find((p) => p.id === lookupProductId),
    [products, lookupProductId],
  );
  const lookupData = useLiveQuery(
    async () => {
      if (!lookupProductId) return null;
      const [bills, billItems, allocations, productMovements] = await Promise.all([
        db.bills.toArray(),
        db.billItems.where("originalProductId").equals(lookupProductId).toArray(),
        db.billItemCostAllocations.toArray(),
        db.stockMovements.where("productId").equals(lookupProductId).toArray(),
      ]);
      return { bills, billItems, allocations, productMovements };
    },
    [lookupProductId],
  );
  const activity = useMemo(
    () =>
      lookupProduct && lookupData
        ? summarizeProductActivity({
            product: lookupProduct,
            bills: lookupData.bills,
            billItems: lookupData.billItems,
            allocations: lookupData.allocations,
            movements: lookupData.productMovements,
            filters: { range: lookupRange, customFrom: lookupFrom, customTo: lookupTo },
          })
        : null,
    [lookupProduct, lookupData, lookupRange, lookupFrom, lookupTo],
  );
  const unitsByProduct = useMemo(() => {
    const map = new Map<string, ProductUnit[]>();
    for (const unit of productUnits ?? []) {
      const list = map.get(unit.productId) ?? [];
      list.push(unit);
      map.set(unit.productId, list);
    }
    return map;
  }, [productUnits]);
  const settings = useLiveQuery(() => settingsRepo.get(), []);

  // Stock line for the inventory cards: a mixed-unit breakdown for multi_unit
  // products ("9 box + 12 strip + 7 pill"), the plain count otherwise.
  const renderStockMeta = (product: Product) =>
    `${formatProductStock(product, unitsByProduct.get(product.id), product.quantityInStock)} / min ${product.minimumStockAlert}`;

  const [mode, setMode] = useState<InventoryModalMode>(null);
  const [selectedProductId, setSelectedProductId] = useState("");
  const [quantity, setQuantity] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const activeProducts = useMemo(
    () => (products ?? []).filter((product) => product.status === "active"),
    [products],
  );

  const productsById = useMemo(() => {
    const map = new Map<string, Product>();
    (products ?? []).forEach((product) => map.set(product.id, product));
    return map;
  }, [products]);

  const lowStockProducts = activeProducts.filter(
    (product) => product.quantityInStock > 0 && isLowStock(product, settings),
  );
  const outOfStockProducts = activeProducts.filter(
    (product) => product.quantityInStock <= 0,
  );
  const expiryWarningDays = Math.max(
    0,
    Math.trunc(settings?.expiryWarningDays ?? DEFAULT_EXPIRY_WARNING_DAYS),
  );
  const expiringProducts = activeProducts
    .filter((product) => {
      if (!product.expiryDate) return false;
      const days = daysUntil(product.expiryDate);
      return days >= 0 && days <= expiryWarningDays;
    })
    .sort((a, b) => String(a.expiryDate).localeCompare(String(b.expiryDate)));

  const currency = settings?.currency ?? "ILS";
  // Inventory cost value comes from FIFO lots — sum(quantityRemaining ×
  // unitCost) across non-voided lots — NOT quantityInStock × latest buyPrice,
  // which mis-values stock whenever older remaining lots cost differently.
  const stockValue = useMemo(
    () =>
      (inventoryLots ?? []).reduce((sum, lot) => {
        if (lot.status === "voided" || lot.quantityRemaining <= 0) return sum;
        return addMoney(sum, multiplyMoney(lot.unitCost, lot.quantityRemaining));
      }, 0),
    [inventoryLots],
  );
  const retailValue = roundMoney(
    activeProducts.reduce(
      (sum, product) => addMoney(sum, multiplyMoney(product.sellPrice, product.quantityInStock)),
      0,
    ),
  );

  function openModal(
    nextMode: Exclude<InventoryModalMode, null>,
    product?: Product,
  ) {
    setMode(nextMode);
    setSelectedProductId(product?.id ?? activeProducts[0]?.id ?? "");
    setQuantity(
      nextMode === "count" && product ? product.quantityInStock : null,
    );
    setNote("");
  }

  function closeModal() {
    if (submitting) return;
    setMode(null);
  }

  async function submitInventoryAction() {
    const product = activeProducts.find(
      (item) => item.id === selectedProductId,
    );

    if (!product) {
      push(t("inventory.selectProductFirst"));
      return;
    }
    if (quantity == null || !Number.isInteger(quantity) || quantity < 0) {
      push(t("inventory.invalidQuantity"));
      return;
    }

    try {
      setSubmitting(true);
      if (mode === "count") {
        await countProductStock(product, quantity, note);
        push(t("inventory.stockCountSaved"));
      }
      setMode(null);
    } catch (error) {
      push(getServiceErrorMessage(error, t, t("inventory.actionFailed")));
    } finally {
      setSubmitting(false);
    }
  }

  const selectedProduct = activeProducts.find(
    (product) => product.id === selectedProductId,
  );
  const countedDifference =
    selectedProduct && mode === "count" && quantity != null
      ? quantity - selectedProduct.quantityInStock
      : 0;

  const movementColumns: ColumnDef<StockMovement>[] = [
    {
      header: t("inventory.date"),
      accessorKey: "createdAt",
      cell: ({ row }) => (
        <span className="whitespace-nowrap text-slate-500">
          {formatDateTime(row.original.createdAt)}
        </span>
      ),
    },
    {
      header: t("inventory.product"),
      accessorKey: "productId",
      cell: ({ row }) => {
        const product = productsById.get(row.original.productId);
        return (
          <span className="flex flex-col">
            <span className="font-medium text-slate-800">
              {product?.name ?? t("inventory.unknownProduct")}
            </span>
            {product?.barcode ? (
              <span className="text-xs text-slate-500" dir="ltr">{product.barcode}</span>
            ) : null}
          </span>
        );
      },
    },
    {
      header: t("inventory.type"),
      accessorKey: "movementType",
      cell: ({ row }) => (
        <span className="text-slate-600">
          {t(movementLabelKey(row.original.movementType, row.original.quantityChange))}
        </span>
      ),
    },
    {
      header: t("inventory.change"),
      accessorKey: "quantityChange",
      cell: ({ row }) => {
        const isPositive = row.original.quantityChange >= 0;
        return (
          <span
            className={`whitespace-nowrap font-semibold ${isPositive ? "text-success" : "text-danger"}`}
          >
            {isPositive ? "+" : ""}
            {row.original.quantityChange}
          </span>
        );
      },
    },
    {
      header: t("inventory.note"),
      accessorKey: "note",
      cell: ({ row }) => (
        <span className="min-w-[220px] text-slate-500">
          {row.original.note || row.original.referenceType}
        </span>
      ),
    },
    {
      header: t("sync.status"),
      accessorKey: "syncStatus",
      cell: ({ row }) => <RecordSyncBadge status={row.original.syncStatus} />,
    },
  ];

  const productOptions = activeProducts.map((product) => ({
    value: product.id,
    label: product.name,
    description: [
      product.barcode,
      product.shelfLocation
        ? `${t("products.shelf")} ${product.shelfLocation}`
        : null,
    ]
      .filter(Boolean)
      .join(" • "),
    meta: (
      <span className="text-xs text-slate-500">
        {t("inventory.currentStock")}: {product.quantityInStock}
      </span>
    ),
  }));

  return (
    <PageShell>
      <PageHeader
        title={t("inventory.title")}
        description={t("inventory.subtitle")}
        actions={
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={() => openModal("count")}
            >
              {t("inventory.stockCount")}
            </Button>
            <Link
              href={"/purchases/new" as never}
              className="inline-flex h-[42px] items-center justify-center gap-2 rounded-xl bg-brand px-4 text-sm font-semibold text-white hover:bg-brand-hover active:bg-brand-hover"
            >
              {t("purchases.newPurchase")}
            </Link>
          </>
        }
      />

      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          filled
          tone={lowStockProducts.length > 0 ? "warning" : "neutral"}
          label={t("inventory.lowStock")}
          value={lowStockProducts.length}
        />
        <StatCard
          filled
          tone={outOfStockProducts.length > 0 ? "danger" : "neutral"}
          label={t("inventory.outOfStock")}
          value={outOfStockProducts.length}
        />
        <StatCard
          filled
          tone={expiringProducts.length > 0 ? "warning" : "neutral"}
          label={t("inventory.expiringSoon")}
          value={expiringProducts.length}
        />
        <StatCard
          filled
          tone="money"
          label={t("inventory.stockCostValue")}
          value={formatCurrency(stockValue, currency)}
          helper={formatCurrency(retailValue, currency)}
        />
      </section>

      <section className="grid gap-4 xl:grid-cols-3">
        <InventoryListCard
          title={t("inventory.lowStock")}
          emptyText={t("inventory.noLowStock")}
          products={lowStockProducts}
          actionLabel={t("purchases.newPurchase")}
          onAction={(product) => {
            window.location.href = `/purchases/new?productId=${encodeURIComponent(product.id)}&source=inventory`;
          }}
          renderMeta={renderStockMeta}
        />
        <InventoryListCard
          title={t("inventory.outOfStock")}
          emptyText={t("inventory.noOutOfStock")}
          products={outOfStockProducts}
          actionLabel={t("purchases.newPurchase")}
          onAction={(product) => {
            window.location.href = `/purchases/new?productId=${encodeURIComponent(product.id)}&source=inventory`;
          }}
          renderMeta={renderStockMeta}
        />
        <InventoryListCard
          title={t("inventory.expiringSoon")}
          emptyText={t("inventory.noExpiringSoon", {
            days: expiryWarningDays,
          })}
          products={expiringProducts}
          actionLabel={t("inventory.count")}
          onAction={(product) => openModal("count", product)}
          renderMeta={(product) =>
            `${t("inventory.expires")}: ${product.expiryDate}`
          }
        />
      </section>

      <Card>
        <h2 className="text-sm font-semibold text-slate-800">{t("inventory.lookupTitle")}</h2>
        <p className="mt-1 text-xs text-slate-500">{t("inventory.lookupHelper")}</p>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="flex flex-col gap-1 text-xs font-medium text-slate-600 sm:col-span-1">
            {t("inventory.product")}
            <SearchableSelect
              value={lookupProductId}
              onValueChange={(v) => setLookupProductId(v ?? "")}
              placeholder={t("inventory.lookupPick")}
              searchPlaceholder={t("products.searchPlaceholder")}
              options={(products ?? []).map((product) => ({
                value: product.id,
                label: product.name,
                description: product.barcode,
              }))}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-slate-600">
            {t("reports.period")}
            <SearchableSelect
              value={lookupRange}
              onValueChange={(v) => setLookupRange((v ?? "today") as ReportRange)}
              placeholder={t("reports.period")}
              searchPlaceholder={t("common.search")}
              options={[
                { value: "today", label: t("reports.today") },
                { value: "week", label: t("reports.last7Days") },
                { value: "month", label: t("reports.thisMonth") },
                { value: "all", label: t("reports.allTime") },
                { value: "custom", label: t("reports.customRange") },
              ]}
            />
          </label>
          {lookupRange === "custom" ? (
            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1 text-xs font-medium text-slate-600">
                {t("reports.fromDate")}
                <Input type="date" dir="ltr" value={lookupFrom} onChange={(e) => setLookupFrom(e.target.value)} />
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium text-slate-600">
                {t("reports.toDate")}
                <Input type="date" dir="ltr" value={lookupTo} onChange={(e) => setLookupTo(e.target.value)} />
              </label>
            </div>
          ) : null}
        </div>
        {lookupProduct && activity ? (
          <div className="mt-4 space-y-3">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <StatCard
                tone="info"
                label={t("inventory.lookupCurrentStock")}
                value={formatProductStock(lookupProduct, unitsByProduct.get(lookupProduct.id), activity.currentStock)}
              />
              <StatCard label={t("inventory.lookupSold")} value={String(activity.soldQty)} />
              <StatCard label={t("inventory.lookupReturned")} value={String(activity.returnedQty)} tone="warning" />
              <StatCard label={t("inventory.lookupNetSold")} value={String(activity.netSoldQty)} tone="positive" />
              <StatCard label={t("inventory.lookupPurchased")} value={String(activity.purchasedQty)} />
              <StatCard label={t("inventory.lookupNetSales")} value={formatCurrency(activity.netSales, settings?.currency ?? "ILS")} />
              {canViewProfit ? (
                <>
                  <StatCard label={t("inventory.lookupCost")} value={formatCurrency(activity.costOfGoodsSold, settings?.currency ?? "ILS")} />
                  <StatCard label={t("inventory.lookupProfit")} value={formatCurrency(activity.grossProfit, settings?.currency ?? "ILS")} tone="positive" />
                </>
              ) : null}
            </div>
            {activity.invoiceCount === 0 ? (
              <p className="text-xs text-slate-500">{t("inventory.lookupNoSales")}</p>
            ) : (
              <p className="text-xs text-slate-500">
                {t("inventory.lookupInvoices")}: {activity.invoiceCount}
              </p>
            )}
          </div>
        ) : null}
      </Card>

      <Card>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex flex-col gap-1 text-xs font-medium text-slate-600 lg:col-span-2">
            {t("inventory.movementHistory")}
            <Input
              type="search"
              value={movementText}
              onChange={(e) => setMovementText(e.target.value)}
              placeholder={t("inventory.movementSearchPlaceholder")}
              aria-label={t("inventory.movementSearchPlaceholder")}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-slate-600">
            {t("inventory.type")}
            <SearchableSelect
              value={movementType}
              onValueChange={(v) => setMovementType((v ?? "all") as "all" | StockMovementType)}
              searchPlaceholder={t("common.search")}
              options={[
                { value: "all", label: t("inventory.movementAllTypes") },
                ...MOVEMENT_TYPES.map((type) => ({
                  value: type,
                  label: t(movementLabelKey(type, type === "sale" || type === "damaged" ? -1 : 1)),
                })),
              ]}
            />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 text-xs font-medium text-slate-600">
              {t("reports.fromDate")}
              <Input type="date" dir="ltr" value={movementFrom} onChange={(e) => setMovementFrom(e.target.value)} />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-slate-600">
              {t("reports.toDate")}
              <Input type="date" dir="ltr" value={movementTo} onChange={(e) => setMovementTo(e.target.value)} />
            </label>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <span>
            {movements ? t("inventory.movementCount", { count: String(visibleMovements.length) }) : null}
          </span>
          {hasMoreMovements && (
            <Button type="button" variant="secondary" onClick={() => setMovementLimit((n) => n + MOVEMENT_LIMIT)}>
              {t("inventory.movementShowMore")}
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setMovementText("");
              setMovementType("all");
              setMovementFrom("");
              setMovementTo("");
              setLookupProductId("");
            }}
          >
            {t("inventory.movementReset")}
          </Button>
        </div>
      </Card>

      <DataTable
        columns={movementColumns}
        enableGlobalSearch={false}
        data={visibleMovements}
        title={t("inventory.movementHistory")}
        description={t("inventory.movementHistoryDesc")}
        loading={!movements}
        emptyTitle={movementText || lookupProductId || movementType !== "all" || movementFrom || movementTo ? t("inventory.movementNoMatches") : t("inventory.noMovements")}
        searchPlaceholder={t("dataTable.search")}
        labels={{
          searchPlaceholder: t("dataTable.search"),
          loading: t("dataTable.loading"),
          page: t("dataTable.page"),
          of: t("dataTable.of"),
          rowsPerPage: t("dataTable.rowsPerPage"),
          first: t("dataTable.first"),
          previous: t("dataTable.previous"),
          next: t("dataTable.next"),
          last: t("dataTable.last"),
        }}
        pageSize={10}
        getRowId={(row) => row.id}
      />

      <Modal
        open={mode !== null}
        title={t("inventory.stockCount")}
        description={t("inventory.stockCountDesc")}
        onClose={closeModal}
        footer={
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={closeModal}
              disabled={submitting}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              onClick={submitInventoryAction}
              disabled={submitting || !activeProducts.length}
            >
              {submitting ? t("common.loading") : t("common.save")}
            </Button>
          </>
        }
      >
        <div
          className="flex flex-col gap-4"
          onKeyDown={(e) => {
            // The on-screen numeric keyboard's "done/✓" key sends Enter but
            // doesn't blur, so the keyboard lingers. Blur the field on Enter to
            // dismiss it (without submitting — Save is an explicit tap).
            if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
              e.preventDefault();
              e.target.blur();
            }
          }}
        >
          <label className="flex flex-col gap-1 text-sm font-medium text-slate-700">
            {t("inventory.product")}
            <SearchableSelect
              value={selectedProductId}
              onValueChange={(value) => setSelectedProductId(value ?? "")}
              options={productOptions}
              placeholder={t("inventory.product")}
              searchPlaceholder={t("products.searchPlaceholder")}
              emptyMessage={t("products.noProducts")}
              disabled={!activeProducts.length}
            />
          </label>

          {selectedProduct && (
            <div className="rounded-xl bg-slate-50 px-3 py-2 text-sm text-slate-600">
              {t("inventory.currentStock")}:{" "}
              <strong>{selectedProduct.quantityInStock}</strong>
              {Number.isFinite(countedDifference) && quantity !== null && (
                <span className="ms-3">
                  {t("inventory.difference")}:{" "}
                  <strong>
                    {countedDifference > 0 ? "+" : ""}
                    {countedDifference}
                  </strong>
                </span>
              )}
            </div>
          )}

          <label className="flex flex-col gap-1 text-sm font-medium text-slate-700">
            {t("inventory.countedQuantity")}
            <QuantityStepper
              value={quantity ?? 0}
              onChange={setQuantity}
              min={0}
            />
          </label>

          <label className="flex flex-col gap-1 text-sm font-medium text-slate-700">
            {t("inventory.note")}
            <Input
              value={note}
              placeholder={t("inventory.notePlaceholder")}
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
        </div>
      </Modal>
    </PageShell>
  );
}

function InventoryListCard({
  title,
  emptyText,
  products,
  actionLabel,
  onAction,
  renderMeta,
}: {
  title: string;
  emptyText: string;
  products: Product[];
  actionLabel: string;
  onAction: (product: Product) => void;
  renderMeta?: (product: Product) => string;
}) {
  return (
    <Card className="flex min-h-[260px] flex-col gap-3 bg-surface shadow-xs">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-base font-semibold text-fg">{title}</h3>
        {products.length > 0 && (
          <span className="rounded-full bg-surface-soft px-2.5 py-1 text-xs font-semibold text-fg-muted">
            {products.length}
          </span>
        )}
      </div>
      {products.length === 0 && (
        <p className="rounded-xl border border-dashed border-border-default bg-surface-soft/45 px-3 py-6 text-center text-sm text-fg-muted">
          {emptyText}
        </p>
      )}
      <div className="flex flex-col divide-y divide-border-subtle">
        {products.slice(0, 8).map((product) => (
          <div
            key={product.id}
            className="flex items-center justify-between gap-3 py-3"
          >
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-fg">
                {product.name}
              </p>
              <p className="text-xs text-fg-muted">
                {renderMeta
                  ? renderMeta(product)
                  : `${product.quantityInStock} / min ${product.minimumStockAlert}`}
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => onAction(product)}
            >
              {actionLabel}
            </Button>
          </div>
        ))}
      </div>
      {products.length > 8 && (
        <p className="text-xs text-fg-muted">+{products.length - 8} more</p>
      )}
    </Card>
  );
}

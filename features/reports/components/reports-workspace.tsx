"use client";

import { type ReactNode, useMemo, useState } from "react";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "@/lib/db/schema";
import { settingsRepo } from "@/lib/db/repositories";
import { formatCurrency, MONEY_EPSILON, roundMoney } from "@/lib/utils/money";
import { getCustomerLedger } from "@/lib/services/customer-ledger-service";
import { getSupplierLedger } from "@/lib/services/supplier-ledger-service";
import { formatWeightOrCount } from "@/lib/utils/weight";
import { downloadCSV } from "@/lib/utils/export-csv";
import { Card } from "@/components/ui/card";
import { StatCard } from "@/components/ui/stat-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { useLocale } from "@/components/providers/locale-context";
import { PageShell } from "@/components/ui/page-shell";
import { PageHeader } from "@/components/ui/page-header";
import { usePermissions } from "@/lib/hooks/use-permissions";
import {
  buildDailyTrend,
  getLowStockSoldProducts,
  summarizeProductSales,
  summarizeCategorySales,
  summarizeCustomerSales,
  summarizeSupplierPurchases,
  type CategorySalesRow,
  type PartyReportRow,
  type ProductSalesRow,
  type ReportRange,
  type TrendRow,
} from "@/features/reports/utils/report-summary";
import { buildDailyBreakdown, type MethodTotals } from "@/features/reports/utils/financial-summary";
import { buildPeriodReport } from "@/features/reports/utils/period-report";

function ProductRows({
  rows,
  currency,
  emptyText,
  showProfit,
}: {
  rows: ProductSalesRow[];
  currency: string;
  emptyText: string;
  showProfit: boolean;
}) {
  const { t } = useLocale();
  if (rows.length === 0) {
    return (
      <p className="py-8 text-center text-sm text-slate-500">{emptyText}</p>
    );
  }

  return (
    <div className="divide-y divide-slate-100">
      {rows.map((row) => (
        <div
          key={row.key}
          className="grid grid-cols-[1fr_auto] gap-3 py-3 text-sm"
        >
          <div className="min-w-0">
            <p className="truncate font-semibold text-slate-800">{row.name}</p>
            <p className="truncate text-xs text-slate-500">
              {row.barcode} · {row.category || "—"}
            </p>
          </div>
          <div className="text-end">
            <p className="font-bold text-slate-900 tabular-nums">
              {formatCurrency(row.revenue, currency)}
            </p>
            <p className="text-xs text-slate-500">
              {t("reports.qty")}: {formatWeightOrCount(row.saleType, row.baseQuantity, row.quantity)}
              {showProfit ? ` · ${formatCurrency(row.profit, currency)}` : ""}
            </p>
          </div>
        </div>
      ))}
    </div>
  );
}


function CategoryRows({
  rows,
  currency,
  emptyText,
  showProfit,
}: {
  rows: CategorySalesRow[];
  currency: string;
  emptyText: string;
  showProfit: boolean;
}) {
  const { t } = useLocale();
  if (rows.length === 0) {
    return <p className="py-8 text-center text-sm text-slate-500">{emptyText}</p>;
  }
  return (
    <div className="divide-y divide-slate-100">
      {rows.map((row) => (
        <div key={row.key} className="grid grid-cols-[1fr_auto] gap-3 py-3 text-sm">
          <div>
            <p className="font-semibold text-slate-800">{row.category}</p>
            <p className="text-xs text-slate-500">{t("reports.qty")}: {row.quantity}</p>
          </div>
          <div className="text-end">
            <p className="font-bold tabular-nums text-slate-900">{formatCurrency(row.revenue, currency)}</p>
            {showProfit && <p className="text-xs text-success">{formatCurrency(row.profit, currency)}</p>}
          </div>
        </div>
      ))}
    </div>
  );
}

function PartyRows({
  rows,
  currency,
  emptyText,
  dueLabel,
}: {
  rows: PartyReportRow[];
  currency: string;
  emptyText: string;
  dueLabel: string;
}) {
  const { t } = useLocale();
  if (rows.length === 0) {
    return <p className="py-8 text-center text-sm text-slate-500">{emptyText}</p>;
  }
  return (
    <div className="divide-y divide-slate-100">
      {rows.map((row) => (
        <div key={row.key} className="grid grid-cols-[1fr_auto] gap-3 py-3 text-sm">
          <div className="min-w-0">
            <p className="truncate font-semibold text-slate-800">{row.name}</p>
            <p className="truncate text-xs text-slate-500">
              {row.phone || "—"} · {row.count} {t("reports.entries")}
            </p>
          </div>
          <div className="text-end">
            <p className="font-bold tabular-nums text-slate-900">{formatCurrency(row.total, currency)}</p>
            {row.due > 0 && <p className="text-xs font-medium text-danger">{dueLabel}: {formatCurrency(row.due, currency)}</p>}
          </div>
        </div>
      ))}
    </div>
  );
}


function ReportPanel({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <Card className="overflow-hidden bg-surface shadow-xs" padding="none">
      <div className="border-b border-border-subtle bg-surface-soft/45 px-5 py-4">
        <div className="mb-3 h-1 w-10 rounded-full bg-brand/35" aria-hidden />
        <h3 className="text-base font-semibold text-fg">{title}</h3>
        {description && (
          <p className="mt-1 text-sm leading-6 text-fg-muted">{description}</p>
        )}
      </div>
      <div className="px-5 py-4">{children}</div>
    </Card>
  );
}

/** A labelled group of summary cards, so each figure sits under what it measures. */
function ReportGroup({
  title,
  note,
  children,
}: {
  title: string;
  note?: string;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-3">
      <div>
        <h2 className="text-sm font-semibold text-fg">{title}</h2>
        {note && <p className="mt-0.5 text-xs text-slate-500">{note}</p>}
      </div>
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">{children}</div>
    </section>
  );
}

function TrendBars({ rows, currency }: { rows: TrendRow[]; currency: string }) {
  const max = Math.max(1, ...rows.map((row) => row.sales));

  return (
    <div className="space-y-3">
      {rows.map((row) => {
        const width = Math.max(4, Math.round((row.sales / max) * 100));
        return (
          <div
            key={row.label}
            className="grid grid-cols-[74px_1fr_auto] items-center gap-3 text-sm"
          >
            <span className="text-xs font-medium text-slate-500">
              {row.label}
            </span>
            <div className="h-3 overflow-hidden rounded-full bg-slate-100">
              <div
                className="h-full rounded-full bg-brand"
                style={{ width: `${width}%` }}
              />
            </div>
            <span className="text-xs font-semibold tabular-nums text-slate-700">
              {formatCurrency(row.sales, currency)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function ReportsWorkspace() {
  const { t } = useLocale();
  const { canViewProfit } = usePermissions();
  const bills = useLiveQuery(
    () => db.bills.orderBy("createdAt").reverse().toArray(),
    [],
  );
  const billItems = useLiveQuery(() => db.billItems.toArray(), []);
  const costAllocations = useLiveQuery(() => db.billItemCostAllocations.toArray(), []);
  const products = useLiveQuery(() => db.products.toArray(), []);
  const purchases = useLiveQuery(
    () => db.purchases.orderBy("createdAt").reverse().toArray(),
    [],
  );
  const expenses = useLiveQuery(
    () => db.expenses.orderBy("createdAt").reverse().toArray(),
    [],
    [],
  );
  const supplierPayments = useLiveQuery(
    () => db.supplierPayments.toArray(),
    [],
  );
  const settings = useLiveQuery(() => settingsRepo.get(), []);
  const customerPayments = useLiveQuery(
    () => db.customerPayments.toArray(),
    [],
  );
  const cashMovements = useLiveQuery(() => db.cashMovements.toArray(), [], []);
  const shifts = useLiveQuery(() => db.shifts.toArray(), [], []);
  const [range, setRange] = useState<ReportRange>("today");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");

  const currency = settings?.currency ?? "ILS";
  const loading = !bills || !billItems || !products;

  // One shared computation for the whole period (also used by the Z report).
  const period = useMemo(
    () =>
      buildPeriodReport(
        {
          bills: bills ?? [],
          purchases: purchases ?? [],
          customerPayments: customerPayments ?? [],
          supplierPayments: supplierPayments ?? [],
          expenses: expenses ?? [],
          cashMovements: cashMovements ?? [],
          shifts: shifts ?? [],
        },
        { range, customFrom, customTo },
      ),
    [bills, purchases, customerPayments, supplierPayments, expenses, cashMovements, shifts, range, customFrom, customTo],
  );
  const filteredBills = period.bills;
  const filteredPurchases = period.purchases;
  const filteredSupplierPayments = period.supplierPayments;
  const summary = period.salesView;
  const expenseSummary = period.expenseSummary;
  const netProfitAfterExpenses = period.financial.profitability.netOperatingProfit;
  const grossMargin = period.financial.profitability.grossMarginPct;
  const purchaseSummary = period.purchaseSummary;
  const customerPaymentsCashIn = period.reconciliation.customerCashIn;
  const financial = period.financial;
  const reconciliation = period.reconciliation;
  const drawerNegative = reconciliation.expectedDrawer < -MONEY_EPSILON;
  // What is owed RIGHT NOW (all time, after payments and returns). The movement
  // table below only shows credit created inside the selected period.
  const customerLedger = useLiveQuery(() => getCustomerLedger(), []);
  const supplierLedger = useLiveQuery(() => getSupplierLedger(), []);
  const outstanding = useMemo(
    () => ({
      customers: roundMoney((customerLedger ?? []).reduce((sum, r) => sum + Math.max(0, r.balanceDue), 0)),
      suppliers: roundMoney((supplierLedger ?? []).reduce((sum, r) => sum + Math.max(0, r.balanceOwed), 0)),
    }),
    [customerLedger, supplierLedger],
  );
  const dailyBreakdown = useMemo(
    () => buildDailyBreakdown({ bills: period.bills, expenses: period.expenses, returnEvents: period.returnEvents }),
    [period],
  );
  const productSales = useMemo(
    () => summarizeProductSales(filteredBills, billItems ?? [], products ?? [], costAllocations ?? []),
    [filteredBills, billItems, products, costAllocations],
  );
  // Aggregate the متفرقات (misc) rows into a single revenue/quantity figure
  // for the headline stat card.
  const miscSalesSummary = useMemo(
    () =>
      productSales
        .filter((row) => row.isMisc)
        .reduce(
          (acc, row) => ({
            quantity: acc.quantity + row.quantity,
            revenue: acc.revenue + row.revenue,
          }),
          { quantity: 0, revenue: 0 },
        ),
    [productSales],
  );
  const categorySales = useMemo(() => summarizeCategorySales(productSales).slice(0, 8), [productSales]);
  const topCustomers = useMemo(() => summarizeCustomerSales(filteredBills).slice(0, 8), [filteredBills]);
  const topSuppliers = useMemo(() => summarizeSupplierPurchases(filteredPurchases).slice(0, 8), [filteredPurchases]);
  const topProducts = productSales.slice(0, 8);
  const highestProfitProducts = [...productSales]
    .sort((a, b) => b.profit - a.profit)
    .slice(0, 8);
  const lowStockSoldProducts = getLowStockSoldProducts(productSales).slice(
    0,
    8,
  );
  const trendRows = useMemo(
    () => buildDailyTrend(filteredBills, 7),
    [filteredBills],
  );

  function exportReportsCsv() {
    const stamp = new Date().toISOString().slice(0, 10);
    const rows = [
      { label: t("reports.totalSales"), value: summary.sales },
      ...(canViewProfit
        ? [
            { label: t("reports.totalProfit"), value: summary.profit },
            { label: t("reports.expensesTotal"), value: expenseSummary.total },
            { label: t("reports.netProfitAfterExpenses"), value: netProfitAfterExpenses },
          ]
        : []),
      { label: t("reports.purchaseCost"), value: purchaseSummary.purchaseCost },
      { label: t("reports.supplierPayments"), value: purchaseSummary.supplierPayments },
      { label: t("reports.customerPaymentsCashIn"), value: period.customerPaymentsTotal },
      { label: t("reports.expectedDrawerCash"), value: reconciliation.expectedDrawer },
    ];

    downloadCSV(
      rows,
      [
        { header: "metric", value: (row) => row.label },
        { header: "value", value: (row) => row.value },
      ],
      `asas-reports-${stamp}.csv`,
    );
  }

  if (loading) {
    return (
      <Card>
        <p className="text-sm text-slate-500">{t("common.loading")}</p>
      </Card>
    );
  }

  return (
    <PageShell>
      <PageHeader
        title={t("reports.title")}
        description={t("reports.subtitle")}
        actions={
          <div className="grid w-full grid-cols-2 gap-2 sm:w-auto sm:flex sm:flex-wrap sm:justify-end">
            <Link
              // typed-routes hasn't been regenerated yet for the new /reports/z page;
              // the route exists at app/reports/z/page.tsx so the cast is safe.
              href={"/reports/z" as never}
              className="inline-flex min-h-[42px] items-center justify-center rounded-xl bg-brand px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-brand-hover"
            >
              {t("reports.openZReport")}
            </Link>
            <Button type="button" variant="secondary" onClick={exportReportsCsv}>
              {t("reports.exportCsv")}
            </Button>
            <Link
              href="/bills"
              className="inline-flex min-h-[42px] items-center justify-center rounded-xl bg-surface-soft px-4 py-2.5 text-sm font-semibold text-fg-secondary transition-colors hover:bg-surface-muted"
            >
              {t("reports.openBills")}
            </Link>
            <Link
              href="/inventory"
              className="inline-flex min-h-[42px] items-center justify-center rounded-xl bg-brand-soft px-4 py-2.5 text-sm font-semibold text-brand transition-colors hover:bg-brand-soft/80"
            >
              {t("reports.openInventory")}
            </Link>
          </div>
        }
      />

      <Card>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_auto] md:items-end">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="flex flex-col gap-1 text-sm font-medium text-slate-700">
              {t("reports.period")}
              <SearchableSelect
                value={range}
                onValueChange={(value) =>
                  setRange((value ?? "today") as ReportRange)
                }
                placeholder={t("reports.period")}
                searchPlaceholder={t("common.search")}
                options={[
                  { value: "today", label: t("reports.today") },
                  { value: "yesterday", label: t("reports.yesterday") },
                  { value: "week", label: t("reports.last7Days") },
                  { value: "month", label: t("reports.thisMonth") },
                  { value: "lastMonth", label: t("reports.lastMonth") },
                  { value: "all", label: t("reports.allTime") },
                  { value: "custom", label: t("reports.customRange") },
                ]}
              />
            </label>
            {range === "custom" && (
              <>
                <label className="flex flex-col gap-1 text-sm font-medium text-slate-700">
                  {t("reports.fromDate")}
                  <Input
                    type="date"
                    value={customFrom}
                    onChange={(event) => setCustomFrom(event.target.value)}
                  />
                </label>
                <label className="flex flex-col gap-1 text-sm font-medium text-slate-700">
                  {t("reports.toDate")}
                  <Input
                    type="date"
                    value={customTo}
                    onChange={(event) => setCustomTo(event.target.value)}
                  />
                </label>
              </>
            )}
          </div>
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setRange("today");
              setCustomFrom("");
              setCustomTo("");
            }}
          >
            {t("common.reset")}
          </Button>
        </div>
      </Card>

      {/* Sales and profit. Every figure here comes from the one shared period
          computation. Profit cards are permission-gated (canViewProfit). */}
      <ReportGroup title={t("reports.groupSales")}>
        <StatCard filled tone="neutral" label={t("reports.grossSales")} value={formatCurrency(financial.sales.grossSales, currency)} helper={t("reports.grossSalesHelper")} />
        <StatCard
          filled
          tone="neutral"
          label={`${t("reports.discountsTotal")} / ${t("reports.returnsTotal")}`}
          value={`${formatCurrency(financial.sales.discounts, currency)} / ${formatCurrency(financial.sales.returns, currency)}`}
        />
        <StatCard
          filled
          tone="brand"
          label={t("reports.netSales")}
          value={formatCurrency(financial.sales.netSales, currency)}
          helper={t("reports.netSalesHelper")}
        />
        <StatCard
          filled
          tone="neutral"
          label={t("reports.totalSales")}
          value={formatCurrency(summary.sales, currency)}
          helper={t("reports.totalSalesHelper")}
          href="/bills"
        />
        {canViewProfit && (
          <StatCard
            filled
            tone="neutral"
            label={t("reports.costOfGoodsSold")}
            value={formatCurrency(financial.profitability.costOfGoodsSold, currency)}
            helper={t("reports.costOfGoodsSoldHelper")}
          />
        )}
        {canViewProfit && (
          <StatCard
            filled
            tone="positive"
            label={t("reports.totalProfit")}
            value={formatCurrency(summary.profit, currency)}
            helper={`${t("reports.grossProfitBeforeExpensesHelper")} ${t("reports.profitExcludesMisc")}`}
          />
        )}
        <StatCard
          filled
          tone="danger"
          label={t("reports.expensesTotal")}
          value={formatCurrency(expenseSummary.total, currency)}
          helper={`${expenseSummary.expenseCount} ${t("reports.entries")}`}
          href="/expenses"
        />
        {canViewProfit && (
          <StatCard
            filled
            tone={netProfitAfterExpenses >= 0 ? "positive" : "danger"}
            label={t("reports.netOperatingProfit")}
            value={formatCurrency(netProfitAfterExpenses, currency)}
            helper={t("reports.netOperatingProfitHelper")}
          />
        )}
        {canViewProfit && (
          <StatCard
            filled
            tone="info"
            label={t("reports.grossMargin")}
            value={`${grossMargin.toFixed(1)}%`}
            helper={t("reports.grossMarginHelper")}
          />
        )}
        <StatCard
          filled
          tone="neutral"
          label={t("reports.billCount")}
          value={String(summary.billCount)}
          helper={`${t("reports.averageBill")}: ${formatCurrency(summary.averageBill, currency)}`}
          href="/bills"
        />
        <StatCard
          filled
          tone="neutral"
          label={t("reports.miscSales")}
          value={formatCurrency(miscSalesSummary.revenue, currency)}
          helper={t("reports.miscSalesHelper", { count: String(miscSalesSummary.quantity) })}
        />
      </ReportGroup>

      {/* Money received, and the physical drawer (cash only) kept separate. */}
      <ReportGroup title={t("reports.groupMoney")}>
        <StatCard
          filled
          tone="positive"
          label={t("reports.customerPaymentsCashIn")}
          value={formatCurrency(period.customerPaymentsTotal, currency)}
          helper={t("reports.customerPaymentsHelper", {
            cash: formatCurrency(customerPaymentsCashIn, currency),
            other: formatCurrency(
              Math.max(0, period.customerPaymentsTotal - customerPaymentsCashIn),
              currency,
            ),
          })}
          href="/customers"
        />
        <StatCard
          filled
          tone={drawerNegative ? "danger" : "info"}
          label={t("reports.expectedDrawerCash")}
          value={formatCurrency(reconciliation.expectedDrawer, currency)}
          helper={t("reports.expectedDrawerHelper")}
          href="/shift"
        />
      </ReportGroup>
      {drawerNegative && (
        <div role="alert" className="rounded-xl bg-warning-soft border border-warning/20 px-4 py-3 text-sm text-warning">
          {t("reports.negativeDrawerWarning", { amount: formatCurrency(reconciliation.expectedDrawer, currency) })}
        </div>
      )}

      {/* Purchases and supplier payments */}
      <ReportGroup title={t("reports.groupPurchases")}>
        <StatCard
          filled
          tone="warning"
          label={t("reports.purchaseCost")}
          value={formatCurrency(purchaseSummary.purchaseCost, currency)}
          helper={`${t("reports.purchaseCount")}: ${purchaseSummary.purchaseCount}`}
          href="/purchases/new"
        />
        <StatCard
          filled
          tone="warning"
          label={t("reports.cashPaidOut")}
          value={formatCurrency(purchaseSummary.cashPaidOut, currency)}
          helper={t("reports.cashPaidOutHelper")}
          href="/cash"
        />
        <StatCard
          filled
          tone="info"
          label={t("reports.supplierPayments")}
          value={formatCurrency(purchaseSummary.supplierPayments, currency)}
          helper={`${filteredSupplierPayments.length} ${t("reports.entries")}`}
          href="/suppliers"
        />
        <StatCard
          filled
          tone="neutral"
          label={t("reports.netSupplierDebt")}
          value={formatCurrency(purchaseSummary.netSupplierDebt, currency)}
          helper={t("reports.netSupplierDebtHelper")}
        />
      </ReportGroup>

      {/* What is owed right now. Not limited to the selected period. */}
      <ReportGroup title={t("reports.groupBalances")} note={t("reports.outstandingHelper")}>
        <StatCard
          filled
          tone="neutral"
          label={t("reports.outstandingCustomers")}
          value={formatCurrency(outstanding.customers, currency)}
          href="/customers"
        />
        <StatCard
          filled
          tone="neutral"
          label={t("reports.outstandingSuppliers")}
          value={formatCurrency(outstanding.suppliers, currency)}
          href="/suppliers"
        />
      </ReportGroup>

      {/* Where these numbers come from, so a gap against another device can be traced:
          this device's time zone and how many of the period's records are not yet
          synced (another device only sees synced records). */}
      <p className="text-xs text-slate-500">
        {t("reports.deviceDataNote", {
          zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          expenses: String(period.expenses.length),
          pending: String(
            period.expenses.filter((e) => e.syncStatus !== "synced").length +
              period.bills.filter((b) => b.syncStatus !== "synced").length,
          ),
        })}
      </p>

      {dailyBreakdown.length > 1 && (
        <section>
          <ReportPanel title={t("reports.dailyBreakdownTitle")}>
            <div role="region" aria-label={t("reports.dailyBreakdownTitle")} tabIndex={0} className="overflow-x-auto focus-visible:ring-2 focus-visible:ring-brand">
              <table className="w-full min-w-[30rem] text-sm">
                <thead>
                  <tr className="text-xs text-slate-500">
                    <th scope="col" className="py-1.5 text-start font-medium">{t("reports.colDate")}</th>
                    <th scope="col" className="py-1.5 text-end font-medium">{t("reports.billCount")}</th>
                    <th scope="col" className="py-1.5 text-end font-medium">{t("reports.netSales")}</th>
                    {canViewProfit && <th scope="col" className="py-1.5 text-end font-medium">{t("reports.grossProfitBeforeExpenses")}</th>}
                    <th scope="col" className="py-1.5 text-end font-medium">{t("reports.expensesTotal")}</th>
                    {canViewProfit && <th scope="col" className="py-1.5 text-end font-medium">{t("reports.netOperatingProfit")}</th>}
                  </tr>
                </thead>
                <tbody className="tabular-nums text-slate-700">
                  {dailyBreakdown.map((row) => (
                    <tr key={row.date} className="border-t border-border-default">
                      <th scope="row" className="py-1.5 text-start font-medium" dir="ltr">{row.date}</th>
                      <td className="py-1.5 text-end">{row.invoiceCount}</td>
                      <td className="py-1.5 text-end" dir="ltr">{formatCurrency(row.netSales, currency)}</td>
                      {canViewProfit && <td className="py-1.5 text-end" dir="ltr">{formatCurrency(row.grossProfit, currency)}</td>}
                      <td className="py-1.5 text-end" dir="ltr">{formatCurrency(row.operatingExpenses, currency)}</td>
                      {canViewProfit && <td className="py-1.5 text-end font-semibold" dir="ltr">{formatCurrency(row.netOperatingProfit, currency)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </ReportPanel>
        </section>
      )}

      <section>
        <ReportPanel title={t("reports.movementTitle")}>
          <p className="mb-3 text-xs text-slate-500">{t("reports.movementHelper")}</p>
          <div role="region" aria-label={t("reports.movementTitle")} tabIndex={0} className="overflow-x-auto focus-visible:ring-2 focus-visible:ring-brand">
            <table className="w-full min-w-[32rem] text-sm">
              <thead>
                <tr className="text-xs text-slate-500">
                  <th scope="col" className="py-1.5 text-start font-medium" />
                  <th scope="col" className="py-1.5 text-end font-medium">{t("reports.colCash")}</th>
                  <th scope="col" className="py-1.5 text-end font-medium">{t("reports.colCard")}</th>
                  <th scope="col" className="py-1.5 text-end font-medium">{t("reports.colBank")}</th>
                  <th scope="col" className="py-1.5 text-end font-medium">{t("reports.colOther")}</th>
                  <th scope="col" className="py-1.5 text-end font-medium">{t("reports.colTotal")}</th>
                </tr>
              </thead>
              <tbody className="tabular-nums">
                {([
                  ["rowSalesReceipts", financial.movement.receipts.sales, false],
                  ["rowCustomerCollections", financial.movement.receipts.customerPayments, false],
                  ["rowActualReceipts", financial.movement.receipts.total, true],
                  ["rowPurchasePayments", financial.movement.payments.purchases, false],
                  ["rowSupplierPayments", financial.movement.payments.supplierPayments, false],
                  ["rowExpensePayments", financial.movement.payments.expenses, false],
                  ["rowActualPayments", financial.movement.payments.total, true],
                ] as Array<[string, MethodTotals, boolean]>).map(([key, row, strong]) => (
                  <tr key={key} className={strong ? "border-t border-border-default font-semibold text-slate-900" : "text-slate-700"}>
                    <th scope="row" className="py-1.5 text-start font-medium">{t(`reports.${key}`)}</th>
                    <td className="py-1.5 text-end" dir="ltr">{formatCurrency(row.cash, currency)}</td>
                    <td className="py-1.5 text-end" dir="ltr">{formatCurrency(row.card, currency)}</td>
                    <td className="py-1.5 text-end" dir="ltr">{formatCurrency(row.bank, currency)}</td>
                    <td className="py-1.5 text-end" dir="ltr">{formatCurrency(row.other + row.unspecified, currency)}</td>
                    <td className="py-1.5 text-end" dir="ltr">{formatCurrency(row.total, currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-xl bg-surface-soft px-3 py-2">
              <div className="flex items-center justify-between text-sm">
                <span className="font-medium text-slate-700">{t("reports.netFinancialMovement")}</span>
                <span className="font-bold tabular-nums text-slate-900" dir="ltr">{formatCurrency(financial.movement.netFinancialMovement, currency)}</span>
              </div>
              <p className="mt-1 text-xs text-slate-500">{t("reports.netFinancialMovementHelper")}</p>
            </div>
            <div className="rounded-xl bg-surface-soft px-3 py-2">
              <div className="flex items-center justify-between text-sm">
                <span className="font-medium text-slate-700">{t("reports.netBankMovement")}</span>
                <span className="font-bold tabular-nums text-slate-900" dir="ltr">{formatCurrency(financial.movement.netBankMovement, currency)}</span>
              </div>
              <p className="mt-1 text-xs text-slate-500">{t("reports.netBankMovementHelper")}</p>
            </div>
          </div>
          <p className="mt-3 text-xs text-slate-500">
            {t("reports.customerReceivables")}: <span dir="ltr">{formatCurrency(financial.receivables.receivableAccrued, currency)}</span>
            {" · "}
            {t("reports.supplierPayablesAccrued")}: <span dir="ltr">{formatCurrency(financial.purchases.payableAccrued, currency)}</span>
          </p>
          <p className="mt-1 text-xs text-slate-500">{t("reports.creditPeriodNote")}</p>
        </ReportPanel>
      </section>

      <section>
        <ReportPanel title={t("reports.reconciliationTitle")}>
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between text-sm">
              <span className="font-medium text-slate-700">
                {t("reports.reconciliationExpectedCash")}
              </span>
              <span className="font-bold tabular-nums text-slate-900" dir="ltr">
                {formatCurrency(reconciliation.expectedDrawer, currency)}
              </span>
            </div>
            {drawerNegative && (
              <p role="alert" className="text-xs font-semibold text-warning">
                {t("reports.negativeDrawerWarning", { amount: formatCurrency(reconciliation.expectedDrawer, currency) })}
              </p>
            )}
            {reconciliation.issues.length === 0 ? (
              <p className="text-xs text-success">
                {t("reports.reconciliationNoIssues")}
              </p>
            ) : (
              <div className="rounded-xl bg-warning-soft/60 border border-warning/30 px-3 py-2">
                <p className="text-xs font-semibold text-warning mb-1">
                  {t("reports.reconciliationIssuesTitle")}
                </p>
                <ul className="space-y-1 text-xs text-slate-700">
                  {reconciliation.issues.map((issue) => (
                    <li key={issue.key} className="flex items-start gap-2">
                      <span aria-hidden className="mt-0.5 text-warning">•</span>
                      <span>
                        {issue.key === "drawer_records_without_shift"
                          ? t("reports.reconciliationMissingShift", { count: String(issue.count) })
                          : t("reports.reconciliationSplitMismatch", { count: String(issue.count) })}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </ReportPanel>
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <ReportPanel title={t("reports.paymentBreakdown")}>
          <div className="grid grid-cols-2 gap-3 text-sm">
            <StatCard
              filled
              tone="positive"
              label={t("common.cash")}
              value={formatCurrency(summary.byPayment.cash, currency)}
            />
            <StatCard
              filled
              tone="info"
              label={t("common.card")}
              value={formatCurrency(summary.byPayment.card, currency)}
            />
            {summary.byPayment.bank > 0 && (
              <StatCard
                filled
                tone="info"
                label={t("common.bank")}
                value={formatCurrency(summary.byPayment.bank, currency)}
              />
            )}
            {/* Mixed is a retired payment method — only shown if historical
                bills still carry a mixed total. */}
            {summary.byPayment.mixed > 0 && (
              <StatCard
                filled
                tone="neutral"
                label={t("common.mixed")}
                value={formatCurrency(summary.byPayment.mixed, currency)}
              />
            )}
            <StatCard
              filled
              tone="warning"
              label={t("common.credit")}
              value={formatCurrency(summary.byPayment.credit, currency)}
            />
          </div>
          <p className="mt-3 text-xs text-slate-500">
            {t("reports.adjustmentsNote")}: {t("common.voided")}{" "}
            {summary.voidedBills} · {t("common.returned")}{" "}
            {summary.returnedBills}
          </p>
        </ReportPanel>

        <ReportPanel title={t("reports.purchasePaymentBreakdown")}>
          <div className="grid grid-cols-2 gap-3 text-sm">
            <StatCard filled tone="warning" label={t("common.cash")} value={formatCurrency(purchaseSummary.cashPaidOut, currency)} />
            <StatCard filled tone="info" label={t("common.card")} value={formatCurrency(purchaseSummary.cardPaidOut, currency)} />
            <StatCard filled tone="neutral" label={t("common.credit")} value={formatCurrency(purchaseSummary.debtAccrued, currency)} />
            <StatCard filled tone="danger" label={t("reports.supplierPayments")} value={formatCurrency(purchaseSummary.supplierPayments, currency)} />
          </div>
        </ReportPanel>
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <ReportPanel
          title={t("reports.salesTrend")}
          description={t("reports.salesTrendDesc")}
        >
          <TrendBars rows={trendRows} currency={currency} />
        </ReportPanel>
      </section>



      <section className="grid gap-4 xl:grid-cols-3">
        <ReportPanel
          title={t("reports.categorySales")}
          description={t("reports.categorySalesDesc")}
        >
          <CategoryRows rows={categorySales} currency={currency} emptyText={t("reports.noProductSales")} showProfit={canViewProfit} />
        </ReportPanel>
        <ReportPanel
          title={t("reports.topCustomers")}
          description={t("reports.topCustomersDesc")}
        >
          <PartyRows rows={topCustomers} currency={currency} emptyText={t("reports.noCustomersInPeriod")} dueLabel={t("reports.creditDue")} />
        </ReportPanel>
        <ReportPanel
          title={t("reports.topSuppliers")}
          description={t("reports.topSuppliersDesc")}
        >
          <PartyRows rows={topSuppliers} currency={currency} emptyText={t("reports.noSuppliersInPeriod")} dueLabel={t("reports.amountDue")} />
        </ReportPanel>
      </section>

      <section className="grid gap-4 xl:grid-cols-3">
        <ReportPanel
          title={t("reports.topSellingProducts")}
          description={t("reports.topSellingProductsDesc")}
        >
          <ProductRows
            rows={topProducts}
            currency={currency}
            emptyText={t("reports.noProductSales")}
            showProfit={canViewProfit}
          />
        </ReportPanel>
        {canViewProfit && (
          <ReportPanel
            title={t("reports.highestProfitProducts")}
            description={t("reports.highestProfitProductsDesc")}
          >
            <ProductRows
              rows={highestProfitProducts}
              currency={currency}
              emptyText={t("reports.noProductSales")}
              showProfit={canViewProfit}
            />
          </ReportPanel>
        )}
        <ReportPanel
          title={t("reports.lowStockSoldProducts")}
          description={t("reports.lowStockSoldProductsDesc")}
        >
          <ProductRows
            rows={lowStockSoldProducts}
            currency={currency}
            emptyText={t("reports.noLowStockSold")}
            showProfit={canViewProfit}
          />
        </ReportPanel>
      </section>
    </PageShell>
  );
}

"use client";

import { useMemo, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import type { ColumnDef } from "@tanstack/react-table";
import { settingsRepo } from "@/lib/db/repositories";
import { listExpenses, recordExpense, reverseExpense } from "@/lib/services/expense-service";
import { signedExpenseAmount } from "@/lib/utils/expense-amount";
import { usePermissions } from "@/lib/hooks/use-permissions";
import type {
  Expense,
  ExpenseCategory,
  ExpensePaymentMethod,
} from "@/types/domain";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { MoneyInput } from "@/components/ui/money-input";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Modal } from "@/components/ui/modal";
import { StatCard } from "@/components/ui/stat-card";
import { EmptyState } from "@/components/ui/empty-state";
import { DataTable, useDataTableLabels } from "@/components/ui/data-table";
import { PageShell } from "@/components/ui/page-shell";
import { PageHeader } from "@/components/ui/page-header";
import { useToast } from "@/components/ui/toast";
import { useLocale } from "@/components/providers/locale-context";
import { formatCurrency, roundMoney } from "@/lib/utils/money";
import { downloadCSV } from "@/lib/utils/export-csv";
import { blurInputOnEnter } from "@/lib/utils/dismiss-on-enter";
import { formatDateTime, localDateKey, parseDateKeyLocal } from "@/lib/utils/date";
import { filterExpenseList, summarizeExpenseList } from "@/features/expenses/utils/expense-filters";
import { RecordSyncBadge } from "@/components/sync/record-sync-badge";
import { getServiceErrorMessage } from "@/lib/errors/get-error-message";
import { useShiftLabels } from "@/lib/hooks/use-shift-labels";

const CATEGORIES: ExpenseCategory[] = [
  "rent",
  "utilities",
  "internet",
  "salaries",
  "meals",
  "packaging",
  "delivery",
  "maintenance",
  "marketing",
  "transport",
  "cleaning",
  "office",
  "tax",
  "fees",
  "other",
];

const METHODS: ExpensePaymentMethod[] = ["cash", "card", "bank", "credit"];

function categoryKey(c: ExpenseCategory): string {
  return `expenses.cat${c.charAt(0).toUpperCase()}${c.slice(1)}`;
}

function methodKey(m: ExpensePaymentMethod): string {
  return `expenses.method${m.charAt(0).toUpperCase()}${m.slice(1)}`;
}

function currentMonthRange(): { from: Date; to: Date } {
  const now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth(), 1);
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return { from: first, to: last };
}

export function ExpensesWorkspace() {
  const { t } = useLocale();
  const tableLabels = useDataTableLabels();
  const { push } = useToast();
  const settings = useLiveQuery(() => settingsRepo.get(), []);

  const expenses = useLiveQuery(() => listExpenses({}), [], [] as Expense[]);
  const shiftLabel = useShiftLabels();
  const currency = settings?.currency ?? "ILS";

  const [open, setOpen] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState<"all" | ExpenseCategory>("all");
  const [methodFilter, setMethodFilter] = useState<"all" | ExpensePaymentMethod>("all");
  const [filterFrom, setFilterFrom] = useState("");
  const [filterTo, setFilterTo] = useState("");
  const [filterSearch, setFilterSearch] = useState("");
  const [category, setCategory] = useState<ExpenseCategory>("rent");
  const [paymentMethod, setPaymentMethod] =
    useState<ExpensePaymentMethod>("cash");
  const [amount, setAmount] = useState<number>(0);
  const [payee, setPayee] = useState("");
  const [note, setNote] = useState("");
  const [expenseDate, setExpenseDate] = useState(() => localDateKey());
  const [saving, setSaving] = useState(false);
  const { canVoid } = usePermissions();
  const [reverseTarget, setReverseTarget] = useState<Expense | null>(null);
  const [reverseReason, setReverseReason] = useState("");
  const [reversing, setReversing] = useState(false);

  const [beneficiaryFilter, setBeneficiaryFilter] = useState("");
  const filteredExpenses = useMemo(
    () =>
      filterExpenseList(expenses, {
        category: categoryFilter,
        method: methodFilter,
        from: filterFrom,
        to: filterTo,
        search: filterSearch,
        beneficiary: beneficiaryFilter || undefined,
      }),
    [expenses, categoryFilter, methodFilter, filterFrom, filterTo, filterSearch, beneficiaryFilter],
  );
  // Totals are computed over the whole filtered set, never the visible page.
  const filteredSummary = useMemo(() => summarizeExpenseList(filteredExpenses), [filteredExpenses]);

  // Originals that already have a reversal row (never edited, only flagged here).
  const reversedIds = useMemo(
    () => new Set(expenses.filter((e) => e.reversalOf).map((e) => e.reversalOf as string)),
    [expenses],
  );

  const { monthTotal, cashTotal, byCategory } = useMemo(() => {
    const { from, to } = currentMonthRange();
    const month = expenses.filter((e) => {
      const date = (parseDateKeyLocal(e.expenseDate) ?? new Date(e.createdAt)).getTime();
      return date >= from.getTime() && date < to.getTime();
    });
    const total = month.reduce((sum, e) => sum + signedExpenseAmount(e), 0);
    const cash = month
      .filter((e) => e.paymentMethod === "cash")
      .reduce((sum, e) => sum + signedExpenseAmount(e), 0);
    const by = new Map<ExpenseCategory, number>();
    for (const e of month)
      by.set(e.category, (by.get(e.category) ?? 0) + signedExpenseAmount(e));
    return {
      monthTotal: roundMoney(total),
      cashTotal: roundMoney(cash),
      byCategory: Array.from(by.entries()).sort((a, b) => b[1] - a[1]),
    };
  }, [expenses]);

  function resetForm() {
    setCategory("rent");
    setPaymentMethod("cash");
    setAmount(0);
    setPayee("");
    setNote("");
    setExpenseDate(localDateKey());
  }

  async function handleSave() {
    if (!Number.isFinite(amount) || amount <= 0) {
      push(t("common.invalidAmount"), "error");
      return;
    }
    setSaving(true);
    try {
      await recordExpense({
        category,
        amount,
        paymentMethod,
        payee: payee.trim() || undefined,
        note: note.trim() || undefined,
        expenseDate,
        cashierName: settings?.cashierName,
      });
      push(t("expenses.saved"));
      setOpen(false);
      resetForm();
    } catch (error) {
      push(getServiceErrorMessage(error, t, t("expenses.saveFailed")), "error");
    } finally {
      setSaving(false);
    }
  }

  async function handleReverse() {
    if (!reverseTarget) return;
    if (!reverseReason.trim()) {
      push(t("expenses.reverseReasonRequired"), "error");
      return;
    }
    setReversing(true);
    try {
      await reverseExpense({ expenseId: reverseTarget.id, reason: reverseReason });
      push(t("expenses.reversedToast"));
      setReverseTarget(null);
      setReverseReason("");
    } catch (error) {
      push(getServiceErrorMessage(error, t, t("expenses.reverseFailed")), "error");
    } finally {
      setReversing(false);
    }
  }

  function expenseStatus(row: Expense): string {
    if (row.reversalOf) return t("expenses.statusReversal");
    if (reversedIds.has(row.id)) return t("expenses.statusReversed");
    return t("expenses.statusActive");
  }

  function exportExpensesCsv() {
    const stamp = new Date().toISOString().slice(0, 10);
    downloadCSV(
      filteredExpenses,
      [
        { header: t("expenses.expenseDate"), value: (row) => row.expenseDate ?? row.createdAt },
        { header: t("expenses.colCategory"), value: (row) => t(categoryKey(row.category)) },
        { header: t("expenses.colPayee"), value: (row) => row.payee ?? "" },
        { header: t("expenses.note"), value: (row) => row.note ?? "" },
        { header: t("expenses.colAmount"), value: (row) => signedExpenseAmount(row) },
        { header: t("expenses.colStatus"), value: (row) => expenseStatus(row) },
        { header: t("expenses.reversalOfRef"), value: (row) => row.reversalOf ?? "" },
        { header: t("expenses.colMethod"), value: (row) => t(methodKey(row.paymentMethod)) },
        { header: t("expenses.colShift"), value: (row) => (row.shiftId ? shiftLabel(row.shiftId) : "") },
        { header: t("sync.status"), value: (row) => row.syncStatus ?? "synced" },
      ],
      `asas-expenses-${stamp}.csv`,
    );
  }

  const columns = useMemo<ColumnDef<Expense, unknown>[]>(
    () => [
      {
        accessorKey: "createdAt",
        header: t("expenses.colTime"),
        cell: ({ row }) => (
          <span className="whitespace-nowrap text-xs tabular-nums text-slate-600">
            {formatDateTime(row.original.createdAt)}
          </span>
        ),
      },
      {
        accessorKey: "category",
        header: t("expenses.colCategory"),
        cell: ({ row }) => (
          <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
            {t(categoryKey(row.original.category))}
          </span>
        ),
      },
      {
        accessorKey: "payee",
        header: t("expenses.colPayee"),
        cell: ({ row }) => (
          <span className="text-sm text-slate-700">
            {row.original.payee ?? "—"}
            {row.original.note && (
              <span className="block text-[10px] text-slate-500">
                {row.original.note}
              </span>
            )}
          </span>
        ),
      },
      {
        accessorKey: "amount",
        header: t("expenses.colAmount"),
        cell: ({ row }) => (
          <span className="font-semibold tabular-nums text-slate-800" dir="ltr">
            {formatCurrency(signedExpenseAmount(row.original), currency)}
          </span>
        ),
      },
      {
        accessorKey: "paymentMethod",
        header: t("expenses.colMethod"),
        cell: ({ row }) => (
          <span className="text-xs text-slate-600">
            {t(methodKey(row.original.paymentMethod))}
          </span>
        ),
      },
      {
        accessorKey: "shiftId",
        header: t("expenses.colShift"),
        cell: ({ row }) => (
          <span className="whitespace-nowrap text-xs text-slate-600">
            {shiftLabel(row.original.shiftId)}
          </span>
        ),
      },
      {
        id: "status",
        header: t("expenses.colStatus"),
        cell: ({ row }) => {
          const reversal = Boolean(row.original.reversalOf);
          const reversed = reversedIds.has(row.original.id);
          if (!reversal && !reversed) return null;
          return (
            <span className="inline-flex items-center rounded-full bg-warning-soft px-2 py-0.5 text-xs font-medium text-warning">
              {expenseStatus(row.original)}
            </span>
          );
        },
      },
      {
        accessorKey: "syncStatus",
        header: t("sync.status"),
        cell: ({ row }) => <RecordSyncBadge status={row.original.syncStatus} />,
      },
      {
        id: "actions",
        header: "",
        enableSorting: false,
        cell: ({ row }) =>
          canVoid && !row.original.reversalOf && !reversedIds.has(row.original.id) ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => setReverseTarget(row.original)}
            >
              {t("expenses.reverse")}
            </Button>
          ) : null,
      },
    ],
    [t, currency, canVoid, reversedIds, shiftLabel],
  );

  return (
    <PageShell>
      <PageHeader
        title={t("expenses.title")}
        description={t("expenses.subtitle")}
        actions={
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={exportExpensesCsv}
              disabled={filteredExpenses.length === 0}
            >
              {t("reports.exportCsv")}
            </Button>
            <Button type="button" onClick={() => setOpen(true)}>
              {t("expenses.addButton")}
            </Button>
          </>
        }
      />

      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard
          label={t("expenses.monthTotal")}
          value={formatCurrency(monthTotal, currency)}
        />
        <StatCard
          label={t("expenses.cashTotal")}
          value={formatCurrency(cashTotal, currency)}
          tone="warning"
        />
        <Card className="text-sm">
          <p className="text-xs font-medium text-slate-500 mb-2">
            {t("expenses.byCategory")}
          </p>
          {byCategory.length === 0 ? (
            <p className="text-xs text-slate-500">—</p>
          ) : (
            <ul className="space-y-1">
              {byCategory.slice(0, 5).map(([cat, total]) => (
                <li
                  key={cat}
                  className="flex items-center justify-between text-xs"
                >
                  <span className="text-slate-700">{t(categoryKey(cat))}</span>
                  <span
                    className="font-medium tabular-nums text-slate-800"
                    dir="ltr"
                  >
                    {formatCurrency(total, currency)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <label className="flex flex-col gap-1 text-xs font-medium text-slate-600">
            {t("expenses.filterCategory")}
            <SearchableSelect
              value={categoryFilter}
              onValueChange={(v) => setCategoryFilter((v ?? "all") as "all" | ExpenseCategory)}
              options={[
                { value: "all", label: t("expenses.allCategories") },
                ...CATEGORIES.map((c) => ({ value: c, label: t(categoryKey(c)) })),
              ]}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-slate-600">
            {t("expenses.filterMethod")}
            <SearchableSelect
              value={methodFilter}
              onValueChange={(v) => setMethodFilter((v ?? "all") as "all" | ExpensePaymentMethod)}
              options={[
                { value: "all", label: t("expenses.allMethods") },
                ...METHODS.map((m) => ({ value: m, label: t(methodKey(m)) })),
              ]}
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-slate-600">
            {t("expenses.fromDate")}
            <Input type="date" value={filterFrom} onChange={(e) => setFilterFrom(e.target.value)} dir="ltr" />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-slate-600">
            {t("expenses.toDate")}
            <Input type="date" value={filterTo} onChange={(e) => setFilterTo(e.target.value)} dir="ltr" />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-slate-600">
            {t("expenses.filterPayee")}
            <Input value={filterSearch} onChange={(e) => setFilterSearch(e.target.value)} />
          </label>
        </div>
        <div className="mt-3 flex justify-end">
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setCategoryFilter("all");
              setMethodFilter("all");
              setFilterFrom("");
              setFilterTo("");
              setFilterSearch("");
              setBeneficiaryFilter("");
            }}
          >
            {t("expenses.resetFilters")}
          </Button>
        </div>
      </Card>

      {expenses.length > 0 && (
        <Card className="text-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-xs font-medium text-slate-500">{t("expenses.filteredTotal")}</p>
            <p className="font-bold tabular-nums text-slate-900" dir="ltr">
              {formatCurrency(filteredSummary.total, currency)}
              <span className="ms-2 text-xs font-medium text-slate-500">
                {filteredSummary.count} {t("reports.entries")}
              </span>
            </p>
          </div>
          {beneficiaryFilter ? (
            <div className="mt-2 flex items-center justify-between gap-2 text-xs">
              <span className="text-slate-600">
                {t("expenses.beneficiaryActive")} <strong>{beneficiaryFilter}</strong>
              </span>
              <Button type="button" variant="ghost" onClick={() => setBeneficiaryFilter("")}>
                {t("expenses.clearBeneficiary")}
              </Button>
            </div>
          ) : null}
          {filteredSummary.byBeneficiary.length > 0 || filteredSummary.unassigned.count > 0 ? (
            <div className="mt-3">
              <p className="mb-1 text-xs font-medium text-slate-500">{t("expenses.byBeneficiary")}</p>
              <ul className="space-y-1">
                {filteredSummary.byBeneficiary.slice(0, 12).map((row) => (
                  <li key={row.key} className="flex items-center justify-between gap-3 text-xs">
                    <button
                      type="button"
                      className="truncate text-start font-medium text-brand hover:underline"
                      onClick={() => setBeneficiaryFilter(row.key)}
                    >
                      {row.name}
                    </button>
                    <span className="shrink-0 tabular-nums text-slate-800" dir="ltr">
                      {formatCurrency(row.total, currency)}
                      <span className="ms-2 text-slate-500">×{row.count}</span>
                    </span>
                  </li>
                ))}
                {filteredSummary.unassigned.count > 0 ? (
                  <li className="flex items-center justify-between gap-3 text-xs text-slate-500">
                    <span>{t("expenses.noBeneficiary")}</span>
                    <span className="tabular-nums" dir="ltr">
                      {formatCurrency(filteredSummary.unassigned.total, currency)}
                      <span className="ms-2">×{filteredSummary.unassigned.count}</span>
                    </span>
                  </li>
                ) : null}
              </ul>
            </div>
          ) : null}
        </Card>
      )}

      {expenses.length === 0 ? (
        <EmptyState
          title={t("expenses.empty")}
          description={t("expenses.emptyDesc")}
        />
      ) : (
        <DataTable
          columns={columns}
          data={filteredExpenses}
          labels={tableLabels}
          enableGlobalSearch={false}
        />
      )}

      <Modal
        open={open}
        onClose={() => (saving ? undefined : setOpen(false))}
        title={t("expenses.addButton")}
        footer={
          <>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setOpen(false)}
              disabled={saving}
            >
              {t("common.cancel")}
            </Button>
            <Button type="button" onClick={handleSave} disabled={saving}>
              {saving ? t("expenses.saving") : t("expenses.save")}
            </Button>
          </>
        }
      >
        <div className="space-y-3" onKeyDown={blurInputOnEnter}>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-slate-700">
              {t("expenses.category")}
            </span>
            <SearchableSelect
              value={category}
              onValueChange={(v) =>
                setCategory((v ?? "other") as ExpenseCategory)
              }
              options={CATEGORIES.map((c) => ({
                value: c,
                label: t(categoryKey(c)),
              }))}
            />
          </label>

          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-slate-700">
              {t("expenses.amount")}
            </span>
            <MoneyInput
              value={amount}
              onValueChange={setAmount}
              currency={currency}
              min={0}
            />
          </label>

          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-slate-700">
              {t("expenses.paymentMethod")}
            </span>
            <SearchableSelect
              value={paymentMethod}
              onValueChange={(v) =>
                setPaymentMethod((v ?? "cash") as ExpensePaymentMethod)
              }
              options={METHODS.map((m) => ({
                value: m,
                label: t(methodKey(m)),
              }))}
            />
          </label>

          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-slate-700">
              {t("expenses.payee")}
            </span>
            <Input value={payee} onChange={(e) => setPayee(e.target.value)} />
            <span className="text-xs text-slate-500">
              {t("expenses.payeeHelper")}
            </span>
          </label>

          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-slate-700">
              {t("expenses.note")}
            </span>
            <Input value={note} onChange={(e) => setNote(e.target.value)} />
          </label>

          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-slate-700">
              {t("expenses.expenseDate")}
            </span>
            <Input
              type="date"
              value={expenseDate}
              onChange={(e) => setExpenseDate(e.target.value)}
              dir="ltr"
            />
          </label>
        </div>
      </Modal>

      <Modal
        open={Boolean(reverseTarget)}
        onClose={() => (reversing ? undefined : setReverseTarget(null))}
        title={t("expenses.reverseTitle")}
        description={
          reverseTarget
            ? t("expenses.reverseDesc", {
                amount: formatCurrency(reverseTarget.amount, currency),
                payee: reverseTarget.payee || t(categoryKey(reverseTarget.category)),
              })
            : ""
        }
        footer={
          <>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setReverseTarget(null)}
              disabled={reversing}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              variant="danger"
              onClick={handleReverse}
              disabled={reversing || !reverseReason.trim()}
              loading={reversing}
            >
              {t("expenses.reverseConfirm")}
            </Button>
          </>
        }
      >
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-slate-700">{t("expenses.reverseReason")}</span>
          <Input
            value={reverseReason}
            onChange={(e) => setReverseReason(e.target.value)}
            placeholder={t("expenses.reverseReasonPlaceholder")}
          />
        </label>
      </Modal>
    </PageShell>
  );
}

"use client";

import { paymentLabelKey } from "@/lib/utils/payment-channel";
import { useMemo, useState } from "react";
import { getServiceErrorMessage } from "@/lib/errors/get-error-message";
import type { ColumnDef } from "@tanstack/react-table";
import { useLiveQuery } from "dexie-react-hooks";
import clsx from "clsx";
import { db } from "@/lib/db/schema";
import { settingsRepo } from "@/lib/db/repositories";
import { formatCurrency } from "@/lib/utils/money";
import { formatWeightOrCount, gramsToKg, kgToGrams } from "@/lib/utils/weight";
import { NumberField } from "@/components/ui/number-field";
import { formatDateTime } from "@/lib/utils/date";
import { EmptyState } from "@/components/ui/empty-state";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { QuantityStepper } from "@/components/pos/quantity-stepper";
import { Modal } from "@/components/ui/modal";
import { DataTable, useDataTableLabels } from "@/components/ui/data-table";
import { useToast } from "@/components/ui/toast";
import { useLocale } from "@/components/providers/locale-context";
import { usePermissions } from "@/lib/hooks/use-permissions";
import { returnBillItem, voidBill } from "@/lib/services/billing-service";
import {
  getBillNetProfit,
  getBillNetTotal,
} from "@/features/bills/utils/bill-summary";
import { ReceiptView } from "@/features/bills/components/receipt-view";
import type { BillItem } from "@/types/domain";

function DetailField({
  label,
  value,
  dir,
}: {
  label: string;
  value: string;
  dir?: string;
}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-medium text-slate-500 uppercase tracking-wide">
        {label}
      </span>
      <span className="text-sm font-semibold text-slate-800" dir={dir}>
        {value}
      </span>
    </div>
  );
}

function SummaryRow({
  label,
  value,
  highlight,
}: {
  label: string;
  value: string;
  highlight?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-2 border-b border-slate-100 last:border-0">
      <span
        className={`text-sm ${highlight ? "font-semibold text-slate-900" : "text-slate-500"}`}
      >
        {label}
      </span>
      <span
        className={`text-sm tabular-nums ${highlight ? "font-bold text-slate-900" : "font-medium text-slate-700"}`}
        dir="ltr"
      >
        {value}
      </span>
    </div>
  );
}

/**
 * Remaining quantity in BASE units (grams for weight, pieces otherwise) — the
 * unit returnBillItem expects and the inventory-accurate "can still return".
 */
function remainingBaseQuantity(item: BillItem) {
  if (item.saleType === "weight" || item.saleType === "multi_unit") {
    return Math.max(0, (item.baseQuantitySold ?? 0) - (item.baseQuantityReturned ?? 0));
  }
  return Math.max(0, item.quantitySold - (item.quantityReturned ?? 0));
}

export function BillDetails({ billId }: { billId: string }) {
  const { t } = useLocale();
  const tableLabels = useDataTableLabels();
  const toast = useToast();
  const { canVoid: permCanVoid, canReturn: permCanReturn, canViewProfit } = usePermissions();
  const bill = useLiveQuery(() => db.bills.get(billId), [billId]);
  const items = useLiveQuery(
    () => db.billItems.where("billId").equals(billId).toArray(),
    [billId],
  );
  const settings = useLiveQuery(() => settingsRepo.get(), []);
  const currency = settings?.currency ?? "ILS";
  const [voidOpen, setVoidOpen] = useState(false);
  const [voidReason, setVoidReason] = useState("");
  const [returnItem, setReturnItem] = useState<BillItem | null>(null);
  const [returnQuantity, setReturnQuantity] = useState<number>(1);
  const [returnReason, setReturnReason] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  const netTotal = useMemo(() => (bill ? getBillNetTotal(bill) : 0), [bill]);
  const netProfit = useMemo(() => (bill ? getBillNetProfit(bill) : 0), [bill]);

  if (bill === undefined || items === undefined) {
    return (
      <Card>
        <p className="text-sm text-slate-500">{t("bills.loadingBill")}</p>
      </Card>
    );
  }
  if (!bill) {
    return (
      <EmptyState
        title={t("bills.billNotFound")}
        description={t("bills.billNotFoundDesc")}
      />
    );
  }

  const billCanVoid = bill.status === "finalized";
  const billCanReturn = bill.status !== "voided";
  const returnIsWeight = returnItem?.saleType === "weight";
  const returnIsMulti = returnItem?.saleType === "multi_unit";
  const returnConversion = returnItem?.conversionToBaseAtSale ?? 1;
  // Remaining in base units (grams/pieces); the input shows kg for weight and
  // the sold-unit count (base ÷ conversion) for multi_unit.
  const selectedRemainingBase = returnItem ? remainingBaseQuantity(returnItem) : 0;
  const selectedRemainingInput = returnIsWeight
    ? gramsToKg(selectedRemainingBase)
    : returnIsMulti
      ? Math.floor(selectedRemainingBase / returnConversion)
      : selectedRemainingBase;

  const itemColumns: ColumnDef<BillItem, unknown>[] = [
    {
      accessorKey: "barcodeAtSale",
      header: t("bills.barcodeAtSale"),
      cell: ({ row }) => (
        <span className="font-mono text-xs tabular-nums text-slate-600">
          {row.original.barcodeAtSale}
        </span>
      ),
    },
    {
      accessorKey: "productNameAtSale",
      header: t("bills.productAtSale"),
      cell: ({ row }) => (
        <span className="font-medium text-slate-800">
          {row.original.productNameAtSale}
        </span>
      ),
    },
    { accessorKey: "categoryAtSale", header: t("bills.categoryAtSale") },
    {
      accessorKey: "quantitySold",
      header: t("billing.qty"),
      cell: ({ row }) => (
        <span className="tabular-nums text-slate-700">
          {formatWeightOrCount(
            row.original.saleType,
            row.original.baseQuantitySold,
            row.original.quantitySold,
          )}
          {row.original.saleType === "multi_unit" && row.original.saleUnitNameAtSale
            ? ` ${row.original.saleUnitNameAtSale}`
            : ""}
        </span>
      ),
    },
    {
      accessorKey: "quantityReturned",
      header: t("bills.returnedQty"),
      cell: ({ row }) => (
        <span className="tabular-nums text-slate-700">
          {formatWeightOrCount(
            row.original.saleType,
            row.original.baseQuantityReturned,
            row.original.quantityReturned ?? 0,
          )}
        </span>
      ),
    },
    {
      accessorKey: "unitBuyPriceAtSale",
      header: t("bills.buy"),
      cell: ({ row }) => (
        <span className="tabular-nums text-slate-600" dir="ltr">
          {formatCurrency(row.original.unitBuyPriceAtSale, currency)}
          {row.original.saleType === "weight" ? ` ${t("weight.perKgSuffix")}` : ""}
        </span>
      ),
    },
    {
      accessorKey: "unitSellPriceAtSale",
      header: t("bills.sell"),
      cell: ({ row }) => (
        <span className="tabular-nums text-slate-700" dir="ltr">
          {formatCurrency(row.original.unitSellPriceAtSale, currency)}
          {row.original.saleType === "weight" ? ` ${t("weight.perKgSuffix")}` : ""}
        </span>
      ),
    },
    {
      accessorKey: "lineSubtotal",
      header: t("bills.lineTotal"),
      cell: ({ row }) => (
        <span className="font-semibold tabular-nums text-slate-800" dir="ltr">
          {formatCurrency(row.original.lineSubtotal, currency)}
        </span>
      ),
    },
    ...(canViewProfit
      ? [
          {
            accessorKey: "lineProfit",
            header: t("bills.lineProfit"),
            cell: ({ row }: { row: { original: BillItem } }) => (
              <span className="font-medium tabular-nums text-success" dir="ltr">
                {formatCurrency(row.original.lineProfit, currency)}
              </span>
            ),
          } satisfies ColumnDef<BillItem, unknown>,
        ]
      : []),
    {
      id: "actions",
      header: t("bills.action"),
      enableSorting: false,
      cell: ({ row }) => {
        const item = row.original;
        const remainingBase = remainingBaseQuantity(item);
        return permCanReturn ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={!billCanReturn || remainingBase <= 0}
            onClick={() => {
              setReturnItem(item);
              // returnQuantity is in the input unit: kg for weight, sold-unit
              // count for multi_unit, pieces otherwise.
              setReturnQuantity(
                item.saleType === "weight"
                  ? gramsToKg(remainingBase)
                  : item.saleType === "multi_unit"
                    ? Math.floor(remainingBase / (item.conversionToBaseAtSale ?? 1))
                    : remainingBase,
              );
            }}
          >
            {t("bills.returnItem")}
          </Button>
        ) : null;
      },
    },
  ];

  async function handleVoid() {
    try {
      setIsSaving(true);
      await voidBill({ billId: bill!.id, reason: voidReason });
      setVoidOpen(false);
      setVoidReason("");
      toast.push(t("bills.billVoided"));
    } catch (err) {
      toast.push(
        getServiceErrorMessage(err, t, t("bills.voidFailed")),
        "error",
      );
    } finally {
      setIsSaving(false);
    }
  }

  async function handleReturn() {
    if (!returnItem) return;
    try {
      setIsSaving(true);
      await returnBillItem({
        billId: bill!.id,
        itemId: returnItem.id,
        // Service expects base units: grams for weight, base pieces for
        // multi_unit (sold-unit count × conversion); the input is kg /
        // sold-unit count respectively.
        quantity: returnIsWeight
          ? kgToGrams(returnQuantity)
          : returnIsMulti
            ? Math.round(returnQuantity * returnConversion)
            : returnQuantity,
        reason: returnReason,
      });
      setReturnItem(null);
      setReturnQuantity(1);
      setReturnReason("");
      toast.push(t("bills.itemReturned"));
    } catch (err) {
      toast.push(
        getServiceErrorMessage(err, t, t("bills.returnFailed")),
        "error",
      );
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <ReceiptView bill={bill} items={items} settings={settings} />

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900">
              {bill.billNumber}
            </h2>
            {(bill.voidReason || bill.lastReturnReason) && (
              <p className="mt-1 text-xs text-slate-500">
                {bill.voidReason
                  ? `${t("bills.voidReason")}: ${bill.voidReason}`
                  : `${t("bills.returnReason")}: ${bill.lastReturnReason}`}
              </p>
            )}
          </div>
          <span
            className={clsx(
              "inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold",
              bill.status === "finalized"
                ? "bg-success-soft text-success"
                : bill.status === "voided"
                  ? "bg-danger-soft text-danger"
                  : "bg-warning-soft text-warning",
            )}
          >
            {t(`common.${bill.status}` as Parameters<typeof t>[0])}
          </span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
          <DetailField
            label={t("bills.createdAt")}
            value={formatDateTime(bill.createdAt)}
          />
          <DetailField
            label={t("bills.customer")}
            value={bill.customerName || t("common.walkin")}
          />
          <DetailField
            label={t("bills.cashier")}
            value={bill.cashierName || "—"}
          />
          <DetailField
            label={t("bills.payment")}
            value={t(paymentLabelKey(bill) as Parameters<typeof t>[0])}
          />
          <DetailField
            label={t("bills.phone")}
            value={bill.customerPhone || "—"}
          />
          <DetailField
            label={t("bills.netTotal")}
            value={formatCurrency(netTotal, currency)}
            dir="ltr"
          />
        </div>
      </Card>

      {permCanVoid && (
        <Card>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-slate-900">
                {t("bills.actions")}
              </h3>
              <p className="mt-1 text-sm text-slate-500">
                {t("bills.actionsDesc")}
              </p>
            </div>
            <Button
              type="button"
              variant="danger"
              disabled={!billCanVoid}
              onClick={() => setVoidOpen(true)}
            >
              {t("bills.voidBill")}
            </Button>
          </div>
          {!billCanVoid && bill.status !== "voided" && (
            <p className="mt-3 text-xs text-warning bg-warning-soft border border-warning/30 rounded-xl px-3 py-2">
              {t("bills.voidOnlyFinalized")}
            </p>
          )}
        </Card>
      )}

      <DataTable
        columns={itemColumns}
        data={items}
        title={t("bills.items")}
        emptyTitle={t("common.noResults")}
        enableGlobalSearch={false}
        pageSize={10}
        labels={tableLabels}
      />

      <Card>
        <div className="max-w-xs ms-auto">
          <SummaryRow
            label={t("bills.subtotal")}
            value={formatCurrency(bill.subtotal, currency)}
          />
          <SummaryRow
            label={t("bills.discount")}
            value={formatCurrency(bill.discountAmount, currency)}
          />
          <SummaryRow
            label={t("bills.tax")}
            value={formatCurrency(bill.taxAmount, currency)}
          />
          <SummaryRow
            label={t("bills.total")}
            value={formatCurrency(bill.totalAmount, currency)}
            highlight
          />
          {(bill.returnedAmount ?? 0) > 0 && (
            <SummaryRow
              label={t("bills.returnedAmount")}
              value={`-${formatCurrency(bill.returnedAmount ?? 0, currency)}`}
            />
          )}
          <SummaryRow
            label={t("bills.netTotal")}
            value={formatCurrency(netTotal, currency)}
            highlight
          />
          <SummaryRow
            label={t("bills.paid")}
            value={formatCurrency(bill.paidAmount, currency)}
          />
          <SummaryRow
            label={t("bills.change")}
            value={formatCurrency(bill.changeAmount, currency)}
          />
          {canViewProfit && (
            <>
              <SummaryRow
                label={t("bills.totalProfit")}
                value={formatCurrency(bill.totalProfit, currency)}
              />
              {(bill.returnedProfit ?? 0) > 0 && (
                <SummaryRow
                  label={t("bills.returnedProfit")}
                  value={`-${formatCurrency(bill.returnedProfit ?? 0, currency)}`}
                />
              )}
              <SummaryRow
                label={t("bills.netProfit")}
                value={formatCurrency(netProfit, currency)}
                highlight
              />
            </>
          )}
        </div>
        {bill.notes && (
          <p className="mt-4 pt-4 border-t border-slate-100 text-sm text-slate-500 whitespace-pre-line">
            <span className="font-medium text-slate-700">
              {t("bills.notes")}:
            </span>{" "}
            {bill.notes}
          </p>
        )}
      </Card>

      <Modal
        open={voidOpen}
        title={t("bills.voidBill")}
        description={t("bills.voidBillDesc")}
        onClose={() => setVoidOpen(false)}
        footer={
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setVoidOpen(false)}
              disabled={isSaving}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              variant="danger"
              onClick={handleVoid}
              disabled={isSaving || !voidReason.trim()}
            >
              {t("bills.confirmVoid")}
            </Button>
          </>
        }
      >
        <label
          className="text-sm font-medium text-slate-700"
          htmlFor="void-reason"
        >
          {t("bills.voidReason")}
        </label>
        <textarea
          id="void-reason"
          value={voidReason}
          onChange={(event) => setVoidReason(event.target.value)}
          className="mt-2 w-full min-h-24 rounded-xl border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand"
          placeholder={t("bills.reasonPlaceholder")}
        />
      </Modal>

      <Modal
        open={Boolean(returnItem)}
        title={t("bills.returnItem")}
        description={
          returnItem
            ? `${returnItem.productNameAtSale} — ${t("bills.remainingQty")}: ${
                returnIsMulti
                  ? `${selectedRemainingInput} ${returnItem.saleUnitNameAtSale ?? ""}`.trim()
                  : formatWeightOrCount(
                      returnItem.saleType,
                      selectedRemainingBase,
                      selectedRemainingBase,
                    )
              }`
            : undefined
        }
        onClose={() => setReturnItem(null)}
        footer={
          <>
            <Button
              type="button"
              variant="secondary"
              onClick={() => setReturnItem(null)}
              disabled={isSaving}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              onClick={handleReturn}
              disabled={
                isSaving ||
                !returnReason.trim() ||
                returnQuantity <= 0 ||
                returnQuantity > selectedRemainingInput
              }
            >
              {t("bills.confirmReturn")}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div>
            <label
              className="text-sm font-medium text-slate-700"
              htmlFor="return-quantity"
            >
              {returnIsWeight ? t("weight.label") : t("bills.returnQuantity")}
            </label>
            {returnIsWeight ? (
              <div className="mt-2 flex items-center gap-2">
                <NumberField
                  value={returnQuantity}
                  onValueChange={setReturnQuantity}
                  precision="decimal"
                  min={0}
                  max={selectedRemainingInput}
                  fullWidth={false}
                  className="w-[140px]"
                />
                <span className="text-sm text-slate-500">{t("weight.kgUnit")}</span>
              </div>
            ) : (
              <div className="mt-2 flex items-center gap-2">
                <QuantityStepper
                  value={returnQuantity}
                  onChange={setReturnQuantity}
                  min={1}
                  max={selectedRemainingInput}
                />
                {returnIsMulti && returnItem?.saleUnitNameAtSale && (
                  <span className="text-sm text-slate-500">
                    {returnItem.saleUnitNameAtSale}
                  </span>
                )}
              </div>
            )}
          </div>
          <div>
            <label
              className="text-sm font-medium text-slate-700"
              htmlFor="return-reason"
            >
              {t("bills.returnReason")}
            </label>
            <textarea
              id="return-reason"
              value={returnReason}
              onChange={(event) => setReturnReason(event.target.value)}
              className="mt-2 w-full min-h-24 rounded-xl border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand"
              placeholder={t("bills.reasonPlaceholder")}
            />
          </div>
        </div>
      </Modal>
    </div>
  );
}

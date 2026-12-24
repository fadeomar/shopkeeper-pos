"use client";

import { paymentLabelKey } from "@/lib/utils/payment-channel";
import { useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useLocale } from "@/components/providers/locale-context";
import { useToast } from "@/components/ui/toast";
import { formatCurrency } from "@/lib/utils/money";
import { formatWeightOrCount } from "@/lib/utils/weight";
import { formatDateTime } from "@/lib/utils/date";
import { getBillNetTotal } from "@/features/bills/utils/bill-summary";
import { buildReceiptText } from "@/features/bills/utils/receipt-format";
import { normalizeBillSplit } from "@/lib/utils/bill-split";
import { billRefundSummary } from "@/lib/utils/bill-returns";
import type { Bill, BillItem, Settings } from "@/types/domain";

export function ReceiptView({
  bill,
  items,
  settings,
}: {
  bill: Bill;
  items: BillItem[];
  settings?: Settings;
}) {
  const { t } = useLocale();
  const { push } = useToast();
  const currency = settings?.currency ?? "ILS";
  const storeName = settings?.storeName || "Asas POS";
  const paymentLabel = t(paymentLabelKey(bill) as Parameters<typeof t>[0]);

  const billWithSplit = useMemo(() => normalizeBillSplit(bill) as Bill, [bill]);
  const refund = useMemo(
    () => ((bill.returnedAmount ?? 0) > 0 ? billRefundSummary(bill) : null),
    [bill],
  );
  const splitMethodCount =
    (billWithSplit.cashAmount > 0 ? 1 : 0) +
    (billWithSplit.cardAmount > 0 ? 1 : 0) +
    (billWithSplit.creditAmount > 0 ? 1 : 0);
  const showSplitSection = splitMethodCount > 1;

  const receiptText = useMemo(
    () =>
      buildReceiptText({
        bill,
        items,
        settings,
        labels: {
          receipt: t("bills.receipt"),
          billNumber: t("bills.billNumber"),
          dateTime: t("bills.dateTime"),
          cashier: t("bills.cashier"),
          customer: t("bills.customer"),
          payment: t("bills.payment"),
          subtotal: t("bills.subtotal"),
          discount: t("bills.discount"),
          tax: t("bills.tax"),
          total: t("bills.total"),
          returnedAmount: t("bills.returnedAmount"),
          netTotal: t("bills.netTotal"),
          status: t("bills.status"),
          billStatus: t(`common.${bill.status}` as Parameters<typeof t>[0]),
          paid: t("bills.paid"),
          change: t("bills.change"),
          cashLabel: t("common.cash"),
          // The non-cash leg is "Bank" for a bank-transfer bill, "Card" otherwise.
          cardLabel: t(bill.electronicChannel === "bank" ? "common.bank" : "common.card"),
          creditLabel: t("common.credit"),
          qty: t("billing.qty"),
          thankYou: t("bills.thankYou"),
          walkin: t("common.walkin"),
          paymentMethod: paymentLabel,
          paidAtSale: t("bills.paidAtSale"),
          refundedToCustomer: t("bills.refundedToCustomer"),
          debtReduced: t("bills.debtReduced"),
          netPaid: t("bills.netPaid"),
        },
      }),
    [bill, items, settings, t, paymentLabel],
  );

  async function handleShare() {
    try {
      if (navigator.share) {
        await navigator.share({
          title: `${t("bills.receipt")} ${bill.billNumber}`,
          text: receiptText,
        });
        return;
      }
      await navigator.clipboard.writeText(receiptText);
      push(t("bills.receiptCopied"));
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      push(t("bills.receiptShareFailed"), "error");
    }
  }

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4 no-print">
        <div>
          <h3 className="text-base font-bold text-slate-900">
            {t("bills.receipt")}
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            {t("bills.receiptDesc")}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => window.print()}
          >
            {t("bills.printReceipt")}
          </Button>
          <Button type="button" size="sm" onClick={handleShare}>
            {t("bills.shareReceipt")}
          </Button>
        </div>
      </div>

      <div
        id="receipt-print-area"
        className="mx-auto max-w-sm rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-sm print:shadow-none print:border-0"
      >
        <div className="text-center border-b border-dashed border-slate-300 pb-3 mb-3">
          <p className="text-lg font-black tracking-tight">{storeName}</p>
          <p className="text-xs uppercase tracking-[0.2em] text-slate-500">
            {t("bills.receipt")}
          </p>
        </div>

        <div className="space-y-1 text-xs text-slate-600 border-b border-dashed border-slate-300 pb-3 mb-3">
          <div className="flex justify-between gap-3">
            <span>{t("bills.billNumber")}</span>
            <strong className="text-slate-900">{bill.billNumber}</strong>
          </div>
          <div className="flex justify-between gap-3">
            <span>{t("bills.dateTime")}</span>
            <strong className="text-slate-900 text-end">
              {formatDateTime(bill.createdAt)}
            </strong>
          </div>
          <div className="flex justify-between gap-3">
            <span>{t("bills.cashier")}</span>
            <strong className="text-slate-900">
              {bill.cashierName || settings?.cashierName || "—"}
            </strong>
          </div>
          <div className="flex justify-between gap-3">
            <span>{t("bills.customer")}</span>
            <strong className="text-slate-900">
              {bill.customerName || t("common.walkin")}
            </strong>
          </div>
          <div className="flex justify-between gap-3">
            <span>{t("bills.payment")}</span>
            <strong className="text-slate-900">{paymentLabel}</strong>
          </div>
          <div className="flex justify-between gap-3">
            <span>{t("bills.status")}</span>
            <strong className="text-slate-900">
              {t(`common.${bill.status}` as Parameters<typeof t>[0])}
            </strong>
          </div>
        </div>

        <div className="space-y-2 border-b border-dashed border-slate-300 pb-3 mb-3">
          {items.map((item) => (
            <div key={item.id} className="text-xs">
              <div className="flex justify-between gap-3 font-semibold text-slate-900">
                <span>{item.productNameAtSale}</span>
                <span>{formatCurrency(item.lineSubtotal, currency)}</span>
              </div>
              <div className="mt-0.5 flex justify-between gap-3 text-slate-500">
                <span>{item.barcodeAtSale}</span>
                <span>
                  {formatWeightOrCount(item.saleType, item.baseQuantitySold, item.quantitySold)}
                  {item.saleType === "multi_unit" && item.saleUnitNameAtSale
                    ? ` ${item.saleUnitNameAtSale}`
                    : ""}{" "}
                  × {formatCurrency(item.unitSellPriceAtSale, currency)}
                  {item.saleType === "weight" ? ` ${t("weight.perKgSuffix")}` : ""}
                </span>
              </div>
            </div>
          ))}
        </div>

        <div className="space-y-1 text-sm">
          <div className="flex justify-between">
            <span>{t("bills.subtotal")}</span>
            <span>{formatCurrency(bill.subtotal, currency)}</span>
          </div>
          <div className="flex justify-between">
            <span>{t("bills.discount")}</span>
            <span>{formatCurrency(bill.discountAmount, currency)}</span>
          </div>
          <div className="flex justify-between">
            <span>{t("bills.tax")}</span>
            <span>{formatCurrency(bill.taxAmount, currency)}</span>
          </div>
          <div className="flex justify-between border-t border-slate-200 pt-2 mt-2 text-base font-black">
            <span>{t("bills.total")}</span>
            <span>{formatCurrency(bill.totalAmount, currency)}</span>
          </div>
          {(bill.returnedAmount ?? 0) > 0 && (
            <div className="flex justify-between text-slate-600">
              <span>{t("bills.returnedAmount")}</span>
              <span>-{formatCurrency(bill.returnedAmount ?? 0, currency)}</span>
            </div>
          )}
          {(bill.returnedAmount ?? 0) > 0 && (
            <div className="flex justify-between font-bold">
              <span>{t("bills.netTotal")}</span>
              <span>{formatCurrency(getBillNetTotal(bill), currency)}</span>
            </div>
          )}
          {showSplitSection && (
            <div className="mt-2 rounded-lg border border-dashed border-slate-300 px-2 py-1.5 text-xs text-slate-600 space-y-0.5">
              {billWithSplit.cashAmount > 0 && (
                <div className="flex justify-between">
                  <span>{t("common.cash")}</span>
                  <span className="tabular-nums">
                    {formatCurrency(billWithSplit.cashAmount, currency)}
                  </span>
                </div>
              )}
              {billWithSplit.cardAmount > 0 && (
                <div className="flex justify-between">
                  <span>{t("common.card")}</span>
                  <span className="tabular-nums">
                    {formatCurrency(billWithSplit.cardAmount, currency)}
                  </span>
                </div>
              )}
              {billWithSplit.creditAmount > 0 && (
                <div className="flex justify-between font-semibold text-danger">
                  <span>{t("common.credit")}</span>
                  <span className="tabular-nums">
                    {formatCurrency(billWithSplit.creditAmount, currency)}
                  </span>
                </div>
              )}
            </div>
          )}
          <div className="flex justify-between text-slate-600">
            <span>{refund ? t("bills.paidAtSale") : t("bills.paid")}</span>
            <span>{formatCurrency(bill.paidAmount, currency)}</span>
          </div>
          <div className="flex justify-between text-slate-600">
            <span>{t("bills.change")}</span>
            <span>{formatCurrency(bill.changeAmount, currency)}</span>
          </div>
          {refund && (
            <div className="mt-1 space-y-1 border-t border-dashed border-slate-300 pt-2">
              <div className="flex justify-between text-slate-600">
                <span>{t("bills.refundedToCustomer")}</span>
                <span>-{formatCurrency(refund.refunded, currency)}</span>
              </div>
              {refund.debtReduced > 0 && (
                <div className="flex justify-between text-slate-600">
                  <span>{t("bills.debtReduced")}</span>
                  <span>-{formatCurrency(refund.debtReduced, currency)}</span>
                </div>
              )}
              <div className="flex justify-between font-bold">
                <span>{t("bills.netPaid")}</span>
                <span>{formatCurrency(refund.netPaid, currency)}</span>
              </div>
            </div>
          )}
        </div>

        <p className="mt-5 text-center text-xs font-medium text-slate-500">
          {t("bills.thankYou")}
        </p>
      </div>
    </Card>
  );
}

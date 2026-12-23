"use client";

import { Button } from "@/components/ui/button";
import { useLocale } from "@/components/providers/locale-context";
import { formatCurrency } from "@/lib/utils/money";
import type { OpeningBalanceEntry } from "@/lib/utils/opening-balance";

interface OpeningBalanceSummaryProps {
  /** Translation namespace: both screens define the same opening-balance keys. */
  ns: "customers" | "suppliers";
  isSet: boolean;
  amount: number;
  asOfDate?: string;
  history: OpeningBalanceEntry[];
  needsReview?: boolean;
  currency: string;
  canEdit: boolean;
  onAdd: () => void;
  onCorrect: () => void;
}

/** Current opening balance, its correction history, and the add / correct action. */
export function OpeningBalanceSummary({
  ns,
  isSet,
  amount,
  asOfDate,
  history,
  needsReview,
  currency,
  canEdit,
  onAdd,
  onCorrect,
}: OpeningBalanceSummaryProps) {
  const { t } = useLocale();
  const key = (name: string) => `${ns}.${name}` as Parameters<typeof t>[0];

  if (!isSet) {
    return canEdit ? (
      <Button type="button" size="sm" variant="secondary" onClick={onAdd}>
        {t(key("openingBalanceAdd"))}
      </Button>
    ) : null;
  }

  return (
    <div className="space-y-2 rounded-xl border border-slate-100 bg-slate-50 px-3 py-2 text-sm text-slate-700">
      <div className="flex items-start justify-between gap-3">
        <p>
          <span className="font-semibold tabular-nums">
            {t(key("openingBalance"))}: {formatCurrency(amount, currency)}
          </span>
          <span className="block text-xs text-slate-500">
            {t(key("openingBalanceRecorded"), { date: asOfDate ?? "" })}
          </span>
        </p>
        {canEdit && (
          <Button type="button" size="sm" variant="secondary" onClick={onCorrect}>
            {t(key("openingBalanceCorrect"))}
          </Button>
        )}
      </div>
      {needsReview && (
        <p role="alert" className="rounded-lg border border-warning/30 bg-warning-soft px-2 py-1 text-xs text-warning">
          {t(key("openingBalanceNeedsReview"))}
        </p>
      )}
      {history.length > 1 && (
        <details className="text-xs text-slate-600">
          <summary className="cursor-pointer font-medium">
            {t(key("openingBalanceHistory"))}
          </summary>
          <ul className="mt-1 space-y-1">
            {[...history].reverse().map((entry) => (
              <li key={entry.id ?? `${entry.version}-${entry.recordedAt}`} className="tabular-nums">
                {t(key("openingBalanceVersion"), { n: String(entry.version) })}
                {entry.disputed ? ` (${t(key("openingBalanceDisputed"))})` : ""}
                {": "}
                {formatCurrency(entry.amount, currency)} ({entry.asOfDate})
                {entry.reason ? ` - ${entry.reason}` : ""}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

"use client";

import { useEffect, useState } from "react";
import { Modal } from "@/components/ui/modal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MoneyInput } from "@/components/ui/money-input";
import { useLocale } from "@/components/providers/locale-context";
import { localDateKey } from "@/lib/utils/date";

interface OpeningBalanceModalProps {
  open: boolean;
  title: string;
  description: string;
  amountLabel: string;
  asOfLabel: string;
  noteLabel: string;
  saveLabel: string;
  currency: string;
  onClose: () => void;
  /** Throws on failure; the caller shows the error toast. */
  onSave: (input: { amount: number; asOfDate: string; note: string }) => Promise<void>;
}

/**
 * Shared form for recording a customer/supplier opening balance. It owns only
 * the field state, so the customer and supplier screens stay in step.
 */
export function OpeningBalanceModal({
  open,
  title,
  description,
  amountLabel,
  asOfLabel,
  noteLabel,
  saveLabel,
  currency,
  onClose,
  onSave,
}: OpeningBalanceModalProps) {
  const { t } = useLocale();
  const [amount, setAmount] = useState(0);
  const [asOfDate, setAsOfDate] = useState(() => localDateKey());
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setAmount(0);
      setAsOfDate(localDateKey());
      setNote("");
    }
  }, [open]);

  const canSave = Number.isFinite(amount) && amount > 0 && Boolean(asOfDate);

  async function handleSave() {
    if (!canSave || saving) return;
    setSaving(true);
    try {
      await onSave({ amount, asOfDate, note });
    } catch {
      // The caller has already surfaced the error; keep the form open.
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={open}
      title={title}
      description={description}
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            {t("common.cancel")}
          </Button>
          <Button type="button" onClick={handleSave} disabled={!canSave} loading={saving}>
            {saveLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-slate-600 uppercase tracking-wide">
            {amountLabel}
          </span>
          <MoneyInput value={amount} onValueChange={setAmount} currency={currency} min={0} />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-slate-600 uppercase tracking-wide">
            {asOfLabel}
          </span>
          <Input
            type="date"
            value={asOfDate}
            max={localDateKey()}
            onChange={(event) => setAsOfDate(event.target.value)}
            dir="ltr"
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-slate-600 uppercase tracking-wide">
            {noteLabel}
          </span>
          <Input value={note} onChange={(event) => setNote(event.target.value)} />
        </label>
      </div>
    </Modal>
  );
}

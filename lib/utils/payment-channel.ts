import type { ElectronicChannel, PaymentMethod } from '@/types/domain';

/**
 * The payment selector offers four choices, but the stored model keeps three
 * payment methods: bank transfer is the non-cash ("card") leg with
 * electronicChannel === 'bank'. These helpers translate between the two.
 */
export type PaymentChoice = 'cash' | 'card' | 'bank' | 'credit';

export function toPaymentChoice(
  paymentMethod: PaymentMethod | string | undefined,
  channel: ElectronicChannel | undefined,
): PaymentChoice {
  if (paymentMethod === 'card') return channel === 'bank' ? 'bank' : 'card';
  if (paymentMethod === 'credit') return 'credit';
  return 'cash';
}

export function fromPaymentChoice(choice: PaymentChoice): {
  paymentMethod: 'cash' | 'card' | 'credit';
  electronicChannel: ElectronicChannel | undefined;
} {
  if (choice === 'bank') return { paymentMethod: 'card', electronicChannel: 'bank' };
  if (choice === 'card') return { paymentMethod: 'card', electronicChannel: 'card' };
  return { paymentMethod: choice, electronicChannel: undefined };
}

/** Channel of a stored record's non-cash leg. Absent (legacy) means card. */
export function channelOf(record: { electronicChannel?: ElectronicChannel }): ElectronicChannel {
  return record.electronicChannel === 'bank' ? 'bank' : 'card';
}

/**
 * Translation key for how a customer/supplier PAYMENT was made, for use as a
 * readable statement reference (instead of the internal id). Legacy payments
 * with no method were cash. Returns null for "other" (nothing meaningful to show).
 */
export function paymentMethodLabelKey(method: 'cash' | 'card' | 'bank' | 'other' | undefined): string | null {
  if (method === 'other') return null;
  if (method === 'card') return 'common.card';
  if (method === 'bank') return 'common.bank';
  return 'common.cash';
}

/** Translation key for how a stored bill/purchase was paid. */
export function paymentLabelKey(record: {
  paymentMethod: PaymentMethod | string;
  electronicChannel?: ElectronicChannel;
}): string {
  if (record.paymentMethod === 'card') return record.electronicChannel === 'bank' ? 'common.bank' : 'common.card';
  if (record.paymentMethod === 'credit') return 'common.credit';
  if (record.paymentMethod === 'mixed') return 'common.mixed';
  return 'common.cash';
}

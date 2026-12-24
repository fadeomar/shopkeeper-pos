import type { Expense } from '@/types/domain';

/**
 * Expenses are append-only. A correction is a SEPARATE reversal row
 * (`reversalOf` = the original expense id) that carries the NEGATIVE of the
 * original's amount, with the same method, category and beneficiary. Because
 * the amount is stored signed, every total that simply sums amounts (including
 * older app builds that know nothing about reversals) nets the original and
 * its reversal to zero exactly once, in the same report period (the reversal
 * copies the original's date) and, for cash, the drawer gets the money back once.
 */
export function signedExpenseAmount(expense: Pick<Expense, 'amount' | 'reversalOf'>): number {
  return Number(expense.amount) || 0;
}

/** +1 for an expense, -1 for a reversal, so a reversed expense counts as zero. */
export function expenseCountDelta(expense: Pick<Expense, 'reversalOf'>): number {
  return expense.reversalOf ? -1 : 1;
}

/** Number of effective expenses in a list (a reversed expense counts as none). */
export function effectiveExpenseCount(rows: Array<Pick<Expense, 'reversalOf'>>): number {
  return Math.max(0, rows.reduce((sum, row) => sum + expenseCountDelta(row), 0));
}

/** Deterministic id so two devices (or a double click) can only ever create one reversal. */
export function reversalIdFor(expenseId: string): string {
  return `${expenseId}_rev`;
}

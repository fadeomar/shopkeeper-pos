import type { Expense } from '@/types/domain';

/**
 * Expenses are append-only. A correction is a SEPARATE reversal row
 * (`reversalOf` = the original expense id) that carries the same positive
 * amount, method, category and beneficiary as the original. Every total treats
 * a reversal as a negative expense, so the original and its reversal net to
 * zero exactly once, in the same report period (the reversal copies the
 * original's date) and, for cash, the drawer gets the money back once.
 */
export function signedExpenseAmount(expense: Pick<Expense, 'amount' | 'reversalOf'>): number {
  const amount = Number(expense.amount) || 0;
  return expense.reversalOf ? -amount : amount;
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

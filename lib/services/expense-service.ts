import { db } from '@/lib/db/schema';
import { nowIso } from '@/lib/utils/date';
import { createId } from '@/lib/utils/id';
import { roundMoney } from '@/lib/utils/money';
import { AppError, AppErrorCode } from '@/lib/errors/app-error';
import { SETTINGS_ID } from '@/lib/db/repositories';
import { buildSyncQueueItem } from '@/lib/services/sync-queue-service';
import { logAudit } from '@/lib/services/audit-service';
import { assertPermission } from '@/lib/services/permission-service';
import { recordDateKey } from '@/lib/utils/date';
import { signedExpenseAmount, reversalIdFor } from '@/lib/utils/expense-amount';
import type { Expense, ExpenseCategory, ExpensePaymentMethod } from '@/types/domain';
import { assertSubscriptionCanWrite } from '@/lib/services/subscription-service';

export interface RecordExpenseInput {
  category: ExpenseCategory;
  amount: number;
  paymentMethod: ExpensePaymentMethod;
  payee?: string;
  note?: string;
  cashierName?: string;
  expenseDate?: string;
}

export async function recordExpense(input: RecordExpenseInput): Promise<Expense> {
  await assertSubscriptionCanWrite();
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new AppError(AppErrorCode.PAYMENT_AMOUNT_INVALID);
  }

  const now = nowIso();
  const [settings, activeShift] = await Promise.all([
    db.settings.get(SETTINGS_ID),
    db.shifts.where('status').equals('open').first(),
  ]);
  if (settings?.requireShift && input.paymentMethod === 'cash' && !activeShift) {
    throw new AppError(AppErrorCode.SHIFT_REQUIRED_FOR_CASH_ACTION);
  }

  const expense: Expense = {
    id: createId('exp'),
    category: input.category,
    amount: roundMoney(amount),
    paymentMethod: input.paymentMethod,
    payee: input.payee?.trim() || undefined,
    note: input.note?.trim() || undefined,
    cashierName: input.cashierName?.trim() || undefined,
    expenseDate: input.expenseDate || undefined,
    shiftId: activeShift?.id,
    createdAt: now,
    syncStatus: 'pending',
  };

  await db.transaction('rw', [db.expenses, db.syncQueue], async () => {
    await db.expenses.add(expense);
    await db.syncQueue.put(
      buildSyncQueueItem({
        entity: 'expense',
        entityId: expense.id,
        operation: 'create',
      }),
    );
  });

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('shopkeeper:sync-requested'));
  }

  void logAudit({
    category: 'expense',
    action: 'expense_create',
    entityId: expense.id,
    entityLabel: `${expense.category}${expense.payee ? ` — ${expense.payee}` : ''}`,
    summary: `${expense.amount} (${expense.paymentMethod})`,
    reason: expense.note,
    shiftId: expense.shiftId,
  });

  return expense;
}

export interface ExpenseFilters {
  category?: ExpenseCategory;
  paymentMethod?: ExpensePaymentMethod;
  shiftId?: string;
  from?: string;
  to?: string;
  search?: string;
}

/**
 * All matching expenses, newest first. There is NO default cap: totals, the
 * Reversed flags and reports must see every row. Screens paginate the result in
 * memory (the table pages 10-50 rows at a time); pass `limit` only for a preview.
 */
export async function listExpenses(filters: ExpenseFilters = {}, limit?: number): Promise<Expense[]> {
  let collection;
  if (filters.shiftId) {
    collection = db.expenses.where('shiftId').equals(filters.shiftId);
  } else if (filters.category) {
    collection = db.expenses.where('category').equals(filters.category);
  } else if (filters.paymentMethod) {
    collection = db.expenses.where('paymentMethod').equals(filters.paymentMethod);
  } else {
    collection = db.expenses.toCollection();
  }

  let rows = await collection.toArray();
  if (filters.category) rows = rows.filter((r) => r.category === filters.category);
  if (filters.paymentMethod) rows = rows.filter((r) => r.paymentMethod === filters.paymentMethod);
  if (filters.shiftId) rows = rows.filter((r) => r.shiftId === filters.shiftId);
  if (filters.from) rows = rows.filter((r) => r.createdAt >= filters.from!);
  if (filters.to) rows = rows.filter((r) => r.createdAt <= filters.to!);
  if (filters.search) {
    const q = filters.search.trim().toLowerCase();
    if (q) {
      rows = rows.filter((r) =>
        [r.payee, r.note, r.category].filter(Boolean).some((f) => String(f).toLowerCase().includes(q)),
      );
    }
  }
  rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return limit === undefined ? rows : rows.slice(0, limit);
}

/**
 * Sum of cash expenses belonging to a given shift — used by closeShift in
 * the expected-cash math. Card / bank / credit expenses don't touch the
 * drawer so they're excluded here.
 */
export async function getShiftCashExpensesTotal(shiftId: string): Promise<number> {
  if (!shiftId) return 0;
  const rows = await db.expenses.where('shiftId').equals(shiftId).toArray();
  return roundMoney(
    rows
      .filter((r) => r.paymentMethod === 'cash')
      .reduce((sum, r) => sum + signedExpenseAmount(r), 0),
  );
}

export interface ReverseExpenseInput {
  expenseId: string;
  /** Required: why the expense is being cancelled. Stored on the reversal and in the audit log. */
  reason: string;
}

/**
 * Cancel an expense by appending a reversal row. The original is never edited
 * or deleted. The reversal copies the original's amount, method, category,
 * beneficiary and report date, so reports net the pair to zero in the same
 * period exactly once. A cash reversal puts the money back into the drawer the
 * original came out of: the same shift when it is still open, no shift when the
 * original had none (it never touched a drawer), and otherwise the CURRENT open
 * shift (never a closed one). To correct a wrong amount,
 * reverse it and record the right expense.
 *
 * Idempotent: the reversal id is derived from the original, so a double click
 * or a second device cannot create a second reversal.
 */
export async function reverseExpense(input: ReverseExpenseInput): Promise<Expense> {
  await assertSubscriptionCanWrite();
  await assertPermission('canVoid');
  const reason = input.reason?.trim();
  if (!reason) throw new AppError(AppErrorCode.EXPENSE_REVERSAL_REASON_REQUIRED);

  const [settings, activeShift] = await Promise.all([
    db.settings.get(SETTINGS_ID),
    db.shifts.where('status').equals('open').first(),
  ]);

  const reversal = await db.transaction('rw', [db.expenses, db.shifts, db.syncQueue], async () => {
    const original = await db.expenses.get(input.expenseId);
    if (!original || original.reversalOf) {
      throw new AppError(AppErrorCode.EXPENSE_NOT_REVERSIBLE);
    }
    if (await db.expenses.get(reversalIdFor(original.id))) {
      throw new AppError(AppErrorCode.EXPENSE_ALREADY_REVERSED);
    }
    // Where the money goes back: the original's shift if still open; nowhere if
    // the original never touched a drawer; else today's open shift.
    const originalShift = original.shiftId ? await db.shifts.get(original.shiftId) : undefined;
    const reversalShiftId = !original.shiftId
      ? undefined
      : originalShift?.status === 'open'
        ? originalShift.id
        : activeShift?.id;
    if (
      settings?.requireShift &&
      original.paymentMethod === 'cash' &&
      original.shiftId &&
      !reversalShiftId
    ) {
      throw new AppError(AppErrorCode.SHIFT_REQUIRED_FOR_CASH_ACTION);
    }

    const row: Expense = {
      id: reversalIdFor(original.id),
      category: original.category,
      // Stored negative so any total that sums amounts nets the pair, even in older builds.
      amount: -original.amount,
      paymentMethod: original.paymentMethod,
      payee: original.payee,
      note: reason,
      cashierName: original.cashierName,
      // Same report day as the original so the pair always nets in one period.
      expenseDate: original.expenseDate || recordDateKey(original.createdAt),
      reversalOf: original.id,
      shiftId: reversalShiftId,
      createdAt: nowIso(),
      syncStatus: 'pending',
    };
    await db.expenses.add(row);
    await db.syncQueue.put(
      buildSyncQueueItem({ entity: 'expense', entityId: row.id, operation: 'create' }),
    );
    return row;
  });

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('shopkeeper:sync-requested'));
  }

  void logAudit({
    category: 'expense',
    action: 'expense_reverse',
    entityId: reversal.reversalOf,
    entityLabel: `${reversal.category}${reversal.payee ? ` — ${reversal.payee}` : ''}`,
    summary: `${-reversal.amount} (${reversal.paymentMethod}) reversal ${reversal.id}`,
    reason,
    shiftId: reversal.shiftId,
  });

  return reversal;
}

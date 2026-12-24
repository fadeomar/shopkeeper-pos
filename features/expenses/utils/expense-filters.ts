import { signedExpenseAmount, expenseCountDelta } from '@/lib/utils/expense-amount';
import type { Expense, ExpenseCategory, ExpensePaymentMethod } from '@/types/domain';
import { recordDateKey } from '@/lib/utils/date';
import { roundMoney } from '@/lib/utils/money';

export interface ExpenseListFilters {
  category: 'all' | ExpenseCategory;
  method: 'all' | ExpensePaymentMethod;
  /** Local date keys (YYYY-MM-DD), inclusive. Empty string = open ended. */
  from: string;
  to: string;
  /** Matches beneficiary (payee), note or category text. */
  search: string;
  /** Exact beneficiary (normalised) selected from a summary row. */
  beneficiary?: string;
}

/** Whitespace-collapsed, case-folded key. Never merges different spellings beyond that. */
export function normalizeBeneficiary(value: string | undefined): string {
  return (value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
}

export function filterExpenseList(rows: Expense[], filters: ExpenseListFilters): Expense[] {
  const q = normalizeBeneficiary(filters.search);
  return rows.filter((e) => {
    const date = e.expenseDate || recordDateKey(e.createdAt);
    if (filters.from && date < filters.from) return false;
    if (filters.to && date > filters.to) return false;
    if (filters.category !== 'all' && e.category !== filters.category) return false;
    if (filters.method !== 'all' && e.paymentMethod !== filters.method) return false;
    if (filters.beneficiary && normalizeBeneficiary(e.payee) !== filters.beneficiary) return false;
    if (q) {
      const haystack = normalizeBeneficiary([e.payee, e.note, e.category].filter(Boolean).join(' '));
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}

export interface BeneficiaryTotal {
  key: string;
  name: string;
  count: number;
  total: number;
}

export interface ExpenseListSummary {
  total: number;
  count: number;
  byBeneficiary: BeneficiaryTotal[];
  /** Total of rows with no beneficiary recorded (kept visible, never dropped). */
  unassigned: { count: number; total: number };
}

/** Totals over the WHOLE filtered set, so pagination never changes them. */
export function summarizeExpenseList(rows: Expense[]): ExpenseListSummary {
  const map = new Map<string, BeneficiaryTotal>();
  let total = 0;
  const unassigned = { count: 0, total: 0 };
  for (const e of rows) {
    const amount = signedExpenseAmount(e);
    const delta = expenseCountDelta(e);
    total += amount;
    const key = normalizeBeneficiary(e.payee);
    if (!key) {
      unassigned.count += delta;
      unassigned.total = roundMoney(unassigned.total + amount);
      continue;
    }
    const row = map.get(key) ?? { key, name: (e.payee ?? '').trim().replace(/\s+/g, ' '), count: 0, total: 0 };
    row.count += delta;
    row.total = roundMoney(row.total + amount);
    map.set(key, row);
  }
  return {
    total: roundMoney(total),
    count: Math.max(0, rows.reduce((n, e) => n + expenseCountDelta(e), 0)),
    byBeneficiary: Array.from(map.values())
      .filter((row) => row.count > 0 || Math.abs(row.total) > 0.005)
      .sort((a, b) => b.total - a.total),
    unassigned,
  };
}

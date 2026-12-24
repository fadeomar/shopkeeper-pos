import { describe, expect, it } from 'vitest';
import { filterExpenseList, summarizeExpenseList, type ExpenseListFilters } from '@/features/expenses/utils/expense-filters';
import type { Expense } from '@/types/domain';

const all: ExpenseListFilters = { category: 'all', method: 'all', from: '', to: '', search: '' };
const e = (id: string, payee: string | undefined, amount: number, date: string, paymentMethod: Expense['paymentMethod'] = 'cash'): Expense => ({
  id, category: 'salaries', amount, paymentMethod, payee, expenseDate: date, createdAt: `${date}T08:00:00.000Z`,
});
// Sat 12 Dec, Sun 13, Mon 14 (2026)
const rows = [
  e('1', 'Mohammed', 50, '2026-12-12'),
  e('2', 'Mohammed', 70, '2026-12-13', 'bank'),
  e('3', ' mohammed ', 50, '2026-12-14'),
  e('4', 'Ahmed', 100, '2026-12-14'),
  e('5', undefined, 15, '2026-12-14'),
  e('6', 'محمد', 40, '2026-12-14'),
];

describe('expense beneficiary filtering and totals (EXP-002)', () => {
  it('T46/T47 weekly worker totals: Mohammed 170, Ahmed 100, all named 270 (+ others kept separate)', () => {
    const week = filterExpenseList(rows, { ...all, from: '2026-12-12', to: '2026-12-14' });
    const s = summarizeExpenseList(week);
    expect(s.byBeneficiary.find((b) => b.key === 'mohammed')).toMatchObject({ total: 170, count: 3 });
    expect(s.byBeneficiary.find((b) => b.key === 'ahmed')).toMatchObject({ total: 100, count: 1 });
    expect(s.unassigned).toEqual({ count: 1, total: 15 });
    // an Arabic spelling is a different beneficiary: never auto-merged
    expect(s.byBeneficiary.find((b) => b.key === 'محمد')?.total).toBe(40);
  });

  it('searches by beneficiary name (case, spacing and Arabic)', () => {
    expect(filterExpenseList(rows, { ...all, search: 'MOHAMMED' })).toHaveLength(3);
    expect(filterExpenseList(rows, { ...all, search: 'محمد' })).toHaveLength(1);
    expect(filterExpenseList(rows, { ...all, search: 'moh' })).toHaveLength(3);
  });

  it('T48 beneficiary + payment method filters combine and totals follow', () => {
    const f = filterExpenseList(rows, { ...all, search: 'mohammed', method: 'bank' });
    expect(summarizeExpenseList(f)).toMatchObject({ total: 70, count: 1 });
  });

  it('T50 date range is inclusive on both local days', () => {
    expect(filterExpenseList(rows, { ...all, from: '2026-12-13', to: '2026-12-13' }).map((r) => r.id)).toEqual(['2']);
  });

  it('T49 totals cover the whole filtered set regardless of page size', () => {
    const many = Array.from({ length: 120 }, (_, i) => e(`m${i}`, 'Mohammed', 1, '2026-12-12'));
    expect(summarizeExpenseList(filterExpenseList(many, all)).total).toBe(120);
  });
});

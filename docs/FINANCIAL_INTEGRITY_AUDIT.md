# Financial integrity audit: status report (DRAFT, not ready to merge)

Branch: `fix/financial-integrity-inventory-customer-workflows`
Baseline: `origin/main` at `3b26462` (merge of PR #35). Nothing here is deployed or approved.

This report records only what was actually done or checked. Items marked "Not started" or "Not audited" have had no work.

## Done in this branch

### FIN-001 / FIN-006: expense date handling (partial fix, root cause not fully proven)

**Confirmed defect.** `Expense.expenseDate` is a date-only key (`2026-12-21`). Report filters parsed it with
`new Date("2026-12-21")`, which is UTC midnight, while report ranges use local midnight. On any device west of UTC the
expense falls on the previous local day, so it is missing from "today". The same UTC parsing existed in:
custom date ranges (`getReportRange`), the Z-report custom range, purchase history custom range, the expenses page
month totals, and the expenses page date filter (`createdAt.slice(0, 10)` is a UTC date).

**Fix.** `parseDateKeyLocal` and `recordDateKey` in `lib/utils/date.ts` treat date-only keys as the local calendar day.
Used by `report-summary.ts`, `z-report.tsx`, `purchase-history.tsx` and `expenses-workspace.tsx`.

**Regression test.** `tests/unit/features/expense-reporting-date.test.ts` runs under UTC, Asia/Gaza, America/New_York and
Pacific/Auckland (the shared test setup pins `TZ=UTC`, which hid this bug). It failed for America/New_York before the fix.

**Limitation to be clear about.** The test passes in Asia/Gaza both before and after the change. The 21 December
report therefore may have a different or additional cause (for example the device timezone, a different report view, or
a sync issue). It has not been reproduced. Reproducing it needs the customer's device timezone and a copy of their report
view. This is still open.

## Verified without changes
- Expenses are stored with `shiftId`, sync to Firestore (`syncExpensesToCloud`) and are pulled back append-only.
- Cash expenses reduce expected drawer cash via the shared `buildCashDrawerReconciliation` (no extra CashMovement row,
  so no double count). Existing integration test: `expense-cash-movement.integration.test.ts`.
- `summarizeProductSales` already uses FIFO cost allocations (net of returns) and allocates bill discount and tax per line.

## Findings that are NOT yet addressed
- **FIN-003 bank transfer sales:** `PaymentMethod` for bills is `cash | card | mixed | credit`. There is no bank-transfer
  method for sales, customer payments or supplier payments (expenses have `bank`). Adding one is a data-model and
  migration change that touches billing, reports, reconciliation and sync. It needs a product decision and a migration plan
  before implementation. Not started.
- **EXP-002 beneficiaries:** the beneficiary is the free-text `payee` field. It is searchable on the expenses page but there
  is no per-beneficiary aggregate, and no suggestions. Not started.
- **EXP-003 categories:** no staff-meals category exists. Not started.
- **FIN-002 reporting metrics and labels, REP-001, UX-002, UX-003:** the reports page already shows gross profit, expenses
  and net profit after expenses, but gross sales / discounts / returns / net sales groupings, receipts and payments, and
  the Arabic and English terminology have not been audited or changed.
- **FIN-004 / FIN-005 supplier and customer balances, PUR-001, INV-001, INV-002, ONB-001, FIN-007:** not audited.
- **Test matrix T01-T70:** only the date-boundary cases for expenses are covered by new tests. The rest are not written.
- **E2E, Firebase emulator rules tests, build, manual QA scenarios A-H:** not run.

## Verification actually run
| Command | Result |
|---|---|
| `npm run typecheck` | passed |
| `npm test` (unit, integration, components) | passed: 216 + 152 + 55 tests |
| `npm run verify` (typecheck, rules smoke check, accounting smoke check) | passed |
| `npm run build`, `npm run test:e2e`, `npm run test:rules` | not run |

## Deployment and rollback
No schema change, no migration and no Firestore rules change. Rollback is a plain revert of this branch.

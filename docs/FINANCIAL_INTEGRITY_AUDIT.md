# Financial integrity audit: status report (DRAFT, not ready to merge)

Branch: `fix/financial-integrity-inventory-customer-workflows` (Draft PR 36)
Baseline: `origin/main` at `3b26462` (merge of PR #35). Nothing here is deployed, approved or merged.

Only what was actually done or checked is recorded. "Not done" means no work was done.
The handoff files named in the brief (START-HERE.md, PROJECT-HANDOFF.md, CURRENT-STATE-AND-NEXT-STEPS.md,
ASSET-MANIFEST.md) do not exist in this repository, so none were updated.

## FIN-001: expenses missing from the 21 December report - NOT reproduced, NOT confirmed resolved

What was tested, all passing:
- Replayed the scenario through the real services (fake-indexeddb) with `TZ=Asia/Gaza`: shift open, two cash expenses
  (50 Internet, 30 lunch) at 18:40 and 19:08, report pipeline for today, last 7 days, this month and a custom day,
  expected-cash reconciliation, reload persistence, no duplicate sync-queue rows
  (`tests/integration/services/fin001-gaza-expense-report.integration.test.ts`). Result: 2 expenses, total 80, net profit
  129 - 80 = 49, expected cash reduced by 80 once.
- Expense reporting has existed since June 2026; the report pages read the same local table the expenses list reads.
- Pulling an expense from the cloud repeatedly never duplicates it and keeps its original date.

What was found and fixed (a real defect, but not shown to be the Gaza cause): a date-only `expenseDate`
(`2026-12-21`) was parsed as UTC midnight while report ranges use local midnight, so for devices west of UTC the expense
landed on the previous day (failing test under America/New_York). Fixed in reports, Z-report, purchase history and the
expenses page via `parseDateKeyLocal` / `recordDateKey`.

Still open: the customer's device timezone and the exact report screen are unknown. Remaining plausible causes that the
code cannot rule out: the report was viewed on a second device that had not yet pulled the expenses, or an older deployed
build. To close this, check on the shop device: browser/OS timezone, whether the expenses show "synced", and which report
screen was open.

## Implemented

| Area | What changed |
|---|---|
| Bank transfer (FIN-003) | Optional `electronicChannel: 'card' \| 'bank'` on Bill and Purchase refines the existing non-cash leg. Absent means card, so old records and old app versions are unchanged. No migration, no Dexie version bump, no invented history. POS and purchase selectors offer Bank transfer; the up-front part of a credit invoice can be paid by bank transfer. |
| Report formulas (FIN-002, REP-001) | `features/reports/utils/financial-summary.ts`: net sales, COGS (historical FIFO), gross profit, operating expenses, net operating profit, purchase value, payables, receivables, receipts and payments by method, net financial movement, net bank movement. Daily breakdown. Reports page shows them with English and Arabic labels. |
| Cash vs bank (FIN-003) | Existing reconciliation already excluded non-cash payments; confirmed by tests. Unspecified payment methods are reported as "not recorded", never as cash. Credit expenses are not an actual payment. |
| Supplier payments (FIN-004) | Scenario 1000 / 500 bank / 200 / 300 gives 500, 300, 0 outstanding, each payment counted once, never an expense. Supplier ledger already existed; verified. |
| Customer receivables (FIN-005) | Credit sale then bank collection: receivable drops, net sales unchanged. Verified. |
| Periods (FIN-006) | Added Yesterday and Last month; boundary tests across UTC, Gaza, New York; cross-year; custom range. |
| Purchase supplier (PUR-001) | Quick-add product modal no longer has a second editable supplier field. Name-only purchases created a new supplier record every time; now an exact (case and space folded) unique name match is reused. No fuzzy merging. |
| Inventory search (INV-002) | Root cause: the product column searched the raw `productId`, and only 75 movements were loaded. Now searches the whole history by product name (English and Arabic), barcode, invoice number, purchase number and supplier, with type and date filters. |
| Product analytics (INV-001) | Product lookup on the inventory page: current stock (live) separate from period sold, returned, net, purchased, net sales, COGS, profit. Voids excluded. |
| Beneficiaries (EXP-002) | Totals and per-beneficiary totals over the whole filtered set, click a name to filter, never auto-merged. Staff-meals category added (EXP-003). |
| Sync safety (T57/58) | Repeated pulls do not duplicate expenses and keep the original reporting date. |

- **ONB-001 opening balances (customer debt and supplier payable): implemented, smallest version.** Optional
  `openingBalance`, `openingBalanceDate`, `openingBalanceNote` and `openingBalanceRecordedAt` fields on Customer and
  Supplier (no Dexie version bump, no migration; absent means none, so old records and old app versions are unaffected,
  and the generic Firestore rules already cover the fields). Set once through `setCustomerOpeningBalance` /
  `setSupplierOpeningBalance` (needs `canEditCost`, audited as `opening_balance`, one sync job each). It raises
  balance due / owed only and is not a sale or purchase, so it never touches sales, profit, cash, stock or the daily
  reports. It appears as a dated debit in the statements. **Deferred:** correcting a wrong opening balance (needs a
  documented adjustment event; today a second attempt is rejected), opening balances in the Z-report and period
  receivable/payable lines (those stay period-based by design), and a stale second device could overwrite the field
  until it syncs (whole-record merge, same as other customer edits). Tests: `opening-balance.integration.test.ts` (6)
  and an E2E for the customer flow. The supplier screen shares the same modal and has not been exercised in a browser.
  and tests. Left unresolved on purpose.
- **EXP-003 correction workflow:** expenses have no edit or reversal operation; a wrong expense cannot be corrected except
  by adding another. Not audited or built (needs a reversal event design).
- **Customer matching by name** has the same name-only duplication risk as suppliers did; not changed.
- **FIN-007 / T59 migration:** no schema change was made, so no migration exists or was tested.
- **Z-report** still uses its own totals; it was not switched to the new summary.
- **Bills list and receipts** still label a bank-transfer bill as "Card"; the stored data is correct.
- **Worker payment classification** beyond the existing Salaries category and the new Staff meals category.
- **Charts / UX-006**, mobile and RTL visual QA (UX-007), and the T61-T70 UI scenarios were not run in a browser.
- Manual QA scenarios A-H were not run.

## Verification actually run
| Command | Result |
|---|---|
| `npm run typecheck` | passed |
| `npm test` | passed: 244 unit, 167 integration, 56 component |
| `npm run verify` | passed (typecheck, rules smoke check, accounting smoke check) |
| `npm run build` | passed |
| `npm run test:e2e -- --project=desktop-chrome` | 19 passed, 0 failed, 3 skipped on the final run (installed Chrome; one login-page timeout seen once under parallel load passed on rerun). Three earlier failures predated this branch. Cash-sale and price-edit were a real POS bug: finalising the last open invoice showed "No open invoices" and never rendered the receipt panel, so the bill link and "New sale" were lost. Fixed in `pos-screen.tsx`. Product-edit used a `getByLabel` locator that no longer matched, so it now uses the textbox role with the same name (same assertions). Mobile project not run. |
| `npm run test:rules` | NOT RUN: Java is not installed. `firestore.rules` was not changed. |

## Deployment and rollback
No schema version change, no migration, no Firestore rules change. Rollback is a revert of the branch. Old app
versions that read a bank-transfer record treat it as card.

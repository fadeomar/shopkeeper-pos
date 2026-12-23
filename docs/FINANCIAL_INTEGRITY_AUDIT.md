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
| Expense reversal (EXP-003) | Append-only reversal row (`reversalOf`), required reason, `canVoid` permission, deterministic id (`<id>_rev`, so a double click or second device cannot add a second one). The original is never changed. The reversal copies the original's amount, method, beneficiary and report day, so every total (reports, daily breakdown, beneficiary totals, drawer maths, reconciliation, counts) nets the pair to zero once, in the same period. Cash goes back to the drawer it came out of: the same shift if still open, no shift if the original never touched a drawer, otherwise the current open shift. To change an amount, reverse and re-enter. |
| Payment labels (FIN-003) | Receipts, bills list (new Bank filter and Bank total), bill detail and purchase detail show "Bank" for a bank-transfer record. A legacy card record is never shown as bank. |
| Opening balances (ONB-001) | Customer debt and supplier payable. Optional fields on Customer/Supplier, no Dexie bump, no migration, generic Firestore rules already cover them. First entry through `setCustomerOpeningBalance` / `setSupplierOpeningBalance`; any later change is a reasoned correction (`correct...OpeningBalance`) appended to an immutable history with a version number. Needs `canEditCost`, audited as `opening_balance`, one sync job each. Raises or lowers the balance only: never a sale or purchase, so no effect on sales, profit, cash, stock or daily reports. Shown as a dated debit in statements. |
| Stale-device guard | Opening-balance group is merged by version (higher wins). On push the cloud copy is read first (one collection read when several records are pushed) and the local row is brought up to date if the cloud is ahead; on pull an older cloud copy never rolls back a newer local entry (the local one is re-queued). If the cloud cannot be read, the local copy is pushed as before. |

## Independent review of this branch
No human or automated review had been left on PR #36 when this was written, so a high-effort review of the branch diff against `main` was run. Six findings. Fixed: a cash reversal could credit a drawer that was never debited, and the full sync did one cloud read per customer. Not fixed, listed below: concurrent first opening balances on two devices, statement shows only the latest opening entry, Z-report not on the central summary, and a pre-existing 500-row cap on the expenses screen.

## Not done
- **Concurrent first opening balances:** if two devices record a first opening balance for the same party at the same time, they tie at version 1 and the cloud copy wins silently. The other entry survives only in the audit log. Needs a conflict-review flow.
- **Opening balance in statements** shows the latest entry only, dated at its as-of date; a statement range ending before a corrected date shows no opening line (the ledger balance is correct).
- **Expense edit:** there is no in-place edit by design; use reverse and re-enter.
- **Expenses screen** loads at most 500 rows (pre-existing); totals there use that list.
- **Customer matching by name** has the same name-only duplication risk as suppliers did; not changed.
- **FIN-007 / T59 migration:** no schema change was made, so no migration exists or was tested.
- **Z-report** still uses its own totals (`summarizeReportExpenses`); it handles reversals but was not switched to the new summary.
- **Worker payment classification** beyond the existing Salaries category and the new Staff meals category.
- **Charts / UX-006**, RTL visual QA (UX-007) and the T61-T70 UI scenarios were not run in a browser. The supplier screens (opening balance) share the customer code and have no browser test.
- Manual QA scenarios A-H were not run.

## Verification actually run
| Command | Result |
|---|---|
| `npm run typecheck` | passed |
| `npm test` | passed: 252 unit, 189 integration, 56 component |
| `npm run verify` | passed (typecheck, rules smoke check, accounting smoke check) |
| `npm run build` | passed |
| `npm run test:e2e` desktop-chrome | 21 passed, 0 failed, 3 skipped (installed Chrome) |
| `npm run test:e2e` mobile-chrome | 11 passed, 0 failed, 13 skipped (those tests are desktop-only by design) |
| `npm run test:rules` | NOT RUN: Java is not installed. `firestore.rules` was not changed. |

## Deployment and rollback
No schema version change, no migration, no Firestore rules change. Rollback is a revert of the branch. Old app
versions that read a bank-transfer record treat it as card.

**Mixed-version caveat (update every device together).** An older app build does not know about expense reversals: it would
show a reversal row as an extra expense instead of cancelling the original. It also pushes whole customer and supplier
records without the opening-balance fields or the version guard, so an old device could overwrite them. Roll the update
out to all devices of a shop before anyone records a reversal or an opening balance.

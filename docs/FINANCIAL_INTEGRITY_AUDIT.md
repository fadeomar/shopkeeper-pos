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
| Expense reversal (EXP-003) | Append-only reversal row (`reversalOf`), required reason, `canVoid` permission, deterministic id (`<id>_rev`). The original is never changed. The reversal is stored with a NEGATIVE amount (same method, beneficiary and report day), so every total that sums amounts, including older app builds, nets the pair to zero once. Cash goes back to the drawer it came out of: the same shift if still open, no shift if the original never touched a drawer, otherwise the current open shift. To change an amount, reverse and re-enter. |
| Expense list size | The 500-row cap is gone: `listExpenses` returns every row, totals and Reversed flags see all of them, and the table pages in memory. Tested with 620 rows. |
| Payment labels (FIN-003) | Receipts, bills list (Bank filter and total), bill detail, purchase detail and the Z report show "Bank" for a bank-transfer record. A legacy card record is never shown as bank. |
| Opening balances (ONB-001) | Customer debt and supplier payable. Optional fields on Customer/Supplier, no Dexie bump, no migration. First entry set once; every later change is a reasoned correction appended to an immutable, versioned history (each entry has an id). Needs `canEditCost`, audited as `opening_balance`. Raises or lowers the balance only: never a sale or purchase. The statement lists EVERY entry: the first as an opening debit, each correction as a dated adjustment, and the rows add up to the ledger balance. |
| Concurrent opening balances | Two devices recording different entries while apart no longer lose one. Merging is by history: a longer history wins (stale copies cannot roll back), diverging histories are BOTH kept, the earliest recorded entry is applied on every device, the other is marked "not applied" and the record shows a review warning until someone saves a correction. Deterministic, so devices converge. |
| Stale-device guard | On push the cloud copy is read first and merged (one collection read when several records are pushed). **Fails closed:** if the cloud cannot be read nothing is pushed and the job retries. On pull an older cloud copy never rolls back a newer local entry (it is re-queued). An older app build that wiped the cloud fields is repaired by the next new-build push. |
| Cross-period returns and refunds | Bills now record a dated `returnEvents` entry for every return. Reports put a refund in the period it was PAID: the sale day keeps its full sales, profit and cash, the refund day shows the return and the cash refund, and the two add up to the net. A closed period no longer changes when an old sale is returned later. Bills returned before this existed (or by an older build) are treated as one event at their last return time. Same-day sale and return gives exactly the figures the older basis gave (tested). |
| One period computation | `buildPeriodReport` is the only place a report period is computed; the Reports page and the Z report both call it (sales, profit, bills, tenders, purchases, expenses, drawer). The Z report also gains Yesterday, Last month and a Bank tender row. `npm run verify` now checks both screens use it. |
| Inventory search | The movement list applies type and date filters BEFORE the limit (an old match is no longer hidden behind newer rows) and pages with a "Show 1000 more" button instead of a hard cap. Product lookup states its basis (sale date). |
| Report traceability (FIN-001) | Under every report period: this device's time zone, how many expense records are in the period, and how many sales and expense records are not yet synced. |

## Independent review of this branch
No human or automated review had been left on PR #36, so a high-effort review of the branch diff against `main` was run: six findings. All six are now resolved: a cash reversal could credit a drawer that was never debited (fixed); the full sync did one cloud read per customer (fixed); concurrent first opening balances lost one silently (fixed, both kept and flagged); the statement showed only the latest opening entry (fixed, every entry listed); the Z report had its own totals (fixed, one shared computation); the 500-row cap on expenses (removed).

## Not done / genuine blockers
(The Firestore emulator blocker is cleared: a JDK was installed with approval and the rules tests now run.)
- **BLOCKER, FIN-001 root cause for the Gaza shop:** not reproducible here. The scenario replays correctly in Asia/Gaza, and the one real defect found (date-only expense dates read as UTC, which hid expenses west of UTC) is fixed. What remains needs facts from the shop's device: its time zone, whether the 21 Dec expenses show "synced", and which screen was open. The reports now print the time zone and unsynced counts to make that quick to read off.
- **Not possible from here, manual QA on real devices.** Scenarios A-H and the T61-T70 UI scenarios were exercised through automated browser tests only (customer and supplier opening balances, expense reversal, POS, Arabic RTL screens at desktop width with screenshots reviewed). Not done on a physical phone or tablet.
- **Voids** are still placed in the period of the sale (a void is treated as a same-day correction, and a voided bill is excluded). Only returns and refunds are placed by payment date.
- **Product lookup (inventory)** keeps the sale-date basis on purpose (a later return reduces the period of the original sale) and says so on screen; the Reports page uses the payment-date basis.
- **Returns made before events existed** on a different day than the last one cannot be dated exactly; they are placed at the last return time.
- **Statement dates:** a correction appears on the day it was recorded, not backdated.
- **Date pickers** show the browser's own format (for example mm/dd/yyyy in the Arabic screens).
- **Customer matching by name** has the same name-only duplication risk as suppliers did; not changed.
- **FIN-007 / T59 migration:** no schema change was made, so no migration exists or was tested.
- **Worker payment classification** beyond the existing Salaries category and the new Staff meals category.
- **Charts / UX-006** not built.

## Verification actually run
| Command | Result |
|---|---|
| `npm run typecheck` | passed |
| `npm test` | passed: 255 unit, 198 integration, 56 component |
| `npm run verify` | passed (typecheck, rules smoke check, accounting smoke check) |
| `npm run build` | passed |
| `npm run test:e2e` desktop-chrome | 22 passed, 0 failed, 3 skipped, 1 flaky (the logged-out login page timed out once under load and passed on retry) |
| `npm run test:e2e` mobile-chrome | 12 passed, 0 failed, 14 skipped (desktop-only tests) |
| `npm run test:rules` | passed with the Firestore emulator (JDK 21 installed with approval): 27 tests, 15 existing plus 12 new for opening balances, signed expense reversals and return events (owner allowed; another signed-in user and an unauthenticated client denied). `firestore.rules` is unchanged. |

## Deployment and rollback
No schema version change, no migration, no Firestore rules change. Rollback is a revert of the branch. Old app
versions that read a bank-transfer record treat it as card.

**Mixed-version rollout.** No schema version change, no migration, no rules change; rollback is a revert.
- *Expense reversals* are stored negative, so an older build that only sums amounts still nets them correctly (it shows a negative row and counts two rows). An older build restoring from the cloud would clamp a negative amount to zero on restore, so update every device before restoring one.
- *Opening balances:* an older build ignores them (its customer balance lacks the opening amount) and pushes whole records without them. The next new build that pushes or pulls that record restores them from its own history, so nothing is lost, but the older device shows the wrong balance until it updates.
- *Return events:* an older build that processes a return updates the cumulative amount but not the events; the new build turns the gap into an event at the last return time, so refunds are never lost.
- PWA: the service worker calls skipWaiting and claim, so the new build is installed quickly, but a page that is already open keeps running the old code until it is reloaded. Reload or reopen the app on every device after releasing, and record reversals and opening balances only after every device of a shop has updated.

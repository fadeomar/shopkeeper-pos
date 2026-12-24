/**
 * Firestore rules for the POS data this branch writes: customer/supplier
 * opening-balance history, signed (negative) expense reversals and bill return
 * events. They live in the generic /users/{uid}/{collection}/{docId} subcollection,
 * so the rule is the same as for any POS record: only an active, subscribed
 * member of the store may read/write; nobody else, signed in or not.
 *
 * Run with `npm run test:rules` (needs Java for the emulator).
 */
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { doc, getDoc, setDoc, Timestamp } from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';

const PROJECT_ID = 'shopkeeper-rules-test';
const rulesPath = fileURLToPath(new URL('../../firestore.rules', import.meta.url));
const DAY_MS = 86_400_000;
const OWNER = 'ownerA';
const OTHER = 'someoneElse';

function activeOwnerProfile(uid: string) {
  const now = new Date();
  const end = new Date(now.getTime() + 14 * DAY_MS);
  return {
    uid, email: `${uid}@example.com`, name: 'Owner', role: 'owner', storeId: uid, storeRole: 'owner',
    isActive: true, pendingApproval: false, accountType: 'trial', subscriptionStatus: 'trial',
    subscriptionStartAt: now.toISOString(), subscriptionEndAt: end.toISOString(),
    subscriptionEndAtMs: end.getTime(), subscriptionEndAtTimestamp: Timestamp.fromDate(end),
    lastRenewedAt: now.toISOString(), renewalCount: 0, createdAt: now.toISOString(),
  };
}

const customerWithOpening = {
  id: 'c1', name: 'Old Debtor', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z',
  openingBalance: 250, openingBalanceDate: '2026-01-05', openingBalanceVersion: 3, openingBalanceNeedsReview: true,
  openingBalanceHistory: [
    { id: 'ob1', version: 1, amount: 300, asOfDate: '2026-01-01', recordedAt: '2026-01-02T08:00:00.000Z' },
    { id: 'ob2', version: 2, amount: 350, asOfDate: '2026-01-01', recordedAt: '2026-01-02T09:00:00.000Z', disputed: true },
    { id: 'ob3', version: 3, amount: 250, asOfDate: '2026-01-05', reason: 'checked', recordedAt: '2026-01-06T00:00:00.000Z' },
  ],
};
const reversal = {
  id: 'exp1_rev', category: 'meals', amount: -80, paymentMethod: 'cash', reversalOf: 'exp1',
  note: 'entered twice', createdAt: '2026-01-03T00:00:00.000Z',
};
const billWithReturns = {
  id: 'b1', billNumber: 'INV-1', status: 'partially_returned', totalAmount: 20, returnedAmount: 5,
  returnEvents: [{ id: 'ret1', at: '2026-01-03T00:00:00.000Z', amount: 5, profit: 3 }],
};

let testEnv: RulesTestEnvironment;

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules: readFileSync(rulesPath, 'utf8') } });
});
afterAll(async () => {
  await testEnv?.cleanup();
});
beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'users', OWNER), activeOwnerProfile(OWNER));
    await setDoc(doc(ctx.firestore(), 'users', OTHER), activeOwnerProfile(OTHER));
  });
});

describe('POS data written by opening balances, expense reversals and return events', () => {
  const cases: Array<[string, string, Record<string, unknown>]> = [
    ['customers', 'c1', customerWithOpening],
    ['suppliers', 's1', { ...customerWithOpening, id: 's1', name: 'Old Supplier' }],
    ['expenses', 'exp1_rev', reversal],
    ['bills', 'b1', billWithReturns],
    ['shifts', 'sh1', { id: 'sh1', openedAt: '2026-01-03T00:00:00.000Z', openedByCashierName: 'Sara', openingCash: 0, status: 'closed', expectedCash: 0, countedCash: 0, cashDifference: 0, cancelledAt: '2026-01-03T00:05:00.000Z', cancelledReason: 'opened by mistake', cancelledByName: 'Sara' }],
  ];

  for (const [collection, id, data] of cases) {
    it(`the store owner can write and read ${collection}/${id}`, async () => {
      const db = testEnv.authenticatedContext(OWNER).firestore();
      await assertSucceeds(setDoc(doc(db, 'users', OWNER, collection, id), data));
      await assertSucceeds(getDoc(doc(db, 'users', OWNER, collection, id)));
    });

    it(`another signed-in user cannot write or read ${collection}/${id} in someone else's store`, async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'users', OWNER, collection, id), data);
      });
      const db = testEnv.authenticatedContext(OTHER).firestore();
      await assertFails(setDoc(doc(db, 'users', OWNER, collection, id), { ...data, name: 'tampered' }));
      await assertFails(getDoc(doc(db, 'users', OWNER, collection, id)));
    });

    it(`an unauthenticated client cannot write or read ${collection}/${id}`, async () => {
      const db = testEnv.unauthenticatedContext().firestore();
      await assertFails(setDoc(doc(db, 'users', OWNER, collection, id), data));
      await assertFails(getDoc(doc(db, 'users', OWNER, collection, id)));
    });
  }
});

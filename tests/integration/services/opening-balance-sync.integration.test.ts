import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db/schema';
import { getSyncQueueId } from '@/lib/services/sync-queue-service';
import { resetTestDb } from '@/tests/helpers/db';
import { applyOpeningBalanceEntry } from '@/lib/utils/opening-balance';
import type { Customer, Supplier } from '@/types/domain';

// Firestore is stubbed: reads are routed by path, writes are captured.
const { getDocMock, getDocsMock, writes } = vi.hoisted(() => ({
  getDocMock: vi.fn(),
  getDocsMock: vi.fn(),
  writes: [] as Array<{ path: string; data: Record<string, unknown> }>,
}));

vi.mock('@/lib/firebase/config', () => ({ firestore: {} }));
vi.mock('firebase/firestore', () => ({
  doc: (_fs: unknown, path: string) => ({ path }),
  collection: (_fs: unknown, path: string) => ({ path }),
  query: (...parts: unknown[]) => ({ parts }),
  where: () => ({}),
  limit: () => ({}),
  getDoc: (ref: unknown) => getDocMock(ref),
  getDocs: (ref: unknown) => getDocsMock(ref),
  setDoc: vi.fn(),
  runTransaction: vi.fn(),
  writeBatch: () => {
    const pending: Array<{ path: string; data: Record<string, unknown> }> = [];
    return {
      set: (ref: { path: string }, data: Record<string, unknown>) => pending.push({ path: ref.path, data }),
      commit: async () => { writes.push(...pending); },
    };
  },
}));

const { syncCustomersToCloud, syncSuppliersToCloud } = await import('@/lib/firebase/sync-service');
const { pullCloudChangesBeforePush } = await import('@/lib/firebase/cloud-pull-service');

const T0 = '2026-01-01T00:00:00.000Z';
const snap = (data: Record<string, unknown> | null) => ({ exists: () => data !== null, data: () => data ?? undefined });

const stale: Customer = { id: 'c1', name: 'Renamed on stale device', createdAt: T0, updatedAt: '2026-03-01T00:00:00.000Z', syncStatus: 'pending' };
const baseCustomer: Customer = { id: 'c1', name: 'Old Debtor', createdAt: T0, updatedAt: T0 };
const v1 = applyOpeningBalanceEntry(baseCustomer, { amount: 300, asOfDate: '2026-01-01' }, '2026-01-02T00:00:00.000Z');
const v2 = applyOpeningBalanceEntry(v1, { amount: 250, asOfDate: '2026-01-05', reason: 'typo' }, '2026-01-06T00:00:00.000Z');

describe('opening balance stale-device protection', () => {
  beforeEach(async () => {
    await resetTestDb();
    writes.length = 0;
    getDocMock.mockReset();
    getDocsMock.mockReset();
  });

  it('push: a stale customer copy (no / old opening balance) does not overwrite the corrected cloud value', async () => {
    await db.customers.put(stale);
    getDocMock.mockResolvedValue(snap({ ...v2 }));
    await syncCustomersToCloud('u1', [stale]);

    expect(writes).toHaveLength(1);
    expect(writes[0].data).toMatchObject({ name: 'Renamed on stale device', openingBalance: 250, openingBalanceVersion: 2 });
    // and the local row is brought up to date, so the devices converge
    expect(await db.customers.get('c1')).toMatchObject({ openingBalance: 250, openingBalanceVersion: 2 });
  });

  it('push: a newer local correction is kept and pushed over an older cloud copy', async () => {
    const local = { ...v2, syncStatus: 'pending' as const };
    await db.customers.put(local);
    getDocMock.mockResolvedValue(snap({ ...v1 }));
    await syncCustomersToCloud('u1', [local]);
    expect(writes[0].data).toMatchObject({ openingBalance: 250, openingBalanceVersion: 2 });
  });

  it('push FAILS CLOSED: if the cloud cannot be read nothing is written, so a stale copy can never overwrite blind', async () => {
    const local = { ...v1, syncStatus: 'pending' as const };
    await db.customers.put(local);
    getDocMock.mockRejectedValue(new Error('offline'));
    await expect(syncCustomersToCloud('u1', [local])).rejects.toThrow('offline');
    expect(writes).toHaveLength(0);

    getDocsMock.mockRejectedValue(new Error('offline'));
    await expect(syncCustomersToCloud('u1', [local, { ...local, id: 'c2' }])).rejects.toThrow('offline');
    expect(writes).toHaveLength(0);
  });

  it('push: competing entries from another device are merged, nothing is lost, and the review flag is pushed', async () => {
    const a = applyOpeningBalanceEntry(baseCustomer, { amount: 300, asOfDate: '2026-01-01' }, '2026-01-02T08:00:00.000Z');
    const b = applyOpeningBalanceEntry(baseCustomer, { amount: 350, asOfDate: '2026-01-01' }, '2026-01-02T09:00:00.000Z');
    await db.customers.put({ ...b, syncStatus: 'pending' });
    getDocMock.mockResolvedValue(snap({ ...a }));
    await syncCustomersToCloud('u1', [b]);
    expect(writes[0].data).toMatchObject({ openingBalance: 300, openingBalanceNeedsReview: true });
    expect((writes[0].data.openingBalanceHistory as unknown[]).length).toBe(2);
    expect(await db.customers.get('c1')).toMatchObject({ openingBalance: 300, openingBalanceNeedsReview: true });
  });

  it('push: an old-build device that wiped the cloud opening fields is repaired by the next new-build push', async () => {
    const local = { ...v2, syncStatus: 'pending' as const };
    await db.customers.put(local);
    getDocMock.mockResolvedValue(snap({ id: 'c1', name: 'Old build saved this', createdAt: T0, updatedAt: T0 })); // no opening fields
    await syncCustomersToCloud('u1', [local]);
    expect(writes[0].data).toMatchObject({ openingBalance: 250, openingBalanceVersion: 2 });
  });

  it('push: suppliers get the same protection', async () => {
    const supplier: Supplier = { id: 's1', name: 'Old Supplier', createdAt: T0, updatedAt: '2026-03-01T00:00:00.000Z' };
    const cloud = applyOpeningBalanceEntry(supplier, { amount: 500, asOfDate: '2026-01-01' }, '2026-01-02T00:00:00.000Z');
    await db.suppliers.put(supplier);
    getDocMock.mockResolvedValue(snap({ ...cloud }));
    await syncSuppliersToCloud('u1', [supplier]);
    expect(writes[0].data).toMatchObject({ openingBalance: 500, openingBalanceVersion: 1 });
  });

  it('pull: an older cloud copy does not roll back a newer local opening balance, and the local one is re-queued', async () => {
    const OLD = '2026-01-01T00:00:00.000Z';
    const NEW = '2026-02-01T00:00:00.000Z';
    // local is synced (older syncedAt), cloud copy is "newer" but carries the older opening version
    await db.customers.put({ ...v2, syncStatus: 'synced', syncedAt: OLD });
    getDocsMock.mockImplementation((ref: { path: string }) => {
      const name = ref.path.split('/').pop();
      const rows = name === 'customers' ? [{ id: 'c1', data: () => ({ ...v1, name: 'Cloud renamed', syncedAt: NEW }) }] : [];
      return Promise.resolve({ docs: rows });
    });
    await pullCloudChangesBeforePush('u1');

    const after = await db.customers.get('c1');
    expect(after).toMatchObject({ name: 'Cloud renamed', openingBalance: 250, openingBalanceVersion: 2, syncStatus: 'pending' });
    expect(await db.syncQueue.get(getSyncQueueId('customer', 'c1'))).toBeTruthy();
  });

  it('pull: a newer cloud opening balance replaces an older local one and stays synced', async () => {
    const OLD = '2026-01-01T00:00:00.000Z';
    const NEW = '2026-02-01T00:00:00.000Z';
    await db.customers.put({ ...v1, syncStatus: 'synced', syncedAt: OLD });
    getDocsMock.mockImplementation((ref: { path: string }) => {
      const name = ref.path.split('/').pop();
      const rows = name === 'customers' ? [{ id: 'c1', data: () => ({ ...v2, syncedAt: NEW }) }] : [];
      return Promise.resolve({ docs: rows });
    });
    await pullCloudChangesBeforePush('u1');
    expect(await db.customers.get('c1')).toMatchObject({ openingBalance: 250, openingBalanceVersion: 2, syncStatus: 'synced' });
    expect(await db.syncQueue.get(getSyncQueueId('customer', 'c1'))).toBeUndefined();
  });

  it('push: several records are reconciled with ONE collection read, not one read each', async () => {
    const a: Customer = { id: 'a', name: 'A', createdAt: T0, updatedAt: T0 };
    const b: Customer = { id: 'b', name: 'B', createdAt: T0, updatedAt: T0 };
    await db.customers.bulkPut([a, b]);
    getDocsMock.mockResolvedValue({ docs: [{ id: 'b', data: () => ({ ...v2, id: 'b' }) }] });
    getDocMock.mockRejectedValue(new Error('should not be called'));
    await syncCustomersToCloud('u1', [a, b]);
    expect(getDocsMock).toHaveBeenCalledTimes(1);
    expect(getDocMock).not.toHaveBeenCalled();
    expect(writes.find((w) => w.path.endsWith('/b'))?.data).toMatchObject({ openingBalance: 250, openingBalanceVersion: 2 });
    expect(writes.find((w) => w.path.endsWith('/a'))?.data).not.toHaveProperty('openingBalance');
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppErrorCode } from '@/lib/errors/app-error';
import { db } from '@/lib/db/schema';
import { setActiveUid } from '@/lib/services/account-data-service';
import { getSyncQueueId } from '@/lib/services/sync-queue-service';
import { resetTestDb, seedSettings } from '@/tests/helpers/db';
import { buildPeriodReport } from '@/features/reports/utils/period-report';

vi.mock('@/lib/services/subscription-service', () => ({ assertSubscriptionCanWrite: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/services/audit-service', () => ({ logAudit: vi.fn().mockResolvedValue(undefined) }));
vi.mock('@/lib/services/permission-service', () => ({ assertPermission: vi.fn().mockResolvedValue(undefined) }));

const { openShift, cancelEmptyShift, getActiveShift } = await import('@/lib/services/shift-service');
const { recordExpense } = await import('@/lib/services/expense-service');
const { assertPermission } = await import('@/lib/services/permission-service');
const { logAudit } = await import('@/lib/services/audit-service');

async function expectCode(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toMatchObject({ code });
}

describe('opening and cancelling shifts (QA fixes)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await resetTestDb();
    await seedSettings({ requireShift: false });
  });

  it('zero is a valid opening amount (shops that mostly take electronic payments)', async () => {
    const shift = await openShift({ openingCash: 0, cashierName: 'Sara' });
    expect(shift.openingCash).toBe(0);
    expect((await getActiveShift())?.id).toBe(shift.id);
  });

  it('cancels an empty shift: kept, marked with reason, audited, synced, never deleted', async () => {
    const shift = await openShift({ openingCash: 200, cashierName: 'Sara' });
    const cancelled = await cancelEmptyShift({ shiftId: shift.id, reason: '  opened by mistake  ' });

    expect(cancelled).toMatchObject({
      id: shift.id,
      status: 'closed', // older builds read it as an ordinary closed shift
      cancelledReason: 'opened by mistake',
      expectedCash: 0,
      countedCash: 0,
      cashDifference: 0,
    });
    expect(cancelled.cancelledAt).toBeTruthy();
    expect(await db.shifts.count()).toBe(1); // history preserved
    expect(await getActiveShift()).toBeNull(); // a new shift can be opened
    expect(await db.syncQueue.get(getSyncQueueId('shift', shift.id))).toBeTruthy();
    expect(logAudit).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'shift', action: 'shift_cancel', entityId: shift.id, reason: 'opened by mistake' }),
    );
    const next = await openShift({ openingCash: 0, cashierName: 'Sara' });
    expect(next.id).not.toBe(shift.id);
  });

  it('records who cancelled, not who opened the shift', async () => {
    const shift = await openShift({ openingCash: 0, cashierName: 'Cashier A' });
    setActiveUid('manager-1');
    await db.authCache.put({ uid: 'manager-1', email: 'manager@example.test', name: 'Manager B', role: 'owner', isActive: true, createdAt: new Date().toISOString(), cachedAt: new Date().toISOString() });
    const cancelled = await cancelEmptyShift({ shiftId: shift.id, reason: 'mistake' });
    expect(cancelled.openedByCashierName).toBe('Cashier A');
    expect(cancelled.cancelledByName).toBe('Manager B');
    expect(logAudit).toHaveBeenCalledWith(expect.objectContaining({ actorName: 'Manager B' }));
    localStorage.clear();
  });

  it('requires a reason, the permission, and refuses a second cancellation', async () => {
    const shift = await openShift({ openingCash: 0, cashierName: 'Sara' });
    await expectCode(cancelEmptyShift({ shiftId: shift.id, reason: '   ' }), AppErrorCode.SHIFT_CANCEL_REASON_REQUIRED);

    vi.mocked(assertPermission).mockRejectedValueOnce(new Error('denied'));
    await expect(cancelEmptyShift({ shiftId: shift.id, reason: 'x' })).rejects.toThrow('denied');
    expect((await db.shifts.get(shift.id))?.cancelledAt).toBeUndefined();

    await cancelEmptyShift({ shiftId: shift.id, reason: 'x' });
    await expectCode(cancelEmptyShift({ shiftId: shift.id, reason: 'again' }), AppErrorCode.SHIFT_ALREADY_CANCELLED);
  });

  it('refuses to cancel a shift that holds any financial record', async () => {
    const shift = await openShift({ openingCash: 100, cashierName: 'Sara' });
    await recordExpense({ category: 'meals', amount: 10, paymentMethod: 'cash', payee: 'Cafe' });
    await expectCode(cancelEmptyShift({ shiftId: shift.id, reason: 'oops' }), AppErrorCode.SHIFT_HAS_ACTIVITY);
    const stored = await db.shifts.get(shift.id);
    expect(stored?.status).toBe('open');
    expect(stored?.cancelledAt).toBeUndefined();
  });

  it('a cancelled shift never adds its opening cash to the expected drawer', async () => {
    const shift = await openShift({ openingCash: 500, cashierName: 'Sara' });
    const cancelled = await cancelEmptyShift({ shiftId: shift.id, reason: 'mistake' });
    const report = buildPeriodReport(
      { bills: [], purchases: [], customerPayments: [], supplierPayments: [], expenses: [], cashMovements: [], shifts: [cancelled] },
      { range: 'all', customFrom: '', customTo: '' },
    );
    expect(report.reconciliation.openingCash).toBe(0);
    expect(report.reconciliation.expectedDrawer).toBe(0);
  });
});

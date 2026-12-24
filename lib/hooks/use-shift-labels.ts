"use client";

import { useCallback, useMemo } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "@/lib/db/schema";
import { formatDateTime } from "@/lib/utils/date";
import type { Shift } from "@/types/domain";

/** Readable reference for a shift: when it opened and who opened it. */
export function shiftReference(shift: Pick<Shift, "openedAt" | "openedByCashierName">): string {
  const who = shift.openedByCashierName?.trim();
  return who ? `${formatDateTime(shift.openedAt)} · ${who}` : formatDateTime(shift.openedAt);
}

/**
 * Maps a stored shiftId to a readable label for tables, so people see
 * "24 Dec, 09:10 · Sara" instead of an internal id. The id stays on the record
 * (relations, filters and exports are unchanged). A shift that has not synced
 * to this device yet shows a hyphen.
 */
export function useShiftLabels(): (shiftId: string | undefined) => string {
  const shifts = useLiveQuery(() => db.shifts.toArray(), [], [] as Shift[]);
  const byId = useMemo(() => new Map(shifts.map((s) => [s.id, s])), [shifts]);
  return useCallback(
    (shiftId) => {
      if (!shiftId) return "-";
      const shift = byId.get(shiftId);
      return shift ? shiftReference(shift) : "-";
    },
    [byId],
  );
}

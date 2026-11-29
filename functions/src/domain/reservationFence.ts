/** Identifies one particular lease of a parking slot. */
export interface ReservationFence {
  reservationId: string;
  reservationVersion: number;
}

type SlotReservationState = {
  status?: unknown;
  reservationId?: unknown;
  reservationVersion?: unknown;
};

type ReservationFenceState = {
  reservationId?: unknown;
  reservationVersion?: unknown;
};

/** Keep the counter when a slot is freed so every later lease is newer. */
export function nextReservationVersion(slot: SlotReservationState): number {
  const current = Number(slot.reservationVersion);
  return Number.isSafeInteger(current) && current >= 0 ? current + 1 : 1;
}

/**
 * A release must name the exact reservation that currently owns the slot.
 * Old reservations without a version remain releasable only from an old slot
 * that also has no version.
 */
export function slotHasReservationFence(
  slot: SlotReservationState,
  fence: Partial<ReservationFence>
): boolean {
  return slot.status === "reserved" && hasReservationFence(slot, fence);
}

export function hasReservationFence(
  state: ReservationFenceState,
  fence: Partial<ReservationFence>
): boolean {
  return state.reservationId === fence.reservationId &&
    state.reservationVersion === fence.reservationVersion;
}

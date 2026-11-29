import {
  nextReservationVersion,
  slotHasReservationFence,
} from "../src/domain/reservationFence";
import { reservationRequestDocumentId } from "../src/domain/reservationGuards";

describe("reservation fencing", () => {
  it("allows exactly one concurrent claimant to retain the final slot", async () => {
    let slot: Record<string, unknown> = { status: "available", reservationVersion: 7 };

    const reserve = async (reservationId: string) => {
      // Mirrors the conditional transition done after Firestore has read the slot.
      if (slot.status !== "available") return false;
      slot = {
        status: "reserved",
        reservationId,
        reservationVersion: nextReservationVersion(slot),
      };
      return true;
    };

    const results = await Promise.all(
      Array.from({ length: 10 }, (_, index) => reserve(`reservation-${index}`))
    );

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(slot).toEqual({
      status: "reserved",
      reservationId: "reservation-0",
      reservationVersion: 8,
    });
  });

  it("does not let a stale cancellation release a newer reservation", () => {
    const slot = { status: "reserved", reservationId: "new", reservationVersion: 12 };

    expect(slotHasReservationFence(slot, { reservationId: "old", reservationVersion: 11 })).toBe(false);
    expect(slotHasReservationFence(slot, { reservationId: "new", reservationVersion: 12 })).toBe(true);
  });

  it("keeps legacy reservations cancellable only against a legacy slot", () => {
    expect(slotHasReservationFence(
      { status: "reserved", reservationId: "legacy" },
      { reservationId: "legacy" }
    )).toBe(true);
    expect(slotHasReservationFence(
      { status: "reserved", reservationId: "legacy", reservationVersion: 4 },
      { reservationId: "legacy" }
    )).toBe(false);
  });

  it("scopes idempotency request documents by user and request key", () => {
    const first = reservationRequestDocumentId("user-a", "request-1");

    expect(reservationRequestDocumentId("user-a", "request-1")).toBe(first);
    expect(reservationRequestDocumentId("user-b", "request-1")).not.toBe(first);
    expect(reservationRequestDocumentId("user-a", "request-2")).not.toBe(first);
  });
});

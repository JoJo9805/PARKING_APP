import { createHash } from "crypto";
import * as admin from "firebase-admin";
import { hasReservationFence, ReservationFence } from "./reservationFence";

export function reservationGuardIds(uid: string, plate: string) {
  return {
    user: `user_${uid}`,
    plate: `plate_${plate}`,
  };
}

export function reservationRequestDocumentId(uid: string, requestId: string): string {
  return createHash("sha256").update(`${uid}\0${requestId}`).digest("hex");
}

export function guardHasReservationFence(
  guard: Record<string, unknown> | undefined,
  fence: Partial<ReservationFence>
): boolean {
  return !!guard && hasReservationFence(guard, fence);
}

export async function guardPointsToActiveReservation(
  transaction: FirebaseFirestore.Transaction,
  guard: Record<string, unknown> | undefined,
  expected: { scope: "user" | "plate"; value: string }
): Promise<boolean> {
  const reservationId = guard?.reservationId;
  if (typeof reservationId !== "string" || !reservationId) return false;

  const reservationRef = admin.firestore().collection("reservations").doc(reservationId);
  const reservationDoc = await transaction.get(reservationRef);
  if (!reservationDoc.exists) return false;

  const reservation = reservationDoc.data() || {};
  const matchesOwner = expected.scope === "user"
    ? reservation.uid === expected.value
    : reservation.plate === expected.value;
  return reservation.status === "active" &&
    matchesOwner &&
    reservation.reservationVersion === guard?.reservationVersion;
}

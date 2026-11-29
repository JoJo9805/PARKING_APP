import { onSchedule } from "firebase-functions/v2/scheduler";
import * as admin from "firebase-admin";
import { FieldValue } from "firebase-admin/firestore";
import { REGION } from "../config";
import { slotHasReservationFence } from "../domain/reservationFence";
import { guardHasReservationFence, reservationGuardIds } from "../domain/reservationGuards";

type ActiveReservation = {
  id: string;
  data: FirebaseFirestore.DocumentData;
};

async function writeReport(
  db: FirebaseFirestore.Firestore,
  reportId: string,
  entity: Record<string, unknown>,
  issues: string[],
  openReportIds: Set<string>
): Promise<void> {
  if (issues.length === 0) return;
  openReportIds.add(reportId);
  const reportRef = db.collection("reconciliationReports").doc(reportId);
  console.warn("RESERVATION_INVARIANT_VIOLATION", { ...entity, issues });
  await reportRef.set({
    kind: "RESERVATION_INVARIANT",
    ...entity,
    issues,
    status: "OPEN",
    detectedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
}

/**
 * Read-only with respect to reservations, slots, and guards. Reports
 * inconsistencies for operators instead of attempting an automatic repair.
 */
export const reservationReconciliationCron = onSchedule(
  { schedule: "every 5 minutes", region: REGION },
  async () => {
    const db = admin.firestore();
    const openReportIds = new Set<string>();
    const activeSnapshot = await db.collection("reservations")
      .where("status", "==", "active")
      .get();
    const activeReservations: ActiveReservation[] = activeSnapshot.docs.map(doc => ({
      id: doc.id,
      data: doc.data(),
    }));
    const activeById = new Map(activeReservations.map(reservation => [reservation.id, reservation]));
    const activeBySlot = new Map<string, ActiveReservation[]>();
    const keyForSlot = (lotId: string, slotId: string) => `${lotId}\0${slotId}`;

    for (const reservation of activeReservations) {
      const { data } = reservation;
      const fence = { reservationId: reservation.id, reservationVersion: data.reservationVersion };
      const slotRef = data.lotId && data.slotId
        ? db.collection("lots").doc(data.lotId).collection("slots").doc(data.slotId)
        : null;
      const guardIds = data.uid && data.plate
        ? reservationGuardIds(data.uid, data.plate)
        : null;
      const userGuardRef = guardIds
        ? db.collection("reservationGuards").doc(guardIds.user)
        : null;
      const plateGuardRef = guardIds
        ? db.collection("reservationGuards").doc(guardIds.plate)
        : null;
      const [slotDoc, userGuard, plateGuard] = await Promise.all([
        slotRef ? slotRef.get() : Promise.resolve(null),
        userGuardRef ? userGuardRef.get() : Promise.resolve(null),
        plateGuardRef ? plateGuardRef.get() : Promise.resolve(null),
      ]);
      const issues: string[] = [];

      if (!slotDoc?.exists || !slotHasReservationFence(slotDoc.data() || {}, fence)) {
        issues.push("SLOT_FENCE_MISMATCH");
      }
      if (data.reservationVersion !== undefined) {
        if (data.uid && (!userGuard?.exists || !guardHasReservationFence(userGuard.data(), fence))) {
          issues.push("USER_GUARD_MISMATCH");
        }
        if (data.plate && (!plateGuard?.exists || !guardHasReservationFence(plateGuard.data(), fence))) {
          issues.push("PLATE_GUARD_MISMATCH");
        }
      }

      if (data.lotId && data.slotId) {
        const key = keyForSlot(data.lotId, data.slotId);
        const reservations = activeBySlot.get(key) || [];
        reservations.push(reservation);
        activeBySlot.set(key, reservations);
        if (reservations.length > 1) issues.push("MULTIPLE_ACTIVE_RESERVATIONS_FOR_SLOT");
      }

      await writeReport(db, `reservation_${reservation.id}`, {
        reservationId: reservation.id,
      }, issues, openReportIds);
    }

    const lotsSnapshot = await db.collection("lots").get();
    for (const lot of lotsSnapshot.docs) {
      const reservedSlots = await lot.ref.collection("slots")
        .where("status", "==", "reserved")
        .get();
      for (const slot of reservedSlots.docs) {
        const slotData = slot.data() || {};
        const activeForSlot = activeBySlot.get(keyForSlot(lot.id, slot.id)) || [];
        const matchingReservation = activeForSlot.some(reservation =>
          slotHasReservationFence(slotData, {
            reservationId: reservation.id,
            reservationVersion: reservation.data.reservationVersion,
          })
        );
        const issues: string[] = [];
        if (activeForSlot.length !== 1) {
          issues.push(`RESERVED_SLOT_ACTIVE_RESERVATION_COUNT_${activeForSlot.length}`);
        }
        if (!matchingReservation) issues.push("RESERVED_SLOT_FENCE_MISMATCH");
        await writeReport(db, `slot_${lot.id}_${slot.id}`, {
          lotId: lot.id,
          slotId: slot.id,
        }, issues, openReportIds);
      }
    }

    const guardsSnapshot = await db.collection("reservationGuards").get();
    for (const guardDoc of guardsSnapshot.docs) {
      const guard = guardDoc.data() || {};
      const reservationId = guard.reservationId;
      const reservation = typeof reservationId === "string" ? activeById.get(reservationId) : undefined;
      const scopeMatches = guard.scope === "user"
        ? reservation?.data.uid === guard.uid
        : guard.scope === "plate" && reservation?.data.plate === guard.plate;
      const issues = reservation &&
        scopeMatches &&
        guardHasReservationFence(guard, {
          reservationId: reservation.id,
          reservationVersion: reservation.data.reservationVersion,
        })
        ? []
        : ["GUARD_DOES_NOT_POINT_TO_ACTIVE_RESERVATION"];
      await writeReport(db, `guard_${guardDoc.id}`, {
        guardId: guardDoc.id,
      }, issues, openReportIds);
    }

    const openReports = await db.collection("reconciliationReports")
      .where("status", "==", "OPEN")
      .get();
    for (const report of openReports.docs) {
      if (report.data().kind !== "RESERVATION_INVARIANT" || openReportIds.has(report.id)) continue;
      await report.ref.update({
        status: "RESOLVED",
        resolvedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
  }
);

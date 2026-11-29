import { onSchedule } from "firebase-functions/v2/scheduler";
import * as admin from "firebase-admin";
import { FieldValue } from "firebase-admin/firestore";
import { REGION } from "../config";
import { slotHasReservationFence } from "../domain/reservationFence";
import { guardHasReservationFence, reservationGuardIds } from "../domain/reservationGuards";
import { enqueueNotification } from "../services/outboxService";
import { FcmService } from "../services/fcmService";

export const reservationCron = onSchedule(
  {
    schedule: "every 1 minutes",
    region: REGION,
  },
  async () => {
    const db = admin.firestore();
    const nowMs = Date.now();
    const fiveMinutesMs = 5 * 60 * 1000;

    const activeReservations = await db
      .collection("reservations")
      .where("status", "==", "active")
      .get();

    for (const doc of activeReservations.docs) {
      const data = doc.data();
      const expiresAtMs = data.expiresAt?.toMillis() || 0;
      const uid = data.uid;
      const lotName = data.lotName || "Bãi đỗ xe";
      const slotCode = data.slotId || "";
      const extendCount = Number(data.extendCount || 0);
      const maxExtendCount = Number(data.maxExtendCount || 1);
      const canExtend = extendCount < maxExtendCount;

      // 1. Quá hạn giữ chỗ -> Hết hạn & giải phóng ô đỗ
      if (nowMs >= expiresAtMs) {
        // Scheduler executions can overlap with cancellation/entry flows. Read
        // the latest reservation and slot in one transaction before releasing.
        await db.runTransaction(async (transaction) => {
          const currentReservation = await transaction.get(doc.ref);
          if (!currentReservation.exists) return null;
          const current = currentReservation.data() || {};
          const currentExpiryMs = current.expiresAt?.toMillis() || 0;
          if (current.status !== "active" || nowMs < currentExpiryMs) return null;

          const hasHeldDeposit = Number(current.depositAmount || 0) > 0 && current.depositStatus === "held";
          const slotRef = current.lotId && current.slotId
            ? db.collection("lots").doc(current.lotId).collection("slots").doc(current.slotId)
            : null;
          const slotDoc = slotRef ? await transaction.get(slotRef) : null;
          const guardIds = current.uid && current.plate ? reservationGuardIds(current.uid, current.plate) : null;
          const userGuardRef = guardIds ? db.collection("reservationGuards").doc(guardIds.user) : null;
          const plateGuardRef = guardIds ? db.collection("reservationGuards").doc(guardIds.plate) : null;
          const userGuard = userGuardRef ? await transaction.get(userGuardRef) : null;
          const plateGuard = plateGuardRef ? await transaction.get(plateGuardRef) : null;
          const fence = { reservationId: doc.id, reservationVersion: current.reservationVersion };

          transaction.update(doc.ref, {
            status: "expired",
            depositStatus: hasHeldDeposit ? "forfeited" : "none",
            expiredAt: FieldValue.serverTimestamp(),
          });

          if (slotRef && slotDoc?.exists && slotHasReservationFence(slotDoc.data() || {}, fence)) {
            transaction.update(slotRef, {
              status: "available",
              reservationId: null,
              updatedAt: FieldValue.serverTimestamp(),
            });
          }
          if (userGuardRef && guardHasReservationFence(userGuard?.data(), fence)) transaction.delete(userGuardRef);
          if (plateGuardRef && guardHasReservationFence(plateGuard?.data(), fence)) transaction.delete(plateGuardRef);
          if (current.uid) {
            const lotName = current.lotName || "Bãi đỗ xe";
            const slotCode = current.slotId || "";
            enqueueNotification(transaction, db.collection("outbox").doc(`reservation-expired-${doc.id}`), {
              uid: current.uid,
              data: {
                type: "RESERVATION_EXPIRED", reservationId: doc.id,
                lotName,
                slotCode,
                depositForfeited: String(hasHeldDeposit ? Number(current.depositAmount || 0) : 0),
              },
              inbox: {
                title: "Hết hạn giữ chỗ",
                body: `Lượt giữ chỗ ô ${slotCode} tại ${lotName} đã hết hạn và ô đỗ đã được giải phóng.`,
                refId: doc.id,
              },
            });
          }
          transaction.set(db.collection("outbox").doc(`reservation-expired-audit-${doc.id}`), {
            kind: "AUDIT", status: "RECORDED", type: "RESERVATION_EXPIRED", reservationId: doc.id,
            uid: current.uid || null,
            lotId: current.lotId || null,
            slotId: current.slotId || null,
            reservationVersion: current.reservationVersion,
            createdAt: FieldValue.serverTimestamp(),
          });
          return true;
        });
      }
      // 2. Nhắc trước 5 phút khi sắp hết hạn
      else if (expiresAtMs - nowMs <= fiveMinutesMs && !data.remindedExpiring) {
        await doc.ref.update({ remindedExpiring: true });

        if (uid) {
          await FcmService.sendDataOnly(
            uid,
            {
              type: "RESERVATION_EXPIRING",
              reservationId: doc.id,
              lotName,
              slotCode,
              expiresAtMs: String(expiresAtMs),
              canExtend: String(canExtend),
            },
            {
              title: "Sắp hết hạn giữ chỗ",
              body: `Lượt giữ chỗ ô ${slotCode} tại ${lotName} sẽ hết hạn trong 5 phút nữa. Hãy gia hạn hoặc đến cổng trước khi hết hạn.`,
              refId: doc.id,
            }
          );
        }
      }
    }
  }
);


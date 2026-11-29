import { onCall, HttpsError } from "firebase-functions/v2/https";
import * as admin from "firebase-admin";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { REGION, BUSINESS_CONFIG } from "../config";
import { PlateUtils } from "../domain/plateUtils";
import {
  nextReservationVersion,
  slotHasReservationFence,
} from "../domain/reservationFence";
import {
  guardHasReservationFence,
  guardPointsToActiveReservation,
  reservationGuardIds,
  reservationRequestDocumentId,
} from "../domain/reservationGuards";
import { enqueueNotification } from "../services/outboxService";

export const createReservation = onCall({ region: REGION }, async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Vui lòng đăng nhập.");
  }
  const uid = request.auth.uid;
  const { lotId: rawLotId, slotId, plateNormalized, requestId } = request.data || {};

  if (typeof rawLotId !== "string" || !rawLotId.trim() || !plateNormalized) {
    throw new HttpsError("invalid-argument", "Thiếu thông tin bãi đỗ hoặc biển số xe.");
  }
  if (typeof requestId !== "string" || !/^[0-9a-f-]{36}$/i.test(requestId)) {
    throw new HttpsError("invalid-argument", "Thiếu hoặc sai requestId.");
  }

  const normalizedPlate = PlateUtils.normalize(String(plateNormalized));
  if (!PlateUtils.isValid(normalizedPlate)) {
    throw new HttpsError("invalid-argument", "Biển số xe không hợp lệ.");
  }

  const lotId = rawLotId.trim();
  const db = admin.firestore();
  const lotRef = db.collection("lots").doc(lotId);
  const requestedSlotId = slotId ? String(slotId).trim() : "";
  const resRef = db.collection("reservations").doc();
  const requestRef = db.collection("reservationRequests")
    .doc(reservationRequestDocumentId(uid, requestId));
  const guardIds = reservationGuardIds(uid, normalizedPlate);
  const userGuardRef = db.collection("reservationGuards").doc(guardIds.user);
  const plateGuardRef = db.collection("reservationGuards").doc(guardIds.plate);
  const requestFingerprint = JSON.stringify({ lotId, slotId: requestedSlotId || null, plate: normalizedPlate });
  const nowMs = Date.now();
  const expiresAtMs = nowMs + BUSINESS_CONFIG.HOLD_DURATION_MINUTES * 60 * 1000;
  const result = await db.runTransaction(async (transaction) => {
    const requestDoc = await transaction.get(requestRef);
    if (requestDoc.exists) {
      const existing = requestDoc.data() || {};
      if (existing.uid !== uid || existing.fingerprint !== requestFingerprint) {
        throw new HttpsError("failed-precondition", "requestId đã được dùng cho yêu cầu khác.", {
          reason: "IDEMPOTENCY_KEY_REUSED",
        });
      }
      return existing.result;
    }

    const lotDoc = await transaction.get(lotRef);
    const userGuard = await transaction.get(userGuardRef);
    const plateGuard = await transaction.get(plateGuardRef);
    const activeResByUid = await transaction.get(db.collection("reservations")
      .where("uid", "==", uid).where("status", "==", "active").limit(1));
    const activeSessByUid = await transaction.get(db.collection("sessions")
      .where("uid", "==", uid).where("status", "==", "active").limit(1));
    const activeResByPlate = await transaction.get(db.collection("reservations")
      .where("plate", "==", normalizedPlate).where("status", "==", "active").limit(1));
    const activeSessByPlate = await transaction.get(db.collection("sessions")
      .where("plate", "==", normalizedPlate).where("status", "==", "active").limit(1));

    if (!lotDoc.exists) throw new HttpsError("not-found", "Bãi đỗ không tồn tại.");
    const userGuardIsActive = await guardPointsToActiveReservation(
      transaction, userGuard.data(), { scope: "user", value: uid }
    );
    const plateGuardIsActive = await guardPointsToActiveReservation(
      transaction, plateGuard.data(), { scope: "plate", value: normalizedPlate }
    );

    if (userGuardIsActive || plateGuardIsActive || !activeResByUid.empty || !activeResByPlate.empty) {
      throw new HttpsError("failed-precondition", "Bạn hoặc biển số xe này đang có một lượt giữ chỗ đang hoạt động.", {
        reason: "HAS_ACTIVE_RESERVATION",
      });
    }
    if (!activeSessByUid.empty || !activeSessByPlate.empty) {
      throw new HttpsError("failed-precondition", "Bạn hoặc biển số xe này đang có một phiên đỗ xe chưa hoàn tất tại bãi.", {
        reason: "HAS_ACTIVE_SESSION",
      });
    }

    const lotName = lotDoc.data()?.name || "Bãi đỗ xe";
    let targetSlotId = requestedSlotId;
    let slotRef: FirebaseFirestore.DocumentReference;
    let currentSlot: Record<string, unknown>;

    if (requestedSlotId) {
      slotRef = lotRef.collection("slots").doc(requestedSlotId);
      const slotDoc = await transaction.get(slotRef);
      const sData = slotDoc.data() || {};
      if (!slotDoc.exists || sData.status !== "available" || sData.sensorOccupied === true) {
        throw new HttpsError(
          "resource-exhausted",
          "Vị trí đỗ hiện không còn trống. Vui lòng chọn ô khác.",
          { reason: "RESOURCE_EXHAUSTED" }
        );
      }
      targetSlotId = slotDoc.id;
      currentSlot = sData;
    } else {
      const slotsSnap = await transaction.get(lotRef.collection("slots"));
      const candidates = slotsSnap.docs
        .map((d) => ({ ref: d.ref, id: d.id, data: d.data() || {} }))
        .filter((s) => s.data.status === "available" && s.data.sensorOccupied !== true)
        .sort((a, b) => a.id.localeCompare(b.id));

      if (candidates.length === 0) {
        throw new HttpsError("resource-exhausted", "Bãi đỗ hiện đã hết chỗ trống.", {
          reason: "RESOURCE_EXHAUSTED",
        });
      }
      targetSlotId = candidates[0].id;
      slotRef = candidates[0].ref;
      currentSlot = candidates[0].data;
    }

    const reservationVersion = nextReservationVersion(currentSlot);
    const response = { reservationId: resRef.id, slotId: targetSlotId, expiresAtMs, depositAmount: 0 };

    transaction.set(resRef, {
      uid,
      lotId,
      lotName,
      slotId: targetSlotId,
      reservationVersion,
      plate: normalizedPlate,
      plateDisplay: PlateUtils.formatDisplay(normalizedPlate),
      status: "active",
      createdAt: Timestamp.fromMillis(nowMs),
      expiresAt: Timestamp.fromMillis(expiresAtMs),
      remindedExpiring: false,
      extendCount: 0,
      maxExtendCount: BUSINESS_CONFIG.MAX_EXTEND_COUNT,
      depositAmount: 0,
      depositStatus: "none",
    });
    transaction.update(slotRef, {
      status: "reserved",
      reservationId: resRef.id,
      reservationVersion,
      updatedAt: FieldValue.serverTimestamp(),
    });
    const guard = { reservationId: resRef.id, reservationVersion, updatedAt: FieldValue.serverTimestamp() };
    transaction.set(userGuardRef, { ...guard, scope: "user", uid });
    transaction.set(plateGuardRef, { ...guard, scope: "plate", plate: normalizedPlate });
    transaction.set(requestRef, {
      uid,
      fingerprint: requestFingerprint,
      result: response,
      reservationId: resRef.id,
      createdAt: FieldValue.serverTimestamp(),
    });
    transaction.set(db.collection("outbox").doc(`reservation-created-audit-${resRef.id}`), {
      kind: "AUDIT", status: "RECORDED", type: "RESERVATION_CREATED", reservationId: resRef.id,
      uid, lotId, slotId: targetSlotId, reservationVersion, createdAt: FieldValue.serverTimestamp(),
    });
    enqueueNotification(transaction, db.collection("outbox").doc(`reservation-created-${resRef.id}`), {
      uid,
      data: {
        type: "RESERVATION_CREATED",
        reservationId: resRef.id,
        lotId,
        lotName,
        slotCode: targetSlotId,
        title: "Đặt chỗ thành công",
        body: `Bạn đã giữ chỗ ô ${targetSlotId} tại ${lotName}.`,
      },
      inbox: {
        title: "Đặt chỗ thành công",
        body: `Bạn đã giữ chỗ ô ${targetSlotId} tại ${lotName}.`,
        refId: resRef.id,
      },
    });
    return response;
  });

  return result;
});

export const cancelReservation = onCall({ region: REGION }, async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Vui lòng đăng nhập.");
  }
  const uid = request.auth.uid;
  const { reservationId } = request.data || {};

  if (!reservationId) {
    throw new HttpsError("invalid-argument", "Thiếu reservationId.");
  }

  const db = admin.firestore();
  const resRef = db.collection("reservations").doc(reservationId);

  await db.runTransaction(async (transaction) => {
    const resDoc = await transaction.get(resRef);
    if (!resDoc.exists) {
      throw new HttpsError("not-found", "Không tìm thấy lượt đặt chỗ.");
    }

    const resData = resDoc.data();
    if (resData?.uid !== uid) {
      throw new HttpsError("permission-denied", "Không có quyền huỷ lượt đặt chỗ này.");
    }

    if (resData?.status !== "active") {
      throw new HttpsError(
        "failed-precondition",
        `Không thể huỷ lượt đặt chỗ có trạng thái: ${resData?.status}`
      );
    }

    const slotRef = db
      .collection("lots")
      .doc(resData.lotId)
      .collection("slots")
      .doc(resData.slotId);
    const slotDoc = await transaction.get(slotRef);
    const guardIds = reservationGuardIds(resData.uid, resData.plate);
    const userGuardRef = db.collection("reservationGuards").doc(guardIds.user);
    const plateGuardRef = db.collection("reservationGuards").doc(guardIds.plate);
    const userGuard = await transaction.get(userGuardRef);
    const plateGuard = await transaction.get(plateGuardRef);
    const fence = { reservationId, reservationVersion: resData.reservationVersion };

    transaction.update(resRef, {
      status: "cancelled",
      depositStatus: "none",
      cancelledAt: FieldValue.serverTimestamp(),
    });

    if (slotDoc.exists && slotHasReservationFence(slotDoc.data() || {}, fence)) {
      transaction.update(slotRef, {
        status: "available",
        reservationId: null,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
    if (guardHasReservationFence(userGuard.data(), fence)) transaction.delete(userGuardRef);
    if (guardHasReservationFence(plateGuard.data(), fence)) transaction.delete(plateGuardRef);
    transaction.set(db.collection("outbox").doc(`reservation-cancelled-audit-${reservationId}`), {
      kind: "AUDIT", status: "RECORDED", type: "RESERVATION_CANCELLED", reservationId,
      uid,
      lotId: resData.lotId,
      slotId: resData.slotId,
      reservationVersion: resData.reservationVersion,
      createdAt: FieldValue.serverTimestamp(),
    });
    enqueueNotification(transaction, db.collection("outbox").doc(`reservation-cancelled-${reservationId}`), {
      uid,
      data: {
        type: "RESERVATION_CANCELLED",
        reservationId,
        lotId: String(resData.lotId || ""),
        lotName: String(resData.lotName || "Bãi đỗ xe"),
        slotCode: String(resData.slotId || ""),
        title: "Đã hủy đặt chỗ",
        body: `Lượt giữ chỗ ô ${resData.slotId || ""} tại ${resData.lotName || "bãi đỗ xe"} đã được hủy.`,
      },
      inbox: {
        title: "Đã hủy đặt chỗ",
        body: `Lượt giữ chỗ ô ${resData.slotId || ""} tại ${resData.lotName || "bãi đỗ xe"} đã được hủy.`,
        refId: reservationId,
      },
    });
  });

  return {
    refunded: false,
    refundAmount: 0,
    cancelled: true,
  };
});

export const extendReservation = onCall({ region: REGION }, async (request) => {
  if (!request.auth) {
    throw new HttpsError("unauthenticated", "Vui lòng đăng nhập.");
  }
  const uid = request.auth.uid;
  const { reservationId } = request.data || {};

  if (!reservationId) {
    throw new HttpsError("invalid-argument", "Thiếu reservationId.");
  }

  const db = admin.firestore();
  const resRef = db.collection("reservations").doc(reservationId);

  let newExpiresAtMs = 0;
  let newExtendCount = 0;

  await db.runTransaction(async (transaction) => {
    const resDoc = await transaction.get(resRef);
    if (!resDoc.exists) {
      throw new HttpsError("not-found", "Không tìm thấy lượt đặt chỗ.");
    }
    const data = resDoc.data();
    if (data?.uid !== uid) {
      throw new HttpsError("permission-denied", "Không có quyền gia hạn.");
    }
    if (data?.status !== "active") {
      throw new HttpsError("failed-precondition", "Lượt đặt chỗ không còn hoạt động.");
    }

    const extendCount = Number(data?.extendCount || 0);
    const maxExtendCount = Number(data?.maxExtendCount || BUSINESS_CONFIG.MAX_EXTEND_COUNT);
    if (extendCount >= maxExtendCount) {
      throw new HttpsError("failed-precondition", "Bạn đã đạt số lần gia hạn tối đa (1 lần).");
    }

    const currentExpiresMs = data?.expiresAt?.toMillis() || Date.now();
    if (Date.now() > currentExpiresMs) {
      throw new HttpsError("failed-precondition", "Lượt đặt chỗ đã hết hạn.");
    }

    newExpiresAtMs = currentExpiresMs + BUSINESS_CONFIG.EXTEND_DURATION_MINUTES * 60 * 1000;
    newExtendCount = extendCount + 1;

    transaction.update(resRef, {
      expiresAt: Timestamp.fromMillis(newExpiresAtMs),
      extendCount: newExtendCount,
      remindedExpiring: false, // Reset để nhắc lại ở 5 phút cuối mới
    });
  });

  return {
    expiresAtMs: newExpiresAtMs,
    extendCount: newExtendCount,
  };
});

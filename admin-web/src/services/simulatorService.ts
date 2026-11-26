import {
  addDoc,
  collection,
  doc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from "firebase/firestore";
import { getDownloadURL, ref, uploadBytes } from "firebase/storage";
import { db, storage } from "../firebase";
import { Reservation, Session, Slot } from "../types";

export const SIM_LOT_ID = "lot_live_01";
export const SIM_DEVICE_ID = "ESP32_PARKING_01";

export interface VirtualDevicePatch {
  online?: boolean;
  barrierInOpen?: boolean;
  barrierOutOpen?: boolean;
  gateInState?: string;
  gateOutState?: string;
}

export interface GateInResult {
  outcome: "ALLOWED" | "WAIT_MANUAL" | "DENIED";
  plateNormalized?: string;
  assignedSlotId?: string;
  lcd: [string, string];
}

export interface GateOutResult {
  outcome: "ALLOWED" | "WAIT_MANUAL" | "BLOCKED_NO_EXIT_REQ";
  sessionId?: string;
  lcd: [string, string];
}

/**
 * Chuẩn hóa biển số khớp PlateUtils.normalize phía Cloud Functions.
 */
export function normalizePlate(raw: string): string {
  return (raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/**
 * Đồng bộ trạng thái phần cứng ảo lên Firestore (devices & lots).
 */
export async function syncVirtualDeviceState(patch: VirtualDevicePatch): Promise<void> {
  const now = serverTimestamp();
  const devicePayload: Record<string, any> = {
    id: SIM_DEVICE_ID,
    type: "gate_controller",
    lotId: SIM_LOT_ID,
    online: patch.online ?? true,
    simulator: true,
    lastSeen: now,
  };
  const lotPayload: Record<string, any> = {
    deviceOnline: patch.online ?? true,
    updatedAt: now,
  };

  if (patch.barrierInOpen !== undefined) {
    devicePayload.barrierInOpen = patch.barrierInOpen;
    lotPayload.barrierInOpen = patch.barrierInOpen;
  }
  if (patch.barrierOutOpen !== undefined) {
    devicePayload.barrierOutOpen = patch.barrierOutOpen;
    lotPayload.barrierOutOpen = patch.barrierOutOpen;
  }
  if (patch.gateInState !== undefined) {
    devicePayload.gateInState = patch.gateInState;
    lotPayload.gateInState = patch.gateInState;
  }
  if (patch.gateOutState !== undefined) {
    devicePayload.gateOutState = patch.gateOutState;
    lotPayload.gateOutState = patch.gateOutState;
  }

  await Promise.all([
    setDoc(doc(db, "devices", SIM_DEVICE_ID), devicePayload, { merge: true }),
    setDoc(doc(db, "lots", SIM_LOT_ID), lotPayload, { merge: true }),
  ]);
}

/**
 * Bật/tắt cảm biến vật thể IR của một ô đỗ trên bãi.
 * Cloud Function onSlotUpdated sẽ tự tính lại availableSlots của bãi.
 */
export async function toggleSlotSensor(slot: Slot, occupied: boolean): Promise<void> {
  const slotRef = doc(db, "lots", SIM_LOT_ID, "slots", slot.id);
  const now = serverTimestamp();

  if (occupied) {
    await updateDoc(slotRef, {
      sensorOccupied: true,
      status: "occupied",
      updatedAt: now,
    });
    return;
  }

  const hasReservation = Boolean(slot.reservationId);
  await updateDoc(slotRef, {
    sensorOccupied: false,
    status: hasReservation ? "reserved" : "available",
    ...(hasReservation ? {} : { plate: "", sessionId: "" }),
    updatedAt: now,
  });
}

/**
 * Upload ảnh biển số giả lập lên Firebase Storage Emulator để hiển thị thật trên Web & App.
 */
export async function uploadSimPlateImage(file: File, direction: "in" | "out"): Promise<string> {
  try {
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
    const storagePath = `captures/sim_${direction}_${Date.now()}_${safeName}`;
    const storageRef = ref(storage, storagePath);
    await uploadBytes(storageRef, file);
    return await getDownloadURL(storageRef);
  } catch (err) {
    console.warn("Không thể upload ảnh lên Storage Emulator:", err);
    return "";
  }
}

/**
 * Giả lập xe tiến tới Cổng VÀO.
 */
export async function simulateGateIn(params: {
  plateRaw: string;
  imageUrl?: string;
  slots: Slot[];
  reservations: Reservation[];
}): Promise<GateInResult> {
  const plateRaw = params.plateRaw.trim();
  const plateNormalized = normalizePlate(plateRaw);
  const imageUrl = params.imageUrl || "";

  // Trường hợp biển mờ / không đọc được -> tạo gateEvent pending_manual để Admin Web bật ManualGateModal
  if (!plateNormalized) {
    await addDoc(collection(db, "gateEvents"), {
      lotId: SIM_LOT_ID,
      deviceId: SIM_DEVICE_ID,
      direction: "in",
      plateRaw: "",
      plateNormalized: "",
      confidence: 0,
      decision: "WAIT_MANUAL",
      denyReason: "UNRECOGNIZED_PLATE",
      status: "pending_manual",
      imageUrl,
      serverTs: serverTimestamp(),
      source: "web_simulator",
    });

    return {
      outcome: "WAIT_MANUAL",
      lcd: ["KHONG RO BIEN SO", "CHO WEB DUYET.."],
    };
  }

  const nowMs = Date.now();
  const matchedReservation = params.reservations.find((r) => {
    if (r.status !== "active") return false;
    if (normalizePlate(r.plate) !== plateNormalized) return false;
    const expMs = r.expiresAt?.toMillis ? r.expiresAt.toMillis() : 0;
    return !expMs || expMs > nowMs;
  });

  const matchedReservationId = matchedReservation?.id || null;
  const assignedSlotId = matchedReservation?.slotId || "";
  const hasFreeSlot = params.slots.some((s) => s.status === "available" && !s.sensorOccupied);

  // Kiểm tra đầy bãi (vẫn cho qua nếu xe đã có lượt đặt chỗ khớp)
  if (!matchedReservationId && !hasFreeSlot) {
    return {
      outcome: "DENIED",
      plateNormalized,
      lcd: ["BAI DA DAY!", "VUI LONG QUAY LAI"],
    };
  }

  await addDoc(collection(db, "gateEvents"), {
    lotId: SIM_LOT_ID,
    deviceId: SIM_DEVICE_ID,
    direction: "in",
    plateRaw,
    plateNormalized,
    confidence: 0.99,
    decision: "ALLOW",
    status: "pending",
    assignedSlotId,
    matchedReservationId,
    imageUrl,
    serverTs: serverTimestamp(),
    source: "web_simulator",
  });

  return {
    outcome: "ALLOWED",
    plateNormalized,
    assignedSlotId,
    lcd: [assignedSlotId ? `MOI VAO -> O ${assignedSlotId}` : "MOI VAO BAI", plateNormalized],
  };
}

/**
 * Giả lập xe tiến tới Cổng RA.
 */
export async function simulateGateOut(params: {
  plateRaw: string;
  imageUrl?: string;
  activeSessions: Session[];
}): Promise<GateOutResult> {
  const plateRaw = params.plateRaw.trim();
  const plateNormalized = normalizePlate(plateRaw);
  const imageUrl = params.imageUrl || "";

  if (!plateNormalized) {
    await addDoc(collection(db, "gateEvents"), {
      lotId: SIM_LOT_ID,
      deviceId: SIM_DEVICE_ID,
      direction: "out",
      plateRaw: "",
      plateNormalized: "",
      confidence: 0,
      decision: "WAIT_MANUAL",
      denyReason: "UNRECOGNIZED_PLATE",
      status: "pending_manual",
      imageUrl,
      serverTs: serverTimestamp(),
      source: "web_simulator",
    });

    return {
      outcome: "WAIT_MANUAL",
      lcd: ["KHONG RO BIEN SO", "CHO WEB DUYET.."],
    };
  }

  const matchedSession = params.activeSessions.find(
    (s) => normalizePlate(s.plate) === plateNormalized
  );

  // Quét nhầm biển số không có phiên active trong bãi -> đưa về pending_manual (PLATE_NOT_IN_LOT)
  if (!matchedSession) {
    await addDoc(collection(db, "gateEvents"), {
      lotId: SIM_LOT_ID,
      deviceId: SIM_DEVICE_ID,
      direction: "out",
      plateRaw,
      plateNormalized,
      confidence: 0.99,
      decision: "WAIT_MANUAL",
      denyReason: "PLATE_NOT_IN_LOT",
      status: "pending_manual",
      imageUrl,
      serverTs: serverTimestamp(),
      source: "web_simulator",
    });

    return {
      outcome: "WAIT_MANUAL",
      lcd: ["XE KHONG CO TRONG", "BAI - CHO DUYET"],
    };
  }

  const nowMs = Date.now();
  const exitReqExpMs = matchedSession.exitRequestExpiresAt?.toMillis
    ? matchedSession.exitRequestExpiresAt.toMillis()
    : 0;
  const hasValidExitRequest =
    matchedSession.exitRequested === true && (!exitReqExpMs || exitReqExpMs > nowMs);

  // Chưa gửi yêu cầu ra trên App Android -> DENY + bật waitingAtExitGate + FCM nhắc chủ xe
  if (!hasValidExitRequest) {
    await addDoc(collection(db, "gateEvents"), {
      lotId: SIM_LOT_ID,
      deviceId: SIM_DEVICE_ID,
      direction: "out",
      plateRaw,
      plateNormalized,
      confidence: 0.99,
      decision: "DENY",
      denyReason: "NO_EXIT_REQUEST",
      status: "denied",
      sessionId: matchedSession.id,
      imageUrl,
      serverTs: serverTimestamp(),
      source: "web_simulator",
    });

    return {
      outcome: "BLOCKED_NO_EXIT_REQ",
      sessionId: matchedSession.id,
      lcd: ["CHUA YEU CAU RA", "MO APP XAC NHAN"],
    };
  }

  // Đã gửi yêu cầu ra hợp lệ -> ALLOW -> onGateEventCreated tự đóng phiên & tính phí
  await addDoc(collection(db, "gateEvents"), {
    lotId: SIM_LOT_ID,
    deviceId: SIM_DEVICE_ID,
    direction: "out",
    plateRaw,
    plateNormalized,
    confidence: 0.99,
    decision: "ALLOW",
    status: "pending",
    sessionId: matchedSession.id,
    imageUrl,
    serverTs: serverTimestamp(),
    source: "web_simulator",
  });

  return {
    outcome: "ALLOWED",
    sessionId: matchedSession.id,
    lcd: ["TAM BIET <<", plateNormalized],
  };
}

/**
 * Xóa cờ waitingAtExitGate trên các phiên active khi xe lùi khỏi Cổng RA.
 */
export async function backoutExitGate(activeSessions: Session[]): Promise<number> {
  const waitingList = activeSessions.filter((s) => s.waitingAtExitGate === true);
  await Promise.all(
    waitingList.map((s) =>
      updateDoc(doc(db, "sessions", s.id), {
        waitingAtExitGate: false,
      })
    )
  );
  return waitingList.length;
}

/**
 * Xác nhận đã nhận & thực thi lệnh điều khiển cổng từ deviceCommands.
 */
export async function ackDeviceCommand(
  commandId: string,
  status: "sent" | "executed" | "failed" = "sent"
): Promise<void> {
  await updateDoc(doc(db, "deviceCommands", commandId), {
    status,
    executedAt: serverTimestamp(),
  });
}

/**
 * Đặt lại toàn bộ cảm biến 4 ô & đưa 2 cổng về trạng thái đóng IDLE.
 */
export async function resetParkingLotSensors(slots: Slot[]): Promise<void> {
  const now = serverTimestamp();
  await Promise.all(
    slots.map((slot) => {
      const hasReservation = Boolean(slot.reservationId);
      return updateDoc(doc(db, "lots", SIM_LOT_ID, "slots", slot.id), {
        sensorOccupied: false,
        status: hasReservation ? "reserved" : "available",
        ...(hasReservation ? {} : { plate: "", sessionId: "" }),
        updatedAt: now,
      });
    })
  );

  await syncVirtualDeviceState({
    online: true,
    barrierInOpen: false,
    barrierOutOpen: false,
    gateInState: "IDLE",
    gateOutState: "IDLE",
  });
}

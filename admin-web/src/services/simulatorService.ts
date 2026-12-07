import { getDownloadURL, ref, uploadBytes } from "firebase/storage";
import { apiJson, parkingApi } from "../api/parkingApi";
import { storage } from "../firebase";
import { toMillis } from "../utils/time";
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

export function normalizePlate(raw: string): string {
  return (raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function eventId(): string {
  return crypto.randomUUID();
}

async function submitGateEvent(event: Record<string, unknown>) {
  return parkingApi<Record<string, unknown>>(
    "/api/v1/admin/gate-events",
    apiJson("POST", event)
  );
}

export async function syncVirtualDeviceState(patch: VirtualDevicePatch): Promise<void> {
  await parkingApi(
    `/api/v1/admin/lots/${encodeURIComponent(SIM_LOT_ID)}/device-state`,
    apiJson("PATCH", { deviceId: SIM_DEVICE_ID, simulator: true, ...patch })
  );
}

export async function toggleSlotSensor(slot: Slot, occupied: boolean): Promise<void> {
  await parkingApi(
    `/api/v1/admin/lots/${encodeURIComponent(SIM_LOT_ID)}/slots/${encodeURIComponent(slot.id)}/sensor`,
    apiJson("POST", { occupied })
  );
}

export async function uploadSimPlateImage(
  file: File,
  direction: "in" | "out"
): Promise<string> {
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
  const storagePath = `captures/sim_${direction}_${Date.now()}_${safeName}`;
  const storageRef = ref(storage, storagePath);
  await uploadBytes(storageRef, file);
  return getDownloadURL(storageRef);
}

export async function simulateGateIn(params: {
  plateRaw: string;
  imageUrl?: string;
  slots: Slot[];
  reservations: Reservation[];
}): Promise<GateInResult> {
  const plateRaw = params.plateRaw.trim();
  const plateNormalized = normalizePlate(plateRaw);
  const imageUrl = params.imageUrl || "";
  if (!plateNormalized) {
    await submitGateEvent({
      id: eventId(),
      lotId: SIM_LOT_ID,
      deviceId: SIM_DEVICE_ID,
      direction: "in",
      plateRaw: "",
      plateNormalized: "",
      confidence: 0,
      decision: "WAIT_MANUAL",
      denyReason: "UNRECOGNIZED_PLATE",
      imageUrl,
      source: "web_simulator",
    });
    return { outcome: "WAIT_MANUAL", lcd: ["KHONG RO BIEN SO", "CHO WEB DUYET.."] };
  }

  const nowMs = Date.now();
  const matchedReservation = params.reservations.find(reservation =>
    reservation.status === "active" &&
    normalizePlate(reservation.plate) === plateNormalized &&
    (!toMillis(reservation.expiresAt) || toMillis(reservation.expiresAt) > nowMs)
  );
  const matchedReservationId = matchedReservation?.id;
  const assignedSlotId = matchedReservation?.slotId;
  const hasFreeSlot = params.slots.some(slot =>
    slot.status === "available" && !slot.sensorOccupied
  );
  if (!matchedReservationId && !hasFreeSlot) {
    return {
      outcome: "DENIED",
      plateNormalized,
      lcd: ["BAI DA DAY!", "VUI LONG QUAY LAI"],
    };
  }

  const result = await submitGateEvent({
    id: eventId(),
    lotId: SIM_LOT_ID,
    deviceId: SIM_DEVICE_ID,
    direction: "in",
    plateRaw,
    plateNormalized,
    confidence: 0.99,
    decision: "ALLOW",
    assignedSlotId,
    matchedReservationId,
    imageUrl,
    source: "web_simulator",
  });
  if (result.decision !== "accepted") {
    return {
      outcome: "DENIED",
      plateNormalized,
      lcd: ["KHONG THE VAO BAI", "VUI LONG THU LAI"],
    };
  }
  const actualSlotId = String(result.assignedSlotId || assignedSlotId || "");
  return {
    outcome: "ALLOWED",
    plateNormalized,
    assignedSlotId: actualSlotId,
    lcd: [actualSlotId ? `MOI VAO -> O ${actualSlotId}` : "MOI VAO BAI", plateNormalized],
  };
}

export async function simulateGateOut(params: {
  plateRaw: string;
  imageUrl?: string;
  activeSessions: Session[];
}): Promise<GateOutResult> {
  const plateRaw = params.plateRaw.trim();
  const plateNormalized = normalizePlate(plateRaw);
  const imageUrl = params.imageUrl || "";
  if (!plateNormalized) {
    await submitGateEvent({
      id: eventId(),
      lotId: SIM_LOT_ID,
      deviceId: SIM_DEVICE_ID,
      direction: "out",
      plateRaw: "",
      plateNormalized: "",
      confidence: 0,
      decision: "WAIT_MANUAL",
      denyReason: "UNRECOGNIZED_PLATE",
      imageUrl,
      source: "web_simulator",
    });
    return { outcome: "WAIT_MANUAL", lcd: ["KHONG RO BIEN SO", "CHO WEB DUYET.."] };
  }

  const session = params.activeSessions.find(
    active => normalizePlate(active.plate) === plateNormalized
  );
  if (!session) {
    await submitGateEvent({
      id: eventId(),
      lotId: SIM_LOT_ID,
      deviceId: SIM_DEVICE_ID,
      direction: "out",
      plateRaw,
      plateNormalized,
      confidence: 0.99,
      decision: "WAIT_MANUAL",
      denyReason: "PLATE_NOT_IN_LOT",
      imageUrl,
      source: "web_simulator",
    });
    return { outcome: "WAIT_MANUAL", lcd: ["XE KHONG CO TRONG", "BAI - CHO DUYET"] };
  }

  const hasValidExitRequest = session.exitRequested === true &&
    (!toMillis(session.exitRequestExpiresAt) || toMillis(session.exitRequestExpiresAt) > Date.now());
  if (!hasValidExitRequest) {
    await submitGateEvent({
      id: eventId(),
      lotId: SIM_LOT_ID,
      deviceId: SIM_DEVICE_ID,
      direction: "out",
      plateRaw,
      plateNormalized,
      confidence: 0.99,
      decision: "DENY",
      denyReason: "NO_EXIT_REQUEST",
      sessionId: session.id,
      imageUrl,
      source: "web_simulator",
    });
    return {
      outcome: "BLOCKED_NO_EXIT_REQ",
      sessionId: session.id,
      lcd: ["CHUA YEU CAU RA", "MO APP XAC NHAN"],
    };
  }

  const result = await submitGateEvent({
    id: eventId(),
    lotId: SIM_LOT_ID,
    deviceId: SIM_DEVICE_ID,
    direction: "out",
    plateRaw,
    plateNormalized,
    confidence: 0.99,
    decision: "ALLOW",
    sessionId: session.id,
    imageUrl,
    source: "web_simulator",
  });
  if (result.decision !== "accepted") {
    return {
      outcome: "WAIT_MANUAL",
      sessionId: session.id,
      lcd: ["KHONG THE XU LY", "CHO WEB DUYET"],
    };
  }
  return { outcome: "ALLOWED", sessionId: session.id, lcd: ["TAM BIET <<", plateNormalized] };
}

export async function backoutExitGate(activeSessions: Session[]): Promise<number> {
  const waiting = activeSessions.filter(session => session.waitingAtExitGate);
  await Promise.all(waiting.map(session =>
    parkingApi(
      `/api/v1/admin/sessions/${encodeURIComponent(session.id)}/exit-gate`,
      apiJson("PATCH")
    )
  ));
  return waiting.length;
}

export async function ackDeviceCommand(
  commandId: string,
  status: "sent" | "executed" | "failed" = "sent"
): Promise<void> {
  await parkingApi(
    `/api/v1/admin/device-commands/${encodeURIComponent(commandId)}`,
    apiJson("PATCH", { status })
  );
}

export async function resetParkingLotSensors(slots: Slot[]): Promise<void> {
  await Promise.all(slots.map(slot =>
    parkingApi(
      `/api/v1/admin/lots/${encodeURIComponent(SIM_LOT_ID)}/slots/${encodeURIComponent(slot.id)}/sensor`,
      apiJson("POST", { occupied: false })
    )
  ));
  await syncVirtualDeviceState({
    online: true,
    barrierInOpen: false,
    barrierOutOpen: false,
    gateInState: "IDLE",
    gateOutState: "IDLE",
  });
}

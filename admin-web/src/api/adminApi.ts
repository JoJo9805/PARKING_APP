import { apiJson, parkingApi } from "./parkingApi";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function errorMessage(error: unknown): string {
  if (isRecord(error) && typeof error.message === "string") return error.message;
  return "Yêu cầu quản trị không thành công.";
}

async function adminRequest<T>(path: string, init: RequestInit): Promise<T> {
  try {
    return await parkingApi<T>(path, init);
  } catch (error) {
    throw new Error(errorMessage(error));
  }
}

export const adminApi = {
  openGate(deviceId?: string, direction: "in" | "out" = "in", action: "OPEN_GATE" | "CLOSE_GATE" = "OPEN_GATE") {
    return adminRequest<{ commandId: string }>(
      "/api/v1/admin/device-commands",
      apiJson("POST", {
        deviceId: deviceId || "ESP32_PARKING_01",
        action,
        payload: {
          direction,
          reason: action === "CLOSE_GATE" ? "admin_manual_close" : "admin_manual_open",
        },
      })
    );
  },

  correctPlate(
    gateEventId: string,
    newPlateDisplay: string,
    options?: {
      sessionId?: string;
      imageUrl?: string;
      cropImageUrl?: string;
      openGate?: boolean;
    }
  ) {
    return adminRequest<{
      plateDisplay: string;
      assignedSlotId?: string;
      fee?: number;
      gateOpened?: boolean;
    }>(
      `/api/v1/admin/gate-events/${encodeURIComponent(gateEventId)}/correct`,
      apiJson("POST", { newPlateDisplay, ...options })
    );
  },

  dismissGateEvent(gateEventId: string, reason?: string) {
    return adminRequest<{ ok: boolean }>(
      `/api/v1/admin/gate-events/${encodeURIComponent(gateEventId)}/dismiss`,
      apiJson("POST", { reason })
    );
  },

  async recaptureGate(gateEventId: string, direction: "in" | "out"): Promise<{
    imageUrl?: string | null;
    cropImageUrl?: string | null;
    plateRaw: string;
    plateNormalized: string;
    plateDisplay: string;
    confidence: number;
    isValid: boolean;
    latencyMs: number;
  }> {
    const response = await fetch("http://127.0.0.1:8000/debug/recapture-gate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gateEventId, direction: direction.toUpperCase() }),
    });
    const body = await response.json();
    if (!response.ok) {
      throw new Error(body.detail || "Không thể chụp lại ảnh từ Camera IP.");
    }
    return body;
  },

  closeSession(params: {
    sessionId: string;
    exitTimeMs?: number;
    waiveFee?: boolean;
    closeReason?: string;
  }) {
    return adminRequest<{
      fee: number;
      amountCharged: number;
      depositRefund: number;
      invoiceId: string;
    }>(
      `/api/v1/admin/sessions/${encodeURIComponent(params.sessionId)}/close`,
      apiJson("POST", {
        exitTimeMs: params.exitTimeMs,
        waiveFee: params.waiveFee,
        closeReason: params.closeReason,
      })
    );
  },

  adjustBalance(targetUid: string, deltaAmount: number, reason?: string) {
    return adminRequest<{ balanceAfter: number; transactionId: string }>(
      `/api/v1/admin/users/${encodeURIComponent(targetUid)}/wallet-adjustments`,
      apiJson("POST", { deltaAmount, reason })
    );
  },

  refundDeposit(reservationId: string, reason?: string) {
    return adminRequest<{ balanceAfter: number; transactionId: string }>(
      `/api/v1/admin/reservations/${encodeURIComponent(reservationId)}/refund-deposit`,
      apiJson("POST", { reason })
    );
  },

  createReservation(params: {
    plateDisplay: string;
    lotId?: string;
    slotId?: string;
    holdMinutes?: number;
  }) {
    return adminRequest<{
      reservationId: string;
      slotId: string;
      plateDisplay: string;
      expiresAtMs: number;
    }>("/api/v1/admin/reservations", apiJson("POST", params));
  },

  cancelReservation(reservationId: string, reason?: string) {
    return adminRequest<{ reservationId: string; slotId: string; refundedAmount: number }>(
      `/api/v1/admin/reservations/${encodeURIComponent(reservationId)}/cancel`,
      apiJson("POST", { reason })
    );
  },
};

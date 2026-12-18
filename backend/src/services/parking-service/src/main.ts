import { createHash, randomUUID } from "node:crypto";
import Fastify, { type FastifyRequest } from "fastify";
import { z } from "zod";
import { calculateParkingFee } from "./parkingFee.js";
import {
  acquireAdvisoryLocks,
  HttpError,
  insertAuditEvent,
  insertOutbox,
  migrate,
  pool,
  registerCommonHooks,
  registerHealthRoutes,
  requireAdmin,
  requireUser,
  startOutboxPublisher,
  withTransaction,
} from "../../../common/src/index.js";

const port = Number(process.env.PORT || 8081);
const app = Fastify({ logger: true, bodyLimit: 10 * 1024 });
registerCommonHooks(app);

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new HttpError(400, "INVALID_ARGUMENT", parsed.error.message);
  }
  return parsed.data;
}

async function ensureUserWithClient(
  client: import("pg").PoolClient,
  uid: string,
  email: string | null,
  displayName?: string
): Promise<void> {
  await client.query(
    `INSERT INTO users(uid, email, display_name)
     VALUES($1, $2, $3)
     ON CONFLICT(uid) DO UPDATE SET
       email = COALESCE(EXCLUDED.email, users.email),
       display_name = CASE WHEN EXCLUDED.display_name = '' THEN users.display_name ELSE EXCLUDED.display_name END,
       updated_at = now()`,
    [uid, email, displayName?.trim() || ""]
  );
}

function requestIdFrom(request: FastifyRequest, bodyRequestId?: string): string {
  const headerId = request.headers["idempotency-key"];
  const value = typeof headerId === "string" ? headerId : bodyRequestId;
  const parsed = z.string().uuid().safeParse(value);
  if (!parsed.success) {
    throw new HttpError(400, "MISSING_IDEMPOTENCY_KEY", "Thiếu requestId UUID hoặc Idempotency-Key.");
  }
  return parsed.data;
}

function userLock(uid: string): string {
  return `reservation:user:${uid}`;
}

function plateLock(plate: string): string {
  return `reservation:plate:${plate}`;
}

async function ensureUser(uid: string, email: string | null, displayName?: string): Promise<void> {
  await pool.query(
    `INSERT INTO users(uid, email, display_name)
     VALUES($1, $2, $3)
     ON CONFLICT(uid) DO UPDATE SET
       email = COALESCE(EXCLUDED.email, users.email),
       display_name = CASE WHEN EXCLUDED.display_name = '' THEN users.display_name ELSE EXCLUDED.display_name END,
       updated_at = now()`,
    [uid, email, displayName?.trim() || ""]
  );
}

async function refreshAvailableSlots(
  client: import("pg").PoolClient,
  lotId: string
): Promise<void> {
  await client.query(
    `UPDATE lots SET available_slots = (
       SELECT count(*)::integer FROM slots
       WHERE lot_id = $1 AND status = 'available' AND sensor_occupied = false
     ), updated_at = now()
     WHERE id = $1`,
    [lotId]
  );
}

async function releaseReservation(
  client: import("pg").PoolClient,
  reservation: {
    id: string;
    uid: string | null;
    plate: string;
    lot_id: string;
    slot_id: string;
    reservation_version: number;
    lot_name: string;
  },
  status: "cancelled" | "expired",
  actorUid: string | null = null
): Promise<void> {
  const slot = await client.query(
    `SELECT status, reservation_id, reservation_version
     FROM slots WHERE lot_id = $1 AND id = $2 FOR UPDATE`,
    [reservation.lot_id, reservation.slot_id]
  );
  if (
    slot.rows[0]?.status === "reserved" &&
    slot.rows[0].reservation_id === reservation.id &&
    slot.rows[0].reservation_version === reservation.reservation_version
  ) {
    await client.query(
      `UPDATE slots SET status = 'available', reservation_id = NULL,
       updated_at = now() WHERE lot_id = $1 AND id = $2`,
      [reservation.lot_id, reservation.slot_id]
    );
    await refreshAvailableSlots(client, reservation.lot_id);
  }
  await client.query(
    `DELETE FROM reservation_guards
     WHERE reservation_id = $1 AND reservation_version = $2`,
    [reservation.id, reservation.reservation_version]
  );
  await insertAuditEvent(
    client,
    status === "cancelled" ? "RESERVATION_CANCELLED" : "RESERVATION_EXPIRED",
    "reservation",
    reservation.id,
    actorUid,
    {
      uid: reservation.uid,
      lotId: reservation.lot_id,
      slotId: reservation.slot_id,
      reservationVersion: reservation.reservation_version,
    }
  );
  const eventType = status === "cancelled" ? "RESERVATION_CANCELLED" : "RESERVATION_EXPIRED";
  await insertOutbox(client, eventType, {
    uid: reservation.uid,
    reservationId: reservation.id,
    lotId: reservation.lot_id,
    lotName: reservation.lot_name,
    slotCode: reservation.slot_id,
    title: status === "cancelled" ? "Đã hủy đặt chỗ" : "Hết hạn giữ chỗ",
    body: `Lượt giữ chỗ ô ${reservation.slot_id} tại ${reservation.lot_name} đã ${status === "cancelled" ? "được hủy" : "hết hạn"}.`,
  });
}

registerHealthRoutes(app);
app.get("/ready", async (_request, reply) => {
  await pool.query("SELECT 1");
  return reply.send({ status: "ready" });
});
app.get("/api/v1/time", async () => ({ nowMs: Date.now() }));

app.get("/api/v1/lots", async () => {
  const result = await pool.query(
    `SELECT id, name, address, latitude, longitude, available_slots AS "availableSlots",
            total_slots AS "totalSlots", price_per_block AS "pricePerBlock",
            block_minutes AS "blockMinutes", grace_minutes AS "graceMinutes",
            device_id AS "deviceId", status,
            (extract(epoch from updated_at) * 1000)::bigint AS "updatedAt",
            photos, is_live AS "isLive", device_online AS "deviceOnline",
            deposit_amount AS "depositAmount", free_cancel_minutes AS "freeCancelMinutes",
            hold_duration_minutes AS "holdDurationMinutes", max_extend_count AS "maxExtendCount",
            vehicle_types AS "vehicleTypes", has_roof AS "hasRoof", has_ev AS "hasEv",
            open_hours AS "openHours", rating, rating_count AS "ratingCount",
            barrier_open AS "barrierOpen", barrier_in_open AS "barrierInOpen",
            barrier_out_open AS "barrierOutOpen", gate_in_state AS "gateInState",
            gate_out_state AS "gateOutState"
     FROM lots ORDER BY name`
  );
  return { items: result.rows };
});

app.get<{ Params: { lotId: string } }>("/api/v1/lots/:lotId", async request => {
  const result = await pool.query(
    `SELECT id, name, address, latitude, longitude, available_slots AS "availableSlots",
            total_slots AS "totalSlots", price_per_block AS "pricePerBlock",
            block_minutes AS "blockMinutes", grace_minutes AS "graceMinutes",
            device_id AS "deviceId", status,
            (extract(epoch from updated_at) * 1000)::bigint AS "updatedAt",
            photos, is_live AS "isLive", device_online AS "deviceOnline",
            deposit_amount AS "depositAmount", free_cancel_minutes AS "freeCancelMinutes",
            hold_duration_minutes AS "holdDurationMinutes", max_extend_count AS "maxExtendCount",
            vehicle_types AS "vehicleTypes", has_roof AS "hasRoof", has_ev AS "hasEv",
            open_hours AS "openHours", rating, rating_count AS "ratingCount",
            barrier_open AS "barrierOpen", barrier_in_open AS "barrierInOpen",
            barrier_out_open AS "barrierOutOpen", gate_in_state AS "gateInState",
            gate_out_state AS "gateOutState"
     FROM lots WHERE id = $1`,
    [request.params.lotId]
  );
  if (!result.rowCount) throw new HttpError(404, "LOT_NOT_FOUND", "Bãi đỗ không tồn tại.");
  return result.rows[0];
});

app.get<{ Params: { lotId: string } }>("/api/v1/lots/:lotId/slots", async request => {
  const result = await pool.query(
    `SELECT id, zone, sensor_occupied AS "sensorOccupied", status,
            reservation_id AS "reservationId", session_id AS "sessionId",
            (extract(epoch from updated_at) * 1000)::bigint AS "updatedAt"
     FROM slots WHERE lot_id = $1 ORDER BY id`,
    [request.params.lotId]
  );
  return { items: result.rows };
});

app.get("/api/v1/users/me", async request => {
  const principal = requireUser(request);
  await ensureUser(principal.uid, principal.email);
  const result = await pool.query(
    `SELECT uid, email, display_name AS "displayName", wallet_balance AS "walletBalance",
            default_vehicle_id AS "defaultVehicleId",
            default_planned_duration_min AS "defaultPlannedDurationMin", locale,
            (extract(epoch from created_at) * 1000)::bigint AS "createdAt"
     FROM users WHERE uid = $1`,
    [principal.uid]
  );
  return result.rows[0];
});

app.patch("/api/v1/users/me", async request => {
  const principal = requireUser(request);
  const body = parseBody(z.object({
    displayName: z.string().trim().min(1).max(100).optional(),
    defaultVehicleId: z.string().max(20).nullable().optional(),
    defaultPlannedDurationMin: z.number().int().min(15).max(1440).optional(),
    locale: z.enum(["vi", "en"]).optional(),
  }).strict(), request.body);
  await ensureUser(principal.uid, principal.email);
  const result = await pool.query(
    `UPDATE users SET
       display_name = COALESCE($2, display_name),
       default_vehicle_id = CASE WHEN $3::boolean THEN $4 ELSE default_vehicle_id END,
       default_planned_duration_min = COALESCE($5, default_planned_duration_min),
       locale = COALESCE($6, locale),
       updated_at = now()
     WHERE uid = $1
     RETURNING uid, email, display_name AS "displayName", wallet_balance AS "walletBalance",
       default_vehicle_id AS "defaultVehicleId",
       default_planned_duration_min AS "defaultPlannedDurationMin", locale`,
    [
      principal.uid,
      body.displayName ?? null,
      Object.prototype.hasOwnProperty.call(body, "defaultVehicleId"),
      body.defaultVehicleId ?? null,
      body.defaultPlannedDurationMin ?? null,
      body.locale ?? null,
    ]
  );
  return result.rows[0];
});

app.get("/api/v1/vehicles/me", async request => {
  const principal = requireUser(request);
  const result = await pool.query(
    `SELECT plate AS "plateNormalized", plate_display AS "plateDisplay", type, nickname,
       (extract(epoch from created_at) * 1000)::bigint AS "createdAt"
     FROM vehicles WHERE owner_uid = $1 ORDER BY created_at DESC`,
    [principal.uid]
  );
  return { items: result.rows };
});

app.post("/api/v1/vehicles", async (request, reply) => {
  const principal = requireUser(request);
  const body = parseBody(z.object({
    plateDisplay: z.string().min(1).max(32),
    type: z.string().min(1).max(30),
    nickname: z.string().max(60).optional().default(""),
    setDefault: z.boolean().optional().default(false),
  }).strict(), request.body);
  const plate = body.plateDisplay.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!/^\d{2}[A-Z]\d{4,5}$/.test(plate)) {
    throw new HttpError(400, "INVALID_PLATE", "Biển số xe không hợp lệ.");
  }
  await ensureUser(principal.uid, principal.email);
  await withTransaction(async client => {
    const existing = await client.query("SELECT owner_uid FROM vehicles WHERE plate = $1 FOR UPDATE", [plate]);
    if (existing.rowCount && existing.rows[0].owner_uid !== principal.uid) {
      throw new HttpError(409, "PLATE_ALREADY_REGISTERED", "Biển số đã được tài khoản khác đăng ký.");
    }
    await client.query(
      `INSERT INTO vehicles(plate, owner_uid, plate_display, type, nickname)
       VALUES($1, $2, $3, $4, $5)
       ON CONFLICT(plate) DO UPDATE SET plate_display = EXCLUDED.plate_display,
         type = EXCLUDED.type, nickname = EXCLUDED.nickname`,
      [plate, principal.uid, body.plateDisplay, body.type, body.nickname]
    );
    if (body.setDefault) {
      await client.query("UPDATE users SET default_vehicle_id = $2 WHERE uid = $1", [principal.uid, plate]);
    }
  });
  return reply.code(201).send({ plateNormalized: plate, plateDisplay: body.plateDisplay });
});

app.delete<{ Params: { plate: string } }>("/api/v1/vehicles/:plate", async (request, reply) => {
  const principal = requireUser(request);
  const plate = request.params.plate.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const result = await pool.query(
    "DELETE FROM vehicles WHERE plate = $1 AND owner_uid = $2 RETURNING plate",
    [plate, principal.uid]
  );
  if (!result.rowCount) throw new HttpError(404, "VEHICLE_NOT_FOUND", "Không tìm thấy phương tiện.");
  await pool.query(
    "UPDATE users SET default_vehicle_id = NULL WHERE uid = $1 AND default_vehicle_id = $2",
    [principal.uid, plate]
  );
  return reply.code(204).send();
});

const createReservationSchema = z.object({
  lotId: z.string().trim().min(1).max(128),
  slotId: z.string().trim().max(128).nullable().optional(),
  plateNormalized: z.string().trim().min(1).max(32),
  requestId: z.string().uuid().optional(),
}).strict();

app.post("/api/v1/reservations", async (request, reply) => {
  const principal = requireUser(request);
  const body = parseBody(createReservationSchema, request.body);
  const requestId = requestIdFrom(request, body.requestId);
  const plate = body.plateNormalized.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!/^\d{2}[A-Z]\d{4,5}$/.test(plate)) {
    throw new HttpError(400, "INVALID_PLATE", "Biển số xe không hợp lệ.");
  }
  const fingerprint = createHash("sha256")
    .update(JSON.stringify({ lotId: body.lotId, slotId: body.slotId || null, plate }))
    .digest("hex");

  const result = await withTransaction(async client => {
    await acquireAdvisoryLocks(client, [userLock(principal.uid), plateLock(plate)]);
    await ensureUserWithClient(client, principal.uid, principal.email);
    const existing = await client.query(
      `SELECT request_fingerprint, result FROM idempotency_keys
       WHERE uid = $1 AND request_id = $2`,
      [principal.uid, requestId]
    );
    if (existing.rowCount) {
      if (existing.rows[0].request_fingerprint !== fingerprint) {
        throw new HttpError(409, "IDEMPOTENCY_KEY_REUSED", "requestId đã được dùng cho nội dung khác.");
      }
      return { result: existing.rows[0].result, replay: true };
    }

    const lot = await client.query("SELECT id, name FROM lots WHERE id = $1", [body.lotId]);
    if (!lot.rowCount) throw new HttpError(404, "LOT_NOT_FOUND", "Bãi đỗ không tồn tại.");
    await client.query(
      `DELETE FROM reservation_guards g
       WHERE ((g.scope = 'user' AND g.guard_key = $1)
          OR (g.scope = 'plate' AND g.guard_key = $2))
       AND NOT EXISTS (
         SELECT 1 FROM reservations r
         WHERE r.id = g.reservation_id AND r.status = 'active'
           AND r.reservation_version = g.reservation_version
           AND ((g.scope = 'user' AND r.uid = g.guard_key)
             OR (g.scope = 'plate' AND r.plate = g.guard_key))
       )`,
      [principal.uid, plate]
    );
    const activeReservation = await client.query(
      `SELECT id FROM reservations
       WHERE status = 'active' AND (uid = $1 OR plate = $2) LIMIT 1`,
      [principal.uid, plate]
    );
    if (activeReservation.rowCount) {
      throw new HttpError(409, "HAS_ACTIVE_RESERVATION", "Bạn hoặc biển số này đang có lượt giữ chỗ hoạt động.");
    }
    const activeSession = await client.query(
      `SELECT id FROM sessions
       WHERE status = 'active' AND (uid = $1 OR plate = $2) LIMIT 1`,
      [principal.uid, plate]
    );
    if (activeSession.rowCount) {
      throw new HttpError(409, "HAS_ACTIVE_SESSION", "Bạn hoặc biển số này đang có phiên đỗ chưa hoàn tất.");
    }

    const slot = body.slotId
      ? await client.query(
        `SELECT id, reservation_version FROM slots
         WHERE lot_id = $1 AND id = $2 AND status = 'available' AND sensor_occupied = false
         FOR UPDATE`,
        [body.lotId, body.slotId]
      )
      : await client.query(
        `SELECT id, reservation_version FROM slots
         WHERE lot_id = $1 AND status = 'available' AND sensor_occupied = false
         ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1`,
        [body.lotId]
      );
    if (!slot.rowCount) {
      throw new HttpError(409, "RESOURCE_EXHAUSTED", "Ô đỗ không còn khả dụng.");
    }

    const reservationId = randomUUID();
    const reservationVersion = Number(slot.rows[0].reservation_version || 0) + 1;
    const now = Date.now();
    const expiresAtMs = now + 15 * 60 * 1000;
    const lotName = lot.rows[0].name as string;
    const response = {
      reservationId,
      slotId: slot.rows[0].id as string,
      expiresAtMs,
      depositAmount: 0,
    };
    await client.query(
      `INSERT INTO reservations(
        id, uid, lot_id, lot_name, slot_id, reservation_version, plate, plate_display,
        status, created_at, expires_at, max_extend_count
      ) VALUES($1, $2, $3, $4, $5, $6, $7, $8, 'active', to_timestamp($9 / 1000.0), to_timestamp($10 / 1000.0), 1)`,
      [
        reservationId,
        principal.uid,
        body.lotId,
        lotName,
        response.slotId,
        reservationVersion,
        plate,
        body.plateNormalized,
        now,
        expiresAtMs,
      ]
    );
    await client.query(
      `UPDATE slots SET status = 'reserved', reservation_id = $3,
       reservation_version = $4, updated_at = now()
       WHERE lot_id = $1 AND id = $2`,
      [body.lotId, response.slotId, reservationId, reservationVersion]
    );
    await refreshAvailableSlots(client, body.lotId);
    await client.query(
      `INSERT INTO reservation_guards(scope, guard_key, reservation_id, reservation_version)
       VALUES('user', $1, $3, $4), ('plate', $2, $3, $4)`,
      [principal.uid, plate, reservationId, reservationVersion]
    );
    await client.query(
      `INSERT INTO idempotency_keys(uid, request_id, request_fingerprint, result, reservation_id)
       VALUES($1, $2, $3, $4::jsonb, $5)`,
      [principal.uid, requestId, fingerprint, JSON.stringify(response), reservationId]
    );
    await insertOutbox(client, "RESERVATION_CREATED", {
      uid: principal.uid,
      reservationId,
      lotId: body.lotId,
      lotName,
      slotCode: response.slotId,
      title: "Đặt chỗ thành công",
      body: `Bạn đã giữ chỗ ô ${response.slotId} tại ${lotName}.`,
    });
    await insertAuditEvent(
      client,
      "RESERVATION_CREATED",
      "reservation",
      reservationId,
      principal.uid,
      {
        lotId: body.lotId,
        slotId: response.slotId,
        plate,
        reservationVersion,
        expiresAtMs,
      }
    );
    return { result: response, replay: false };
  });

  return reply.code(result.replay ? 200 : 201).send(result.result);
});

app.get("/api/v1/reservations/me/active", async request => {
  const principal = requireUser(request);
  const result = await pool.query(
    `SELECT id, uid, lot_id AS "lotId", lot_name AS "lotName", slot_id AS "slotId",
      plate, plate_display AS "plateDisplay", status,
      (extract(epoch from created_at) * 1000)::bigint AS "createdAt",
      (extract(epoch from expires_at) * 1000)::bigint AS "expiresAt",
      reminded_expiring AS "remindedExpiring", extend_count AS "extendCount",
      max_extend_count AS "maxExtendCount", deposit_amount AS "depositAmount",
      deposit_status AS "depositStatus"
     FROM reservations WHERE uid = $1 AND status = 'active' LIMIT 1`,
    [principal.uid]
  );
  return { reservation: result.rows[0] || null };
});

app.get("/api/v1/reservations/me", async request => {
  const principal = requireUser(request);
  const result = await pool.query(
    `SELECT id, uid, lot_id AS "lotId", lot_name AS "lotName", slot_id AS "slotId",
      plate, plate_display AS "plateDisplay", status,
      (extract(epoch from created_at) * 1000)::bigint AS "createdAt",
      (extract(epoch from expires_at) * 1000)::bigint AS "expiresAt",
      reminded_expiring AS "remindedExpiring", extend_count AS "extendCount",
      max_extend_count AS "maxExtendCount", deposit_amount AS "depositAmount",
      deposit_status AS "depositStatus"
     FROM reservations WHERE uid = $1 ORDER BY created_at DESC LIMIT 100`,
    [principal.uid]
  );
  return { items: result.rows };
});

app.post<{ Params: { id: string } }>("/api/v1/reservations/:id/cancel", async (request, reply) => {
  const principal = requireUser(request);
  const first = await pool.query("SELECT uid, plate FROM reservations WHERE id = $1", [request.params.id]);
  if (!first.rowCount) throw new HttpError(404, "RESERVATION_NOT_FOUND", "Không tìm thấy lượt đặt chỗ.");
  if (first.rows[0].uid !== principal.uid && !principal.isAdmin) {
    throw new HttpError(403, "FORBIDDEN", "Không có quyền hủy lượt đặt chỗ này.");
  }
  const reason = parseBody(z.object({ reason: z.string().max(500).optional() }).strict(), request.body ?? {});
  await withTransaction(async client => {
    await acquireAdvisoryLocks(client, [
      ...(first.rows[0].uid ? [userLock(first.rows[0].uid)] : []),
      plateLock(first.rows[0].plate),
    ]);
    const result = await client.query(
      `SELECT id, uid, plate, lot_id, slot_id, lot_name, reservation_version, status
       FROM reservations WHERE id = $1 FOR UPDATE`,
      [request.params.id]
    );
    const reservation = result.rows[0];
    if (!reservation || reservation.status !== "active") {
      throw new HttpError(409, "RESERVATION_NOT_ACTIVE", "Lượt đặt chỗ không còn hoạt động.");
    }
    await client.query(
      `UPDATE reservations SET status = 'cancelled', cancel_reason = $2,
       cancelled_at = now() WHERE id = $1 AND status = 'active'`,
      [reservation.id, reason.reason || "User cancelled"]
    );
    await releaseReservation(client, reservation, "cancelled", principal.uid);
  });
  return reply.send({ cancelled: true, reservationId: request.params.id });
});

app.post<{ Params: { id: string } }>("/api/v1/reservations/:id/extend", async request => {
  const principal = requireUser(request);
  const result = await withTransaction(async client => {
    const reservation = await client.query(
      `SELECT uid, expires_at, extend_count, max_extend_count, status
       FROM reservations WHERE id = $1 FOR UPDATE`,
      [request.params.id]
    );
    const current = reservation.rows[0];
    if (!current) throw new HttpError(404, "RESERVATION_NOT_FOUND", "Không tìm thấy lượt đặt chỗ.");
    if (current.uid !== principal.uid) throw new HttpError(403, "FORBIDDEN", "Không có quyền gia hạn.");
    if (current.status !== "active") throw new HttpError(409, "RESERVATION_NOT_ACTIVE", "Lượt đặt chỗ không còn hoạt động.");
    if (Number(current.extend_count) >= Number(current.max_extend_count)) {
      throw new HttpError(409, "MAX_EXTEND_REACHED", "Đã đạt số lần gia hạn tối đa.");
    }
    if (new Date(current.expires_at as string).getTime() <= Date.now()) {
      throw new HttpError(409, "RESERVATION_EXPIRED", "Lượt đặt chỗ đã hết hạn.");
    }
    const updated = await client.query(
      `UPDATE reservations SET expires_at = expires_at + interval '15 minutes',
        extend_count = extend_count + 1, reminded_expiring = false
       WHERE id = $1 AND status = 'active'
       RETURNING (extract(epoch from expires_at) * 1000)::bigint AS "expiresAtMs",
         extend_count AS "extendCount"`,
      [request.params.id]
    );
    return updated.rows[0];
  });
  return result;
});

app.get("/api/v1/sessions/me/active", async request => {
  const principal = requireUser(request);
  const result = await pool.query(
    `SELECT id, uid, plate, plate_display AS "plateDisplay", lot_id AS "lotId",
       lot_name AS "lotName", assigned_slot_id AS "assignedSlotId",
       actual_slot_id AS "actualSlotId", reservation_id AS "reservationId",
       status, (extract(epoch from entry_time) * 1000)::bigint AS "entryTime",
       (extract(epoch from exit_time) * 1000)::bigint AS "exitTime",
       (extract(epoch from planned_end_time) * 1000)::bigint AS "plannedEndTime",
       reminded_long_parking AS "remindedLongParking", duration_min AS "durationMin",
       fee, deposit_applied AS "depositApplied", deposit_refund AS "depositRefund",
       amount_charged AS "amountCharged", entry_image_url AS "entryImageUrl",
       exit_image_url AS "exitImageUrl", flags, transaction_id AS "transactionId",
       exit_requested AS "exitRequested",
       (extract(epoch from exit_requested_at) * 1000)::bigint AS "exitRequestedAt",
       (extract(epoch from exit_request_expires_at) * 1000)::bigint AS "exitRequestExpiresAt",
       waiting_at_exit_gate AS "waitingAtExitGate",
       (extract(epoch from waiting_at_exit_gate_at) * 1000)::bigint AS "waitingAtExitGateAt"
     FROM sessions WHERE uid = $1 AND status = 'active' LIMIT 1`,
    [principal.uid]
  );
  return { session: result.rows[0] || null };
});

app.get("/api/v1/sessions/me", async request => {
  const principal = requireUser(request);
  const result = await pool.query(
    `SELECT id, uid, plate, plate_display AS "plateDisplay", lot_id AS "lotId",
       lot_name AS "lotName", assigned_slot_id AS "assignedSlotId",
       actual_slot_id AS "actualSlotId", reservation_id AS "reservationId",
       status, (extract(epoch from entry_time) * 1000)::bigint AS "entryTime",
       (extract(epoch from planned_end_time) * 1000)::bigint AS "plannedEndTime",
       (extract(epoch from exit_time) * 1000)::bigint AS "exitTime",
       reminded_long_parking AS "remindedLongParking", duration_min AS "durationMin", fee,
       deposit_applied AS "depositApplied", deposit_refund AS "depositRefund",
       amount_charged AS "amountCharged", transaction_id AS "transactionId",
       entry_image_url AS "entryImageUrl", exit_image_url AS "exitImageUrl",
       flags, exit_requested AS "exitRequested",
       (extract(epoch from exit_requested_at) * 1000)::bigint AS "exitRequestedAt",
       (extract(epoch from exit_request_expires_at) * 1000)::bigint AS "exitRequestExpiresAt",
       waiting_at_exit_gate AS "waitingAtExitGate",
       (extract(epoch from waiting_at_exit_gate_at) * 1000)::bigint AS "waitingAtExitGateAt"
     FROM sessions WHERE uid = $1 ORDER BY entry_time DESC LIMIT 100`,
    [principal.uid]
  );
  return { items: result.rows };
});

app.get<{ Params: { id: string } }>("/api/v1/sessions/:id", async request => {
  const principal = requireUser(request);
  const result = await pool.query(
    `SELECT id, uid, plate, plate_display AS "plateDisplay", lot_id AS "lotId",
       lot_name AS "lotName", assigned_slot_id AS "assignedSlotId",
       actual_slot_id AS "actualSlotId", reservation_id AS "reservationId",
       status, (extract(epoch from entry_time) * 1000)::bigint AS "entryTime",
       (extract(epoch from planned_end_time) * 1000)::bigint AS "plannedEndTime",
       (extract(epoch from exit_time) * 1000)::bigint AS "exitTime",
       reminded_long_parking AS "remindedLongParking", duration_min AS "durationMin",
       fee, deposit_applied AS "depositApplied", deposit_refund AS "depositRefund",
       amount_charged AS "amountCharged", entry_image_url AS "entryImageUrl",
       exit_image_url AS "exitImageUrl", flags, transaction_id AS "transactionId",
       exit_requested AS "exitRequested",
       (extract(epoch from exit_requested_at) * 1000)::bigint AS "exitRequestedAt",
       (extract(epoch from exit_request_expires_at) * 1000)::bigint AS "exitRequestExpiresAt",
       waiting_at_exit_gate AS "waitingAtExitGate",
       (extract(epoch from waiting_at_exit_gate_at) * 1000)::bigint AS "waitingAtExitGateAt"
     FROM sessions WHERE id = $1 AND (uid = $2 OR $3::boolean)
     LIMIT 1`,
    [request.params.id, principal.uid, principal.isAdmin]
  );
  if (!result.rowCount) throw new HttpError(404, "SESSION_NOT_FOUND", "Không tìm thấy phiên đỗ xe.");
  return result.rows[0];
});

app.post<{ Params: { id: string } }>("/api/v1/sessions/:id/extend", async request => {
  const principal = requireUser(request);
  const body = parseBody(z.object({ addMinutes: z.number().int().min(1).max(1440) }).strict(), request.body);
  return withTransaction(async client => {
    const result = await client.query(
      `SELECT uid, status, planned_end_time FROM sessions WHERE id = $1 FOR UPDATE`,
      [request.params.id]
    );
    const session = result.rows[0];
    if (!session) throw new HttpError(404, "SESSION_NOT_FOUND", "Không tìm thấy phiên đỗ xe.");
    if (session.uid !== principal.uid) throw new HttpError(403, "FORBIDDEN", "Không có quyền gia hạn phiên đỗ.");
    if (session.status !== "active") throw new HttpError(409, "SESSION_NOT_ACTIVE", "Phiên đỗ không còn hoạt động.");
    const updated = await client.query(
      `UPDATE sessions SET planned_end_time = planned_end_time + ($2 * interval '1 minute')
       WHERE id = $1 AND status = 'active'
       RETURNING (extract(epoch from planned_end_time) * 1000)::bigint AS "plannedEndTime"`,
      [request.params.id, body.addMinutes]
    );
    return updated.rows[0];
  });
});

app.post<{ Params: { id: string } }>("/api/v1/sessions/:id/request-exit", async request => {
  const principal = requireUser(request);
  return withTransaction(async client => {
    const activeResult = await client.query(
      `SELECT * FROM sessions WHERE id = $1 AND uid = $2 AND status = 'active' FOR UPDATE`,
      [request.params.id, principal.uid]
    );
    const session = activeResult.rows[0];
    if (!session) throw new HttpError(409, "SESSION_NOT_ACTIVE", "Phiên đỗ không còn hoạt động.");

    const waitTtlMs = 5 * 60_000;
    const waitingAtMs = session.waiting_at_exit_gate_at
      ? new Date(session.waiting_at_exit_gate_at as string).getTime()
      : 0;
    const isWaitingAtExitGate =
      session.waiting_at_exit_gate === true &&
      (waitingAtMs === 0 || Date.now() - waitingAtMs <= waitTtlMs);

    if (isWaitingAtExitGate) {
      const lot = await client.query(
        `SELECT price_per_block, block_minutes, grace_minutes, device_id
         FROM lots WHERE id = $1`,
        [session.lot_id]
      );
      const pricePerBlock = Number(lot.rows[0]?.price_per_block ?? 5000);
      const blockMinutes = Number(lot.rows[0]?.block_minutes ?? 60);
      const graceMinutes = Number(lot.rows[0]?.grace_minutes ?? 15);
      const exitTimeMs = Date.now();
      const durationMin = Math.max(1, Math.ceil(
        Math.max(0, exitTimeMs - new Date(session.entry_time as string).getTime()) / 60_000
      ));
      const depositApplied = Number(session.deposit_applied ?? 0);
      const { fee, amountCharged, depositRefund } = calculateParkingFee(
        durationMin, graceMinutes, blockMinutes, pricePerBlock, depositApplied
      );
      const invoiceId = `INV-${String(session.id).slice(-6).toUpperCase()}`;
      const payment = await client.query(
        `SELECT brand, last4 FROM payment_methods WHERE uid = $1
         ORDER BY is_default DESC, created_at LIMIT 1`,
        [principal.uid]
      );
      const methodLabel = payment.rows[0]
        ? `${payment.rows[0].brand} •••• ${payment.rows[0].last4}`
        : "Thẻ thanh toán ảo (Demo)";

      await client.query(
        `UPDATE sessions SET status = 'completed', exit_requested = false,
           waiting_at_exit_gate = false, waiting_at_exit_gate_at = NULL,
           waiting_exit_gate_event_id = NULL, waiting_exit_image_url = NULL,
           exit_time = to_timestamp($2 / 1000.0), duration_min = $3, fee = $4,
           deposit_refund = $5, amount_charged = $6, transaction_id = $7,
           exit_image_url = COALESCE(NULLIF($8, ''), exit_image_url)
         WHERE id = $1 AND status = 'active'`,
        [
          session.id, exitTimeMs, durationMin, fee, depositRefund, amountCharged,
          invoiceId, String(session.waiting_exit_image_url || ""),
        ]
      );

      if (amountCharged > 0) {
        await client.query(
          `INSERT INTO transactions(uid, type, amount, balance_after, session_id,
            method_label, invoice_no, description)
           VALUES($1, 'parking_fee', $2, 0, $3, $4, $5, $6)`,
          [
            principal.uid, -amountCharged, session.id, methodLabel, invoiceId,
            `Thanh toán phí đỗ xe ${durationMin} phút tại ${session.lot_name} (${methodLabel})`,
          ]
        );
      }

      const slotId = session.actual_slot_id || session.assigned_slot_id;
      if (slotId) {
        const freed = await client.query(
          `UPDATE slots SET status = CASE WHEN sensor_occupied THEN 'occupied' ELSE 'available' END,
             session_id = NULL, updated_at = now()
           WHERE lot_id = $1 AND id = $2 AND session_id = $3
           RETURNING status`,
          [session.lot_id, slotId, session.id]
        );
        if (freed.rows[0]?.status === "available") await refreshAvailableSlots(client, session.lot_id);
      }

      if (session.waiting_exit_gate_event_id) {
        await client.query(
          `UPDATE gate_events SET decision = 'accepted', status = 'processed',
             deny_reason = NULL, session_id = $2, updated_at = now()
           WHERE id = $1`,
          [session.waiting_exit_gate_event_id, session.id]
        );
      }

      const deviceId = String(lot.rows[0]?.device_id || "WEB_SIM_01");
      await client.query(
        `INSERT INTO device_commands(device_id, action, payload, created_by)
         VALUES($1, 'OPEN_GATE', $2::jsonb, $3)`,
        [
          deviceId,
          JSON.stringify({
            direction: "out",
            plate: session.plate_display || session.plate,
            assignedSlot: "",
            reason: "app_exit_request_auto_open",
          }),
          principal.uid,
        ]
      );

      await insertOutbox(client, "VEHICLE_EXITED", {
        uid: principal.uid,
        sessionId: session.id,
        invoiceId,
        amountPaid: String(amountCharged),
        depositRefund: String(depositRefund),
        title: "Xe đã rời bãi",
        body: `Xe ${session.plate_display} đã ra khỏi ${session.lot_name}. Phí đỗ xe: ${fee.toLocaleString("vi-VN")}đ (${methodLabel}).`,
      });
      await insertOutbox(client, "SESSION_COMPLETED", {
        uid: principal.uid,
        sessionId: session.id,
        lotId: session.lot_id,
        plate: session.plate,
      });

      return {
        requested: true,
        autoOpenedGate: true,
        id: session.id,
        sessionId: session.id,
        fee,
        amountCharged,
        depositRefund,
        invoiceId,
      };
    }

    const result = await client.query(
      `UPDATE sessions SET exit_requested = true, exit_requested_at = now(),
         exit_request_expires_at = now() + interval '5 minutes',
         waiting_at_exit_gate = false
       WHERE id = $1 AND uid = $2 AND status = 'active'
       RETURNING id,
         (extract(epoch from exit_requested_at) * 1000)::bigint AS "requestedAt",
         (extract(epoch from exit_request_expires_at) * 1000)::bigint AS "expiresAt"`,
      [request.params.id, principal.uid]
    );
    if (!result.rowCount) throw new HttpError(409, "SESSION_NOT_ACTIVE", "Phiên đỗ không còn hoạt động.");
    return { requested: true, autoOpenedGate: false, ...result.rows[0] };
  });
});

app.post<{ Params: { id: string } }>("/api/v1/sessions/:id/cancel-exit-request", async request => {
  const principal = requireUser(request);
  const result = await pool.query(
    `UPDATE sessions SET exit_requested = false, exit_requested_at = NULL,
       exit_request_expires_at = NULL
     WHERE id = $1 AND uid = $2 AND status = 'active'
     RETURNING id`,
    [request.params.id, principal.uid]
  );
  if (!result.rowCount) throw new HttpError(409, "SESSION_NOT_ACTIVE", "Phiên đỗ không còn hoạt động.");
  return { cancelled: true, sessionId: request.params.id };
});

app.get("/api/v1/wallet", async request => {
  const principal = requireUser(request);
  await ensureUser(principal.uid, principal.email);
  const result = await pool.query("SELECT wallet_balance AS balance FROM users WHERE uid = $1", [principal.uid]);
  return result.rows[0];
});

app.get("/api/v1/transactions/me", async request => {
  const principal = requireUser(request);
  const result = await pool.query(
    `SELECT id, type, amount, balance_after AS "balanceAfter", session_id AS "sessionId",
       reservation_id AS "reservationId", method_label AS "methodLabel",
       invoice_no AS "invoiceNo", description,
       (extract(epoch from created_at) * 1000)::bigint AS "createdAt"
     FROM transactions WHERE uid = $1 ORDER BY created_at DESC LIMIT 100`,
    [principal.uid]
  );
  return { items: result.rows };
});

app.post("/api/v1/wallet/top-up", async (request, reply) => {
  const principal = requireUser(request);
  const body = parseBody(z.object({
    amount: z.number().int().min(1000).max(100_000_000),
    methodId: z.string().max(128).optional(),
  }).strict(), request.body);
  const transactionId = await withTransaction(async client => {
    await client.query(
      `INSERT INTO users(uid, email) VALUES($1, $2) ON CONFLICT(uid) DO NOTHING`,
      [principal.uid, principal.email]
    );
    let methodLabel = "Wallet top up";
    if (body.methodId) {
      const method = await client.query(
        "SELECT brand, last4 FROM payment_methods WHERE uid = $1 AND id = $2",
        [principal.uid, body.methodId]
      );
      if (!method.rowCount) throw new HttpError(404, "PAYMENT_METHOD_NOT_FOUND", "Không tìm thấy phương thức thanh toán.");
      methodLabel = `${method.rows[0].brand} •••• ${method.rows[0].last4}`;
    }
    const user = await client.query("SELECT wallet_balance FROM users WHERE uid = $1 FOR UPDATE", [principal.uid]);
    const balance = Number(user.rows[0].wallet_balance) + body.amount;
    await client.query("UPDATE users SET wallet_balance = $2, updated_at = now() WHERE uid = $1", [principal.uid, balance]);
    const tx = await client.query(
      `INSERT INTO transactions(uid, type, amount, balance_after, method_label, description)
       VALUES($1, 'top_up', $2, $3, $4, 'Wallet top up') RETURNING id`,
      [principal.uid, body.amount, balance, methodLabel]
    );
    await insertOutbox(client, "WALLET_CHANGED", {
      uid: principal.uid,
      delta: String(body.amount),
      newBalance: String(balance),
      reason: "top_up",
    });
    return tx.rows[0].id as string;
  });
  return reply.code(201).send({ transactionId });
});

app.get("/api/v1/payment-methods/me", async request => {
  const principal = requireUser(request);
  const result = await pool.query(
    `SELECT id, brand, last4, holder_name AS "holderName",
       is_default AS "isDefault",
       (extract(epoch from created_at) * 1000)::bigint AS "createdAt"
     FROM payment_methods WHERE uid = $1 ORDER BY created_at DESC`,
    [principal.uid]
  );
  return { items: result.rows };
});

app.post("/api/v1/payment-methods", async (request, reply) => {
  const principal = requireUser(request);
  const body = parseBody(z.object({
    brand: z.string().trim().min(1).max(40),
    last4: z.string().regex(/^\d{4}$/),
    holderName: z.string().trim().max(100).default(""),
    isDefault: z.boolean().default(false),
  }).strict(), request.body);
  const id = randomUUID();
  await withTransaction(async client => {
    await client.query(
      `INSERT INTO users(uid, email) VALUES($1, $2) ON CONFLICT(uid) DO NOTHING`,
      [principal.uid, principal.email]
    );
    if (body.isDefault) {
      await client.query("UPDATE payment_methods SET is_default = false WHERE uid = $1", [principal.uid]);
    }
    await client.query(
      `INSERT INTO payment_methods(id, uid, brand, last4, holder_name, is_default)
       VALUES($1, $2, $3, $4, $5, $6)`,
      [id, principal.uid, body.brand, body.last4, body.holderName, body.isDefault]
    );
  });
  return reply.code(201).send({ id });
});

app.delete<{ Params: { id: string } }>("/api/v1/payment-methods/:id", async (request, reply) => {
  const principal = requireUser(request);
  const deleted = await pool.query(
    "DELETE FROM payment_methods WHERE uid = $1 AND id = $2 RETURNING id",
    [principal.uid, request.params.id]
  );
  if (!deleted.rowCount) throw new HttpError(404, "PAYMENT_METHOD_NOT_FOUND", "Không tìm thấy phương thức thanh toán.");
  if (deleted.rows[0]) {
    await pool.query(
      `UPDATE payment_methods SET is_default = true
       WHERE uid = $1 AND id = (
         SELECT id FROM payment_methods WHERE uid = $1
         ORDER BY created_at LIMIT 1
       ) AND NOT EXISTS (
         SELECT 1 FROM payment_methods WHERE uid = $1 AND is_default
       )`,
      [principal.uid]
    );
  }
  return reply.code(204).send();
});

app.put<{ Params: { id: string } }>("/api/v1/payment-methods/:id/default", async (request, reply) => {
  const principal = requireUser(request);
  await withTransaction(async client => {
    const target = await client.query(
      "SELECT id FROM payment_methods WHERE uid = $1 AND id = $2",
      [principal.uid, request.params.id]
    );
    if (!target.rowCount) throw new HttpError(404, "PAYMENT_METHOD_NOT_FOUND", "Không tìm thấy phương thức thanh toán.");
    await client.query("UPDATE payment_methods SET is_default = false WHERE uid = $1", [principal.uid]);
    await client.query(
      "UPDATE payment_methods SET is_default = true WHERE uid = $1 AND id = $2",
      [principal.uid, request.params.id]
    );
  });
  return reply.code(204).send();
});

app.get("/api/v1/admin/reservations", async request => {
  requireAdmin(request);
  const result = await pool.query(
    `SELECT id, uid, lot_id AS "lotId", lot_name AS "lotName", slot_id AS "slotId",
       plate, plate_display AS "plateDisplay", status,
       (extract(epoch from created_at) * 1000)::bigint AS "createdAt",
       (extract(epoch from expires_at) * 1000)::bigint AS "expiresAt",
       reservation_version AS "reservationVersion", extend_count AS "extendCount",
       max_extend_count AS "maxExtendCount", deposit_amount AS "depositAmount",
       deposit_status AS "depositStatus", created_by AS "createdBy"
     FROM reservations ORDER BY created_at DESC LIMIT 200`
  );
  return { items: result.rows };
});

app.get("/api/v1/admin/sessions", async request => {
  requireAdmin(request);
  const result = await pool.query(
    `SELECT id, uid, plate, plate_display AS "plateDisplay", lot_id AS "lotId",
       lot_name AS "lotName", assigned_slot_id AS "assignedSlotId",
       actual_slot_id AS "actualSlotId", status,
       (extract(epoch from entry_time) * 1000)::bigint AS "entryTime",
       (extract(epoch from planned_end_time) * 1000)::bigint AS "plannedEndTime",
       (extract(epoch from exit_time) * 1000)::bigint AS "exitTime",
       duration_min AS "durationMin", fee, amount_charged AS "amountCharged",
       deposit_applied AS "depositApplied", deposit_refund AS "depositRefund",
       transaction_id AS "transactionId", entry_image_url AS "entryImageUrl",
       exit_image_url AS "exitImageUrl", exit_requested AS "exitRequested",
       (extract(epoch from exit_request_expires_at) * 1000)::bigint AS "exitRequestExpiresAt",
       waiting_at_exit_gate AS "waitingAtExitGate", closed_by_admin AS "closedByAdmin",
       close_reason AS "closeReason"
     FROM sessions ORDER BY entry_time DESC LIMIT 200`
  );
  return { items: result.rows };
});

app.get("/api/v1/admin/users", async request => {
  requireAdmin(request);
  const result = await pool.query(
    `SELECT uid, email, display_name AS "displayName", wallet_balance AS "walletBalance",
       default_vehicle_id AS "defaultVehicleId", locale,
       (extract(epoch from created_at) * 1000)::bigint AS "createdAt"
     FROM users ORDER BY created_at DESC LIMIT 200`
  );
  return { items: result.rows };
});

app.get("/api/v1/admin/devices", async request => {
  requireAdmin(request);
  const result = await pool.query(
    `SELECT id, type, lot_id AS "lotId", online, status,
       (extract(epoch from last_seen_at) * 1000)::bigint AS "lastSeen",
       barrier_in_open AS "barrierInOpen", barrier_out_open AS "barrierOutOpen",
       gate_in_state AS "gateInState", gate_out_state AS "gateOutState"
     FROM devices ORDER BY id`
  );
  return { items: result.rows };
});

app.get("/api/v1/admin/device-commands", async request => {
  requireAdmin(request);
  const query = parseBody(z.object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
  }), request.query);
  const result = await pool.query(
    `SELECT id, device_id AS "deviceId", action, payload, status,
       created_by AS "createdBy",
       (extract(epoch from created_at) * 1000)::bigint AS "createdAt",
       (extract(epoch from completed_at) * 1000)::bigint AS "completedAt"
     FROM device_commands ORDER BY created_at DESC LIMIT $1`,
    [query.limit]
  );
  return { items: result.rows };
});

app.get("/api/v1/admin/transactions", async request => {
  requireAdmin(request);
  const result = await pool.query(
    `SELECT id, uid, type, amount, balance_after AS "balanceAfter",
       session_id AS "sessionId", reservation_id AS "reservationId",
       method_label AS "methodLabel", invoice_no AS "invoiceNo", description,
       (extract(epoch from created_at) * 1000)::bigint AS "createdAt"
     FROM transactions ORDER BY created_at DESC LIMIT 200`
  );
  return { items: result.rows };
});

app.get("/api/v1/admin/gate-events", async request => {
  requireAdmin(request);
  const query = parseBody(z.object({
    lotId: z.string().max(128).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  }), request.query);
  const result = await pool.query(
    `SELECT id, device_id AS "deviceId", lot_id AS "lotId", direction,
       plate_raw AS "plateRaw", plate_normalized AS "plateNormalized",
       plate_display AS "plateDisplay", decision, deny_reason AS "denyReason",
       assigned_slot_id AS "assignedSlotId",
       matched_reservation_id AS "matchedReservationId", session_id AS "sessionId",
       status, image_url AS "imageUrl", crop_image_url AS "cropImageUrl",
       COALESCE((payload->>'confidence')::double precision, 0) AS confidence,
       COALESCE(payload->'flags', '[]'::jsonb) AS flags,
       COALESCE((payload->>'latencyMs')::integer, 0) AS "latencyMs",
       (extract(epoch from created_at) * 1000)::bigint AS "serverTs",
       COALESCE((payload->>'isManualCorrected')::boolean, false) AS "isManualCorrected"
     FROM gate_events WHERE ($1::text IS NULL OR lot_id = $1)
     ORDER BY created_at DESC LIMIT $2`,
    [query.lotId || null, query.limit]
  );
  return { items: result.rows };
});

app.put<{ Params: { lotId: string } }>("/api/v1/admin/lots/:lotId", async request => {
  requireAdmin(request);
  const body = parseBody(z.object({
    name: z.string().trim().min(1).max(120).optional(),
    address: z.string().max(300).optional(),
    totalSlots: z.number().int().min(0).optional(),
    pricePerBlock: z.number().int().min(0).optional(),
    blockMinutes: z.number().int().min(1).optional(),
    graceMinutes: z.number().int().min(0).optional(),
    depositAmount: z.number().int().min(0).optional(),
    freeCancelMinutes: z.number().int().min(0).optional(),
    holdDurationMinutes: z.number().int().min(1).optional(),
    maxExtendCount: z.number().int().min(0).optional(),
    isLive: z.boolean().optional(),
    openHours: z.string().max(100).optional(),
    hasRoof: z.boolean().optional(),
    hasEv: z.boolean().optional(),
  }).strict(), request.body);
  const columns: Record<string, string> = {
    name: "name", address: "address", totalSlots: "total_slots",
    pricePerBlock: "price_per_block", blockMinutes: "block_minutes",
    graceMinutes: "grace_minutes", depositAmount: "deposit_amount",
    freeCancelMinutes: "free_cancel_minutes", holdDurationMinutes: "hold_duration_minutes",
    maxExtendCount: "max_extend_count", isLive: "is_live", openHours: "open_hours",
    hasRoof: "has_roof", hasEv: "has_ev",
  };
  const entries = Object.entries(body);
  if (!entries.length) throw new HttpError(400, "EMPTY_UPDATE", "Không có cấu hình nào được cập nhật.");
  const assignments = entries.map(([key], index) => `${columns[key]} = $${index + 2}`);
  const values = entries.map(([, value]) => value);
  const result = await pool.query(
    `UPDATE lots SET ${assignments.join(", ")}, updated_at = now()
     WHERE id = $1 RETURNING id`,
    [request.params.lotId, ...values]
  );
  if (!result.rowCount) throw new HttpError(404, "LOT_NOT_FOUND", "Bãi đỗ không tồn tại.");
  return { updated: true, lotId: request.params.lotId };
});

app.patch<{ Params: { lotId: string } }>("/api/v1/admin/lots/:lotId/device-state", async request => {
  requireAdmin(request);
  const body = parseBody(z.object({
    deviceId: z.string().max(128).optional(),
    online: z.boolean().optional(),
    barrierInOpen: z.boolean().optional(),
    barrierOutOpen: z.boolean().optional(),
    gateInState: z.string().max(40).optional(),
    gateOutState: z.string().max(40).optional(),
    simulator: z.boolean().optional(),
  }).strict(), request.body);
  const deviceId = body.deviceId || (await pool.query(
    "SELECT device_id FROM lots WHERE id = $1",
    [request.params.lotId]
  )).rows[0]?.device_id;
  if (!deviceId) throw new HttpError(404, "DEVICE_NOT_FOUND", "Bãi chưa liên kết thiết bị.");
  await withTransaction(async client => {
    await client.query(
      `INSERT INTO devices(id, lot_id, name) VALUES($1, $2, $1)
       ON CONFLICT(id) DO UPDATE SET lot_id = EXCLUDED.lot_id`,
      [deviceId, request.params.lotId]
    );
    const deviceColumns: Record<string, string> = {
      online: "online", barrierInOpen: "barrier_in_open", barrierOutOpen: "barrier_out_open",
      gateInState: "gate_in_state", gateOutState: "gate_out_state", simulator: "simulator",
    };
    const lotColumns: Record<string, string> = {
      online: "device_online", barrierInOpen: "barrier_in_open",
      barrierOutOpen: "barrier_out_open", gateInState: "gate_in_state",
      gateOutState: "gate_out_state",
    };
    const values: unknown[] = [];
    const updates: string[] = [];
    for (const [key, column] of Object.entries(deviceColumns)) {
      const value = body[key as keyof typeof body];
      if (value === undefined) continue;
      values.push(value);
      updates.push(`${column} = $${values.length + 1}`);
    }
    if (body.online !== undefined) {
      values.push(body.online ? "online" : "offline");
      updates.push(`status = $${values.length + 1}`);
    }
    if (updates.length) {
      await client.query(
        `UPDATE devices SET ${updates.join(", ")}, last_seen_at = now() WHERE id = $1`,
        [deviceId, ...values]
      );
    }
    const lotUpdates: string[] = [];
    const lotValues: unknown[] = [];
    for (const [key, column] of Object.entries(lotColumns)) {
      const value = body[key as keyof typeof body];
      if (value === undefined) continue;
      lotValues.push(value);
      lotUpdates.push(`${column} = $${lotValues.length + 1}`);
    }
    if (lotUpdates.length) {
      await client.query(
        `UPDATE lots SET ${lotUpdates.join(", ")}, updated_at = now() WHERE id = $1`,
        [request.params.lotId, ...lotValues]
      );
    }
  });
  return { updated: true, deviceId };
});

app.post<{ Params: { lotId: string; slotId: string } }>(
  "/api/v1/admin/lots/:lotId/slots/:slotId/sensor",
  async request => {
    requireAdmin(request);
    const body = parseBody(z.object({ occupied: z.boolean() }).strict(), request.body);
    const result = await withTransaction(async client => {
      const updated = await client.query(
        `UPDATE slots SET sensor_occupied = $3,
           status = CASE
             WHEN reservation_id IS NOT NULL THEN 'reserved'
             WHEN session_id IS NOT NULL OR $3 THEN 'occupied'
             ELSE 'available'
           END,
           updated_at = now()
         WHERE lot_id = $1 AND id = $2
         RETURNING reservation_id AS "reservationId", session_id AS "sessionId"`,
        [request.params.lotId, request.params.slotId, body.occupied]
      );
      if (!updated.rowCount) throw new HttpError(404, "SLOT_NOT_FOUND", "Không tìm thấy ô đỗ.");
      await refreshAvailableSlots(client, request.params.lotId);
      return updated.rows[0];
    });
    return { updated: true, ...result };
  }
);

app.post<{ Params: { lotId: string } }>(
  "/api/v1/admin/lots/:lotId/reset",
  async request => {
    const principal = requireAdmin(request);
    const lotId = request.params.lotId;
    return withTransaction(async client => {
      const lotResult = await client.query(
        "SELECT id, device_id FROM lots WHERE id = $1 FOR UPDATE",
        [lotId]
      );
      if (!lotResult.rowCount) {
        throw new HttpError(404, "LOT_NOT_FOUND", "Bãi đỗ không tồn tại.");
      }
      const deviceId = lotResult.rows[0].device_id as string | null;

      const cancelledReservations = await client.query(
        `UPDATE reservations SET status = 'cancelled',
           cancel_reason = 'Admin reset bãi đỗ về trạng thái trống',
           cancelled_at = now()
         WHERE lot_id = $1 AND status = 'active'
         RETURNING id`,
        [lotId]
      );

      await client.query(
        `DELETE FROM reservation_guards g
         USING reservations r
         WHERE g.reservation_id = r.id AND r.lot_id = $1`,
        [lotId]
      );

      const closedSessions = await client.query(
        `UPDATE sessions SET status = 'completed',
           exit_requested = false, exit_requested_at = NULL, exit_request_expires_at = NULL,
           waiting_at_exit_gate = false, waiting_at_exit_gate_at = NULL,
           waiting_exit_gate_event_id = NULL, waiting_exit_image_url = NULL,
           exit_time = now(),
           duration_min = GREATEST(0, ROUND(EXTRACT(EPOCH FROM (now() - entry_time)) / 60.0)::integer),
           fee = 0, amount_charged = 0, closed_by_admin = true,
           close_reason = 'Admin reset bãi đỗ về trạng thái trống'
         WHERE lot_id = $1 AND status = 'active'
         RETURNING id`,
        [lotId]
      );

      await client.query(
        `UPDATE gate_events SET status = 'ignored', decision = 'denied',
           deny_reason = 'Admin reset bãi đỗ', updated_at = now()
         WHERE lot_id = $1 AND status IN ('pending', 'pending_manual')`,
        [lotId]
      );

      const resetSlots = await client.query(
        `UPDATE slots SET sensor_occupied = false, status = 'available',
           reservation_id = NULL, session_id = NULL, updated_at = now()
         WHERE lot_id = $1
         RETURNING id`,
        [lotId]
      );

      await refreshAvailableSlots(client, lotId);
      await client.query(
        `UPDATE lots SET barrier_open = false, barrier_in_open = false,
           barrier_out_open = false, gate_in_state = 'IDLE', gate_out_state = 'IDLE',
           updated_at = now()
         WHERE id = $1`,
        [lotId]
      );

      if (deviceId) {
        await client.query(
          `UPDATE devices SET barrier_in_open = false, barrier_out_open = false,
             gate_in_state = 'IDLE', gate_out_state = 'IDLE'
           WHERE id = $1`,
          [deviceId]
        );
        await client.query(
          `UPDATE device_commands SET status = 'executed', completed_at = now()
           WHERE device_id = $1 AND status IN ('pending', 'sent')`,
          [deviceId]
        );
      }

      const summary = {
        resetSlots: resetSlots.rowCount || 0,
        cancelledReservations: cancelledReservations.rowCount || 0,
        closedSessions: closedSessions.rowCount || 0,
      };
      await insertAuditEvent(client, "LOT_RESET", "lot", lotId, principal.uid, summary);

      return {
        reset: true,
        lotId,
        availableSlots: summary.resetSlots,
        ...summary,
      };
    });
  }
);

app.post("/api/v1/admin/gate-events", async request => {
  requireAdmin(request);
  return processGateEvent(request.body);
});

app.post("/api/v1/admin/reservations", async request => {
  const principal = requireAdmin(request);
  const body = parseBody(z.object({
    plateDisplay: z.string().trim().min(1).max(32),
    lotId: z.string().trim().min(1).max(128).default("lot_live_01"),
    slotId: z.string().trim().max(128).optional(),
    holdMinutes: z.number().int().min(1).max(1440).default(15),
  }).strict(), request.body);
  const plate = body.plateDisplay.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!/^\d{2}[A-Z]\d{4,5}$/.test(plate)) {
    throw new HttpError(400, "INVALID_PLATE", "Biển số xe không đúng định dạng.");
  }
  const created = await withTransaction(async client => {
    const vehicle = await client.query("SELECT owner_uid FROM vehicles WHERE plate = $1", [plate]);
    const uid = vehicle.rows[0]?.owner_uid as string | null | undefined;
    await acquireAdvisoryLocks(client, [
      plateLock(plate),
      ...(uid ? [userLock(uid)] : []),
    ]);
    const lot = await client.query("SELECT id, name FROM lots WHERE id = $1", [body.lotId]);
    if (!lot.rowCount) throw new HttpError(404, "LOT_NOT_FOUND", "Không tìm thấy bãi đỗ.");
    const existing = await client.query(
      `SELECT id, status FROM reservations
       WHERE status = 'active' AND (plate = $1 OR ($2::text IS NOT NULL AND uid = $2))
       LIMIT 1`,
      [plate, uid || null]
    );
    if (existing.rowCount) {
      throw new HttpError(409, "ACTIVE_RESERVATION_EXISTS", "Biển số hoặc chủ xe đã có lượt đặt chỗ đang hoạt động.");
    }
    const activeSession = await client.query(
      `SELECT id FROM sessions WHERE status = 'active'
       AND (plate = $1 OR ($2::text IS NOT NULL AND uid = $2)) LIMIT 1`,
      [plate, uid || null]
    );
    if (activeSession.rowCount) {
      throw new HttpError(409, "ACTIVE_SESSION_EXISTS", "Xe hoặc chủ xe hiện có phiên đỗ đang hoạt động.");
    }
    await client.query(
      `DELETE FROM reservation_guards g
       WHERE ((g.scope = 'plate' AND g.guard_key = $1)
          OR ($2::text IS NOT NULL AND g.scope = 'user' AND g.guard_key = $2))
       AND NOT EXISTS (
         SELECT 1 FROM reservations r
         WHERE r.id = g.reservation_id AND r.status = 'active'
           AND r.reservation_version = g.reservation_version
           AND ((g.scope = 'plate' AND r.plate = g.guard_key)
             OR (g.scope = 'user' AND r.uid = g.guard_key))
       )`,
      [plate, uid || null]
    );
    const slot = body.slotId
      ? await client.query(
        `SELECT id, reservation_version FROM slots
         WHERE lot_id = $1 AND id = $2 AND status = 'available' AND sensor_occupied = false
         FOR UPDATE`,
        [body.lotId, body.slotId]
      )
      : await client.query(
        `SELECT id, reservation_version FROM slots
         WHERE lot_id = $1 AND status = 'available' AND sensor_occupied = false
         ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1`,
        [body.lotId]
      );
    if (!slot.rowCount) throw new HttpError(409, "RESOURCE_EXHAUSTED", "Không còn ô đỗ khả dụng.");
    const reservationId = randomUUID();
    const reservationVersion = Number(slot.rows[0].reservation_version || 0) + 1;
    const expiresAtMs = Date.now() + body.holdMinutes * 60_000;
    const plateDisplay = body.plateDisplay.toUpperCase().trim();
    await client.query(
      `INSERT INTO reservations(
         id, uid, lot_id, lot_name, slot_id, reservation_version, plate, plate_display,
         status, created_by, created_by_uid, expires_at, max_extend_count
       ) VALUES($1, $2, $3, $4, $5, $6, $7, $8, 'active', 'admin', $9,
         to_timestamp($10 / 1000.0), 0)`,
      [
        reservationId, uid || null, body.lotId, lot.rows[0].name, slot.rows[0].id,
        reservationVersion, plate, plateDisplay, principal.uid, expiresAtMs,
      ]
    );
    await client.query(
      `UPDATE slots SET status = 'reserved', reservation_id = $3,
         reservation_version = $4, updated_at = now()
       WHERE lot_id = $1 AND id = $2`,
      [body.lotId, slot.rows[0].id, reservationId, reservationVersion]
    );
    await client.query(
      `INSERT INTO reservation_guards(scope, guard_key, reservation_id, reservation_version)
       VALUES('plate', $1, $2, $3)`,
      [plate, reservationId, reservationVersion]
    );
    if (uid) {
      await client.query(
        `INSERT INTO reservation_guards(scope, guard_key, reservation_id, reservation_version)
         VALUES('user', $1, $2, $3)`,
        [uid, reservationId, reservationVersion]
      );
    }
    await refreshAvailableSlots(client, body.lotId);
    if (uid) {
      await insertOutbox(client, "RESERVATION_CREATED", {
        uid, reservationId, lotId: body.lotId, lotName: lot.rows[0].name,
        slotCode: slot.rows[0].id, title: "Đặt chỗ thành công",
        body: `Bạn đã được giữ chỗ ô ${slot.rows[0].id} tại ${lot.rows[0].name}.`,
      });
    }
    await insertAuditEvent(
      client,
      "RESERVATION_CREATED",
      "reservation",
      reservationId,
      principal.uid,
      {
        uid: uid || null,
        lotId: body.lotId,
        slotId: slot.rows[0].id,
        plate,
        reservationVersion,
        expiresAtMs,
      }
    );
    return {
      reservationId,
      slotId: slot.rows[0].id as string,
      plateDisplay,
      expiresAtMs,
    };
  });
  return created;
});

app.post<{ Params: { id: string } }>(
  "/api/v1/admin/reservations/:id/cancel",
  async request => {
    const principal = requireAdmin(request);
    const reason = parseBody(z.object({ reason: z.string().max(500).optional() }).strict(), request.body ?? {});
    const initial = await pool.query(
      "SELECT uid, plate FROM reservations WHERE id = $1",
      [request.params.id]
    );
    if (!initial.rowCount) throw new HttpError(404, "RESERVATION_NOT_FOUND", "Không tìm thấy lượt đặt chỗ.");
    return withTransaction(async client => {
      await acquireAdvisoryLocks(client, [
        ...(initial.rows[0].uid ? [userLock(initial.rows[0].uid)] : []),
        plateLock(initial.rows[0].plate),
      ]);
      const result = await client.query(
        `SELECT id, uid, plate, lot_id, lot_name, slot_id, reservation_version,
           status, deposit_amount, deposit_status
         FROM reservations WHERE id = $1 FOR UPDATE`,
        [request.params.id]
      );
      const reservation = result.rows[0];
      if (!reservation || reservation.status !== "active") {
        throw new HttpError(409, "RESERVATION_NOT_ACTIVE", "Lượt đặt chỗ không còn hoạt động.");
      }
      let refundedAmount = 0;
      if (reservation.uid && reservation.deposit_status === "held" && Number(reservation.deposit_amount) > 0) {
        const deposit = Number(reservation.deposit_amount);
        const user = await client.query(
          "UPDATE users SET wallet_balance = wallet_balance + $2, updated_at = now() WHERE uid = $1 RETURNING wallet_balance",
          [reservation.uid, deposit]
        );
        if (!user.rowCount) throw new HttpError(404, "USER_NOT_FOUND", "Không tìm thấy chủ lượt đặt chỗ.");
        await client.query(
          `INSERT INTO transactions(uid, type, amount, balance_after, reservation_id, description)
           VALUES($1, 'deposit_refund', $2, $3, $4, $5)`,
          [
            reservation.uid, deposit, user.rows[0].wallet_balance, reservation.id,
            reason.reason || "Quản trị viên hủy giữ chỗ & hoàn cọc",
          ]
        );
        await client.query(
          "UPDATE reservations SET deposit_status = 'refunded' WHERE id = $1",
          [reservation.id]
        );
        refundedAmount = deposit;
      }
      await client.query(
        `UPDATE reservations SET status = 'cancelled', cancel_reason = $2,
           cancelled_at = now() WHERE id = $1 AND status = 'active'`,
        [reservation.id, reason.reason || "Quản trị viên hủy giữ chỗ trên Web"]
      );
      await releaseReservation(client, reservation, "cancelled", principal.uid);
      return { reservationId: reservation.id, slotId: reservation.slot_id, refundedAmount };
    });
  }
);

app.post<{ Params: { id: string } }>(
  "/api/v1/admin/reservations/:id/refund-deposit",
  async request => {
    requireAdmin(request);
    const body = parseBody(z.object({ reason: z.string().max(500).optional() }).strict(), request.body ?? {});
    return withTransaction(async client => {
      const reservation = await client.query(
        `SELECT id, uid, deposit_amount, deposit_status FROM reservations
         WHERE id = $1 FOR UPDATE`,
        [request.params.id]
      );
      const current = reservation.rows[0];
      if (!current) throw new HttpError(404, "RESERVATION_NOT_FOUND", "Không tìm thấy lượt đặt chỗ.");
      if (current.deposit_status !== "forfeited") {
        throw new HttpError(409, "DEPOSIT_NOT_FORFEITED", `Không thể hoàn cọc ở trạng thái '${current.deposit_status}'.`);
      }
      if (!current.uid) throw new HttpError(409, "RESERVATION_HAS_NO_OWNER", "Lượt đặt chỗ không liên kết người dùng.");
      const amount = Number(current.deposit_amount);
      if (amount <= 0) throw new HttpError(409, "NO_DEPOSIT", "Lượt đặt chỗ không có tiền cọc cần hoàn.");
      const user = await client.query(
        "UPDATE users SET wallet_balance = wallet_balance + $2, updated_at = now() WHERE uid = $1 RETURNING wallet_balance",
        [current.uid, amount]
      );
      if (!user.rowCount) throw new HttpError(404, "USER_NOT_FOUND", "Không tìm thấy chủ lượt đặt chỗ.");
      await client.query(
        "UPDATE reservations SET deposit_status = 'refunded' WHERE id = $1 AND deposit_status = 'forfeited'",
        [current.id]
      );
      const transaction = await client.query(
        `INSERT INTO transactions(uid, type, amount, balance_after, reservation_id, description)
         VALUES($1, 'deposit_refund', $2, $3, $4, $5) RETURNING id`,
        [current.uid, amount, user.rows[0].wallet_balance, current.id, body.reason || "Quản trị viên duyệt hoàn cọc"]
      );
      return { balanceAfter: Number(user.rows[0].wallet_balance), transactionId: transaction.rows[0].id };
    });
  }
);

app.post<{ Params: { uid: string } }>(
  "/api/v1/admin/users/:uid/wallet-adjustments",
  async request => {
    const principal = requireAdmin(request);
    const body = parseBody(z.object({
      deltaAmount: z.number().int().refine(value => value !== 0),
      reason: z.string().max(500).optional(),
    }).strict(), request.body);
    return withTransaction(async client => {
      const user = await client.query(
        "SELECT wallet_balance FROM users WHERE uid = $1 FOR UPDATE",
        [request.params.uid]
      );
      if (!user.rowCount) throw new HttpError(404, "USER_NOT_FOUND", "Không tìm thấy người dùng.");
      const balanceAfter = Number(user.rows[0].wallet_balance) + body.deltaAmount;
      if (balanceAfter < 0) throw new HttpError(409, "INSUFFICIENT_BALANCE", "Số dư không đủ để trừ khoản này.");
      await client.query(
        "UPDATE users SET wallet_balance = $2, updated_at = now() WHERE uid = $1",
        [request.params.uid, balanceAfter]
      );
      const transaction = await client.query(
        `INSERT INTO transactions(uid, type, amount, balance_after, invoice_no, description)
         VALUES($1, 'adjustment', $2, $3, $4, $5) RETURNING id`,
        [
          request.params.uid, body.deltaAmount, balanceAfter,
          `ADJ-${Date.now().toString().slice(-8)}`,
          body.reason || `Quản trị viên ${principal.uid} điều chỉnh số dư`,
        ]
      );
      return { balanceAfter, transactionId: transaction.rows[0].id };
    });
  }
);

app.post<{ Params: { id: string } }>(
  "/api/v1/admin/sessions/:id/close",
  async request => {
    const principal = requireAdmin(request);
    const body = parseBody(z.object({
      exitTimeMs: z.number().int().positive().optional(),
      waiveFee: z.boolean().optional(),
      closeReason: z.string().max(500).optional(),
    }).strict(), request.body);
    return withTransaction(async client => {
      const result = await client.query(
        `SELECT * FROM sessions WHERE id = $1 FOR UPDATE`,
        [request.params.id]
      );
      const session = result.rows[0];
      if (!session) throw new HttpError(404, "SESSION_NOT_FOUND", "Không tìm thấy phiên đỗ xe.");
      if (session.status !== "active") throw new HttpError(409, "SESSION_NOT_ACTIVE", "Phiên đỗ không còn hoạt động.");
      const lot = await client.query(
        "SELECT price_per_block, block_minutes, grace_minutes FROM lots WHERE id = $1",
        [session.lot_id]
      );
      const exitTimeMs = body.exitTimeMs || Date.now();
      const durationMin = Math.max(1, Math.ceil(
        Math.max(0, exitTimeMs - new Date(session.entry_time).getTime()) / 60_000
      ));
      const feeResult = calculateParkingFee(
        durationMin,
        Number(lot.rows[0]?.grace_minutes ?? 15),
        Number(lot.rows[0]?.block_minutes ?? 60),
        Number(lot.rows[0]?.price_per_block ?? 5000),
        Number(session.deposit_applied ?? 0)
      );
      const fee = body.waiveFee ? 0 : feeResult.fee;
      const amountCharged = body.waiveFee ? 0 : feeResult.amountCharged;
      const depositRefund = body.waiveFee
        ? Number(session.deposit_applied || 0)
        : feeResult.depositRefund;
      const invoiceId = `INV-${String(session.id).slice(-6).toUpperCase()}`;
      await client.query(
        `UPDATE sessions SET status = 'completed', exit_requested = false,
           waiting_at_exit_gate = false, waiting_at_exit_gate_at = NULL,
           waiting_exit_gate_event_id = NULL, waiting_exit_image_url = NULL,
           exit_time = to_timestamp($2 / 1000.0), duration_min = $3, fee = $4,
           deposit_refund = $5, amount_charged = $6, transaction_id = $7,
           closed_by_admin = true, close_reason = $8
         WHERE id = $1 AND status = 'active'`,
        [
          session.id, exitTimeMs, durationMin, fee, depositRefund, amountCharged,
          invoiceId, body.closeReason || `Đóng bởi quản trị viên ${principal.uid}`,
        ]
      );
      if (session.uid && amountCharged > 0) {
        await client.query(
          `INSERT INTO transactions(uid, type, amount, balance_after, session_id,
             invoice_no, description)
           VALUES($1, 'parking_fee', $2, 0, $3, $4, $5)`,
          [
            session.uid, -amountCharged, session.id, invoiceId,
            `Thanh toán phí đỗ xe ${durationMin} phút tại ${session.lot_name}`,
          ]
        );
      }
      const slotId = session.actual_slot_id || session.assigned_slot_id;
      if (slotId) {
        const freed = await client.query(
          `UPDATE slots SET status = CASE WHEN sensor_occupied THEN 'occupied' ELSE 'available' END,
             session_id = NULL, updated_at = now()
           WHERE lot_id = $1 AND id = $2 AND session_id = $3 RETURNING status`,
          [session.lot_id, slotId, session.id]
        );
        if (freed.rows[0]?.status === "available") await refreshAvailableSlots(client, session.lot_id);
      }
      await insertOutbox(client, "SESSION_COMPLETED", {
        uid: session.uid,
        sessionId: session.id,
        lotId: session.lot_id,
        plate: session.plate,
        title: "Phiên đỗ đã kết thúc",
        body: `Phiên đỗ xe ${session.plate_display} đã được quản trị viên kết thúc.`,
      });
      return { fee, amountCharged, depositRefund, invoiceId };
    });
  }
);

app.post<{ Params: { id: string } }>(
  "/api/v1/admin/gate-events/:id/dismiss",
  async request => {
    requireAdmin(request);
    const body = parseBody(z.object({ reason: z.string().max(500).optional() }).strict(), request.body ?? {});
    const result = await pool.query(
      `UPDATE gate_events SET status = 'ignored', decision = 'denied',
         deny_reason = $2, updated_at = now()
       WHERE id = $1 RETURNING id`,
      [request.params.id, body.reason || "Quản trị viên bỏ qua sự kiện trên Web"]
    );
    if (!result.rowCount) throw new HttpError(404, "GATE_EVENT_NOT_FOUND", "Không tìm thấy sự kiện cổng.");
    return { ok: true };
  }
);

app.post<{ Params: { id: string } }>(
  "/api/v1/admin/gate-events/:id/correct",
  async request => {
    const principal = requireAdmin(request);
    const body = parseBody(z.object({
      newPlateDisplay: z.string().trim().max(32).optional(),
      sessionId: z.string().uuid().optional(),
      imageUrl: z.string().url().optional(),
      cropImageUrl: z.string().url().optional(),
      openGate: z.boolean().optional(),
    }).strict(), request.body);
    const eventResult = await pool.query(
      `SELECT id, lot_id, device_id, direction, plate_normalized AS "plateNormalized",
         plate_raw AS "plateRaw", image_url AS "imageUrl", crop_image_url AS "cropImageUrl",
         assigned_slot_id AS "assignedSlotId", session_id AS "sessionId"
       FROM gate_events WHERE id = $1`,
      [request.params.id]
    );
    const event = eventResult.rows[0];
    if (!event) throw new HttpError(404, "GATE_EVENT_NOT_FOUND", "Không tìm thấy sự kiện cổng.");
    const selectedSession = body.sessionId
      ? await pool.query(
        "SELECT id, plate, plate_display AS \"plateDisplay\", actual_slot_id AS \"actualSlotId\", assigned_slot_id AS \"assignedSlotId\" FROM sessions WHERE id = $1 AND status = 'active'",
        [body.sessionId]
      )
      : { rows: [], rowCount: 0 };
    if (body.sessionId && !selectedSession.rowCount) {
      throw new HttpError(404, "SESSION_NOT_ACTIVE", "Không tìm thấy phiên đỗ đang hoạt động.");
    }
    const rawPlate = selectedSession.rows[0]?.plateDisplay ||
      selectedSession.rows[0]?.plate ||
      body.newPlateDisplay ||
      event.plateRaw ||
      event.plateNormalized;
    const plate = String(rawPlate).toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!/^\d{2}[A-Z]\d{4,5}$/.test(plate)) {
      throw new HttpError(400, "INVALID_PLATE", "Biển số xe không đúng định dạng.");
    }
    const plateDisplay = String(rawPlate).toUpperCase().trim();
    const imageUrl = body.imageUrl || event.imageUrl || event.cropImageUrl || "";
    let outcome: Record<string, unknown> = {};
    if (event.direction === "in") {
      const oldSession = event.plateNormalized
        ? await pool.query(
          `SELECT id, actual_slot_id AS "actualSlotId", assigned_slot_id AS "assignedSlotId"
           FROM sessions WHERE status = 'active' AND plate = $1 LIMIT 1`,
          [event.plateNormalized]
        )
        : { rows: [], rowCount: 0 };
      if (oldSession.rowCount && event.plateNormalized !== plate) {
        await withTransaction(async client => {
          await acquireAdvisoryLocks(client, [plateLock(event.plateNormalized), plateLock(plate)]);
          const updated = await client.query(
            `UPDATE sessions SET plate = $2, plate_display = $3,
               uid = COALESCE((SELECT owner_uid FROM vehicles WHERE plate = $2), uid)
             WHERE id = $1 AND status = 'active' RETURNING id`,
            [oldSession.rows[0].id, plate, plateDisplay]
          );
          if (!updated.rowCount) throw new HttpError(409, "SESSION_NOT_ACTIVE", "Phiên đỗ đã thay đổi.");
        });
        outcome = {
          accepted: true,
          sessionId: oldSession.rows[0].id,
          assignedSlotId: oldSession.rows[0].actualSlotId || oldSession.rows[0].assignedSlotId,
        };
      } else {
        const reservation = await pool.query(
          `SELECT id, slot_id AS "slotId" FROM reservations
           WHERE plate = $1 AND status = 'active' LIMIT 1`,
          [plate]
        );
        const payload = {
          id: `admin-correction-${randomUUID()}`,
          lotId: event.lot_id,
          deviceId: event.device_id,
          direction: "in",
          plateRaw: plateDisplay,
          plateNormalized: plate,
          confidence: 1,
          decision: "ALLOW",
          assignedSlotId: reservation.rows[0]?.slotId || event.assignedSlotId,
          matchedReservationId: reservation.rows[0]?.id,
          imageUrl,
          source: "admin_correction",
        };
        outcome = await processGateEvent(payload) as Record<string, unknown>;
        if (outcome.decision !== "accepted") {
          throw new HttpError(409, "GATE_CORRECTION_FAILED", "Không thể mở phiên đỗ từ sự kiện đã chỉnh sửa.");
        }
      }
    } else {
      const targetSession = selectedSession.rows[0] || (await pool.query(
        `SELECT id, plate, plate_display AS "plateDisplay" FROM sessions
         WHERE lot_id = $1 AND plate = $2 AND status = 'active' LIMIT 1`,
        [event.lot_id, plate]
      )).rows[0];
      if (!targetSession) throw new HttpError(404, "SESSION_NOT_ACTIVE", "Không tìm thấy xe đang ở trong bãi.");
      const payload = {
        id: `admin-correction-${randomUUID()}`,
        lotId: event.lot_id,
        deviceId: event.device_id,
        direction: "out",
        plateRaw: targetSession.plateDisplay || targetSession.plate,
        plateNormalized: targetSession.plate,
        confidence: 1,
        decision: "ALLOW",
        sessionId: targetSession.id,
        imageUrl,
        source: "admin_correction",
      };
      outcome = await processGateEvent(payload) as Record<string, unknown>;
      if (outcome.decision !== "accepted") {
        throw new HttpError(409, "GATE_CORRECTION_FAILED", "Không thể kết thúc phiên đỗ từ sự kiện đã chỉnh sửa.");
      }
      outcome.plateDisplay = targetSession.plateDisplay || targetSession.plate;
    }
    const sessionId = String(outcome.sessionId || event.sessionId || "");
    await pool.query(
      `UPDATE gate_events SET plate_raw = $2, plate_normalized = $3, plate_display = $2,
         decision = 'accepted', status = 'processed', session_id = NULLIF($4, ''),
         assigned_slot_id = COALESCE($5, assigned_slot_id),
         image_url = $6, crop_image_url = COALESCE($7, crop_image_url),
         payload = payload || $8::jsonb, updated_at = now()
       WHERE id = $1`,
      [
        event.id, outcome.plateDisplay || plateDisplay, plate, sessionId,
        outcome.assignedSlotId || null, imageUrl, body.cropImageUrl || null,
        JSON.stringify({ correctedBy: principal.uid, isManualCorrected: true }),
      ]
    );
    let gateOpened = false;
    if (body.openGate) {
      const targetDeviceId = event.device_id || (await pool.query(
        "SELECT device_id FROM lots WHERE id = $1",
        [event.lot_id]
      )).rows[0]?.device_id || "WEB_SIM_01";
      await pool.query(
        `INSERT INTO device_commands(device_id, action, payload, created_by)
         VALUES($1, 'OPEN_GATE', $2::jsonb, $3)`,
        [
          targetDeviceId,
          JSON.stringify({ direction: event.direction, plate, reason: "admin_manual_correction" }),
          principal.uid,
        ]
      );
      gateOpened = true;
    }
    return {
      plateDisplay: String(outcome.plateDisplay || plateDisplay),
      assignedSlotId: outcome.assignedSlotId as string | undefined,
      fee: outcome.fee as number | undefined,
      gateOpened,
    };
  }
);

app.post("/api/v1/admin/device-commands", async request => {
  const principal = requireAdmin(request);
  const body = parseBody(z.object({
    deviceId: z.string().min(1).max(128),
    action: z.enum(["OPEN_GATE", "CLOSE_GATE"]),
    payload: z.record(z.string(), z.unknown()).default({}),
  }).strict(), request.body);
  const result = await pool.query(
    `INSERT INTO device_commands(device_id, action, payload, created_by)
     VALUES($1, $2, $3::jsonb, $4) RETURNING id`,
    [body.deviceId, body.action, JSON.stringify(body.payload), principal.uid]
  );
  return { commandId: result.rows[0].id };
});

app.patch<{ Params: { id: string } }>("/api/v1/admin/device-commands/:id", async request => {
  requireAdmin(request);
  const body = parseBody(z.object({
    status: z.enum(["sent", "executed", "failed"]),
  }).strict(), request.body);
  const result = await pool.query(
    `UPDATE device_commands SET status = $2,
       completed_at = CASE WHEN $2 IN ('executed', 'failed') THEN now() ELSE completed_at END
     WHERE id = $1 RETURNING id`,
    [request.params.id, body.status]
  );
  if (!result.rowCount) throw new HttpError(404, "COMMAND_NOT_FOUND", "Không tìm thấy lệnh thiết bị.");
  return { updated: true };
});

app.patch<{ Params: { id: string } }>("/api/v1/admin/sessions/:id/exit-gate", async request => {
  requireAdmin(request);
  const result = await pool.query(
    `UPDATE sessions SET waiting_at_exit_gate = false, waiting_at_exit_gate_at = NULL,
       waiting_exit_gate_event_id = NULL, waiting_exit_image_url = NULL
     WHERE id = $1 AND status = 'active' RETURNING id`,
    [request.params.id]
  );
  if (!result.rowCount) throw new HttpError(404, "SESSION_NOT_ACTIVE", "Không tìm thấy phiên đỗ đang hoạt động.");
  return { updated: true };
});

async function processGateEvent(rawBody: unknown) {
  const body = parseBody(z.object({
    id: z.string().min(1).max(128),
    lotId: z.string().min(1).max(128),
    direction: z.enum(["in", "out"]),
    deviceId: z.string().max(128).optional(),
    plateNormalized: z.string().optional().default(""),
    plateRaw: z.string().optional().default(""),
    imageUrl: z.string().url().optional().or(z.literal("")).default(""),
    assignedSlotId: z.string().optional(),
    matchedReservationId: z.string().uuid().optional(),
    sessionId: z.string().max(128).optional(),
    decision: z.string().optional(),
    denyReason: z.string().optional(),
    confidence: z.number().min(0).max(1).optional(),
    latencyMs: z.number().int().min(0).optional(),
    flags: z.array(z.string()).optional().default([]),
    source: z.string().max(100).optional(),
  }).strict(), rawBody);
  const plate = body.plateNormalized.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const outcome = await withTransaction(async client => {
    const inserted = await client.query(
      `INSERT INTO gate_events(
         id, lot_id, device_id, direction, plate_normalized, plate_raw, plate_display, image_url, crop_image_url, payload
       ) VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
       ON CONFLICT(id) DO NOTHING RETURNING id`,
      [
        body.id, body.lotId, body.deviceId || null, body.direction, plate, body.plateRaw,
        body.plateNormalized, body.imageUrl, "", JSON.stringify(body),
      ]
    );
    if (!inserted.rowCount) {
      const previous = await client.query(
        "SELECT status, decision, session_id AS \"sessionId\" FROM gate_events WHERE id = $1",
        [body.id]
      );
      return { duplicate: true, ...previous.rows[0] };
    }

    if (!plate) {
      await client.query(
        `UPDATE gate_events SET status = 'pending_manual', decision = 'pending',
         deny_reason = $2, updated_at = now() WHERE id = $1`,
        [body.id, body.denyReason || "UNRECOGNIZED_PLATE"]
      );
      return { duplicate: false, status: "pending_manual", decision: "pending" };
    }
    if (
      body.decision === "WAIT_MANUAL" ||
      body.denyReason === "PLATE_NOT_IN_LOT"
    ) {
      await client.query(
        `UPDATE gate_events SET status = 'pending_manual', decision = 'pending',
         deny_reason = $2, updated_at = now() WHERE id = $1`,
        [body.id, body.denyReason || "MANUAL_REVIEW_REQUIRED"]
      );
      return { duplicate: false, status: "pending_manual", decision: "pending" };
    }

    if (body.direction === "in") {
      const candidate = body.matchedReservationId
        ? await client.query(
          "SELECT id, uid, lot_id FROM reservations WHERE id = $1 AND lot_id = $2 AND plate = $3",
          [body.matchedReservationId, body.lotId, plate]
        )
        : await client.query(
          `SELECT id, uid, lot_id FROM reservations
           WHERE plate = $1 AND status = 'active' LIMIT 1`,
          [plate]
        );
      const candidateUid = candidate.rows[0]?.uid as string | null | undefined;
      const vehicle = await client.query("SELECT owner_uid FROM vehicles WHERE plate = $1", [plate]);
      const ownerUid = vehicle.rows[0]?.owner_uid as string | null | undefined;
      const targetUid = candidateUid || ownerUid || null;
      await acquireAdvisoryLocks(client, [
        plateLock(plate),
        ...(targetUid ? [userLock(targetUid)] : []),
      ]);
      const activeSession = await client.query(
        `SELECT id FROM sessions WHERE status = 'active'
         AND (plate = $1 OR ($2::text IS NOT NULL AND uid = $2)) LIMIT 1`,
        [plate, targetUid]
      );
      if (activeSession.rowCount) {
        await client.query(
          `UPDATE gate_events SET status = 'error', decision = 'denied',
           deny_reason = 'ACTIVE_SESSION_EXISTS', updated_at = now() WHERE id = $1`,
          [body.id]
        );
        return { duplicate: false, status: "error", decision: "denied" };
      }
      if (candidate.rows[0] && candidate.rows[0].lot_id !== body.lotId) {
        await client.query(
          `UPDATE gate_events SET status = 'error', decision = 'denied',
           deny_reason = 'RESERVATION_LOT_MISMATCH', updated_at = now() WHERE id = $1`,
          [body.id]
        );
        return { duplicate: false, status: "error", decision: "denied" };
      }

      const reservationResult = candidate.rows[0]
        ? await client.query(
          `SELECT id, uid, lot_id, lot_name, slot_id, reservation_version, plate,
             plate_display, deposit_amount, deposit_status, status, expires_at
           FROM reservations WHERE id = $1 FOR UPDATE`,
          [candidate.rows[0].id]
        )
        : { rows: [], rowCount: 0 };
      const reservation = reservationResult.rows[0];
      if (
        body.matchedReservationId &&
        (!reservation || reservation.status !== "active" ||
         new Date(reservation.expires_at as string).getTime() <= Date.now())
      ) {
        await client.query(
          `UPDATE gate_events SET status = 'error', decision = 'denied',
           deny_reason = 'RESERVATION_NOT_ACTIVE', updated_at = now() WHERE id = $1`,
          [body.id]
        );
        return { duplicate: false, status: "error", decision: "denied" };
      }

      const uid = (reservation?.uid || ownerUid || null) as string | null;
      if (uid) await ensureUserWithClient(client, uid, null);
      const user = uid
        ? await client.query(
          "SELECT default_planned_duration_min FROM users WHERE uid = $1",
          [uid]
        )
        : { rows: [] };
      const assignedSlotId = reservation?.slot_id || body.assignedSlotId || null;
      const slot = assignedSlotId
        ? await client.query(
          `SELECT id, status, sensor_occupied, reservation_id, reservation_version
           FROM slots WHERE lot_id = $1 AND id = $2 FOR UPDATE`,
          [body.lotId, assignedSlotId]
        )
        : await client.query(
          `SELECT id, status, sensor_occupied, reservation_id, reservation_version
           FROM slots WHERE lot_id = $1 AND status = 'available' AND sensor_occupied = false
           ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1`,
          [body.lotId]
        );
      const selectedSlot = slot.rows[0];
      const fencedReservationSlot = reservation &&
        selectedSlot?.status === "reserved" &&
        selectedSlot.reservation_id === reservation.id &&
        Number(selectedSlot.reservation_version) === Number(reservation.reservation_version);
      if (
        !selectedSlot ||
        (reservation && !fencedReservationSlot) ||
        (!reservation && (selectedSlot.status !== "available" || selectedSlot.sensor_occupied))
      ) {
        await client.query(
          `UPDATE gate_events SET status = 'error', decision = 'denied',
           deny_reason = 'SLOT_UNAVAILABLE', updated_at = now() WHERE id = $1`,
          [body.id]
        );
        return { duplicate: false, status: "error", decision: "denied" };
      }

      if (reservation) {
        const guardRows = await client.query(
          `SELECT scope, guard_key, reservation_id, reservation_version
           FROM reservation_guards WHERE reservation_id = $1 FOR UPDATE`,
          [reservation.id]
        );
        const expectedGuards = guardRows.rows.filter(row =>
          Number(row.reservation_version) === Number(reservation.reservation_version) &&
          row.reservation_id === reservation.id &&
          ((row.scope === "plate" && row.guard_key === plate) ||
           (row.scope === "user" && row.guard_key === reservation.uid))
        );
        const hasPlateGuard = expectedGuards.some(row => row.scope === "plate");
        const hasUserGuard = !reservation.uid || expectedGuards.some(row => row.scope === "user");
        if (!hasPlateGuard || !hasUserGuard) {
          await client.query(
            `UPDATE gate_events SET status = 'error', decision = 'denied',
             deny_reason = 'RESERVATION_FENCE_INVALID', updated_at = now() WHERE id = $1`,
            [body.id]
          );
          return { duplicate: false, status: "error", decision: "denied" };
        }
      }

      const sessionId = randomUUID();
      const nowMs = Date.now();
      const plannedMinutes = Number(user.rows[0]?.default_planned_duration_min || 60);
      const lotName = String(reservation?.lot_name || (
        await client.query("SELECT name FROM lots WHERE id = $1", [body.lotId])
      ).rows[0]?.name || "Bãi đỗ thông minh");
      if (reservation) {
        const transitioned = await client.query(
          `UPDATE reservations SET status = 'fulfilled',
             fulfilled_at = now(),
             deposit_status = CASE WHEN deposit_amount > 0 THEN 'applied' ELSE deposit_status END
           WHERE id = $1 AND status = 'active' AND reservation_version = $2
             AND expires_at > now()
           RETURNING id`,
          [reservation.id, reservation.reservation_version]
        );
        if (!transitioned.rowCount) {
          await client.query(
            `UPDATE gate_events SET status = 'error', decision = 'denied',
             deny_reason = 'RESERVATION_NOT_ACTIVE', updated_at = now() WHERE id = $1`,
            [body.id]
          );
          return { duplicate: false, status: "error", decision: "denied" };
        }
        await client.query(
          `DELETE FROM reservation_guards WHERE reservation_id = $1
           AND reservation_version = $2`,
          [reservation.id, reservation.reservation_version]
        );
        await insertOutbox(client, "RESERVATION_FULFILLED", {
          uid,
          reservationId: reservation.id,
          sessionId,
          lotId: body.lotId,
          slotCode: selectedSlot.id,
          reservationVersion: reservation.reservation_version,
        });
      }
      await client.query(
        `INSERT INTO sessions(
          id, uid, plate, plate_display, lot_id, lot_name, assigned_slot_id,
          actual_slot_id, reservation_id, status, entry_time, planned_end_time,
          deposit_applied, entry_image_url
        ) VALUES($1, $2, $3, $4, $5, $6, $7, $7, $8, 'active', to_timestamp($9 / 1000.0),
          to_timestamp($10 / 1000.0), $11, $12)`,
        [
          sessionId, uid, plate, reservation?.plate_display || plate,
          body.lotId, lotName, selectedSlot.id, reservation?.id || null, nowMs,
          nowMs + plannedMinutes * 60_000, Number(reservation?.deposit_amount || 0), body.imageUrl,
        ]
      );
      await client.query(
        `UPDATE slots SET status = 'occupied', reservation_id = NULL,
           reservation_version = NULL, session_id = $3, updated_at = now()
         WHERE lot_id = $1 AND id = $2`,
        [body.lotId, selectedSlot.id, sessionId]
      );
      if (reservation) {
        await insertAuditEvent(
          client,
          "RESERVATION_FULFILLED",
          "reservation",
          reservation.id,
          uid,
          {
            sessionId,
            lotId: body.lotId,
            slotId: selectedSlot.id,
            reservationVersion: reservation.reservation_version,
          }
        );
      }
      await insertAuditEvent(
        client,
        "SESSION_STARTED",
        "session",
        sessionId,
        uid,
        { lotId: body.lotId, slotId: selectedSlot.id, plate }
      );
      if (!reservation) await refreshAvailableSlots(client, body.lotId);
      await client.query(
        `UPDATE gate_events SET status = 'processed', decision = 'accepted',
          assigned_slot_id = $2, matched_reservation_id = $3, session_id = $4,
          updated_at = now() WHERE id = $1`,
        [body.id, selectedSlot.id, reservation?.id || null, sessionId]
      );
      if (uid) {
        await insertOutbox(client, "VEHICLE_ENTERED", {
          uid, sessionId, lotId: body.lotId, lotName, slotCode: selectedSlot.id,
          plate, entryTimeMs: String(nowMs), title: "Xe đã vào bãi",
          body: `Xe ${plate} đã vào bãi ${lotName}, vị trí ô ${selectedSlot.id}.`,
        });
      }
      return {
        duplicate: false, status: "processed", decision: "accepted",
        sessionId, assignedSlotId: selectedSlot.id, matchedReservationId: reservation?.id || null,
      };
    }

    const sessionCandidate = await client.query(
      `SELECT id, uid FROM sessions
       WHERE lot_id = $1 AND plate = $2 AND status = 'active' LIMIT 1`,
      [body.lotId, plate]
    );
    const sessionUid = sessionCandidate.rows[0]?.uid as string | null | undefined;
    await acquireAdvisoryLocks(client, [
      plateLock(plate),
      ...(sessionUid ? [userLock(sessionUid)] : []),
    ]);
    const active = await client.query(
      `SELECT * FROM sessions WHERE lot_id = $1 AND plate = $2 AND status = 'active'
       FOR UPDATE`,
      [body.lotId, plate]
    );
    const session = active.rows[0];
    if (!session) {
      await client.query(
        `UPDATE gate_events SET status = 'pending_manual', decision = 'pending',
         deny_reason = 'PLATE_NOT_IN_LOT', updated_at = now() WHERE id = $1`,
        [body.id]
      );
      return { duplicate: false, status: "pending_manual", decision: "pending" };
    }

    if (body.decision === "DENY" || body.denyReason === "NO_EXIT_REQUEST") {
      await client.query(
        `UPDATE sessions SET waiting_at_exit_gate = true, waiting_at_exit_gate_at = now(),
          waiting_exit_gate_event_id = $2, waiting_exit_image_url = $3 WHERE id = $1`,
        [session.id, body.id, body.imageUrl]
      );
      await client.query(
        `UPDATE gate_events SET status = 'denied', decision = 'denied',
         deny_reason = $2, session_id = $3, updated_at = now() WHERE id = $1`,
        [body.id, body.denyReason || "NO_EXIT_REQUEST", session.id]
      );
      if (session.uid) {
        await insertOutbox(client, "EXIT_WAITING_CONFIRM", {
          uid: session.uid,
          sessionId: session.id,
          lotId: body.lotId,
          plate,
          title: "Xe đang chờ tại Cổng RA",
          body: `Xe ${session.plate_display} đang chờ tại Cổng RA. Mở ứng dụng để xác nhận.`,
        });
      }
      return { duplicate: false, status: "denied", decision: "denied", sessionId: session.id };
    }

    const lot = await client.query(
      `SELECT price_per_block, block_minutes, grace_minutes
       FROM lots WHERE id = $1`,
      [session.lot_id]
    );
    const pricePerBlock = Number(lot.rows[0]?.price_per_block ?? 5000);
    const blockMinutes = Number(lot.rows[0]?.block_minutes ?? 60);
    const graceMinutes = Number(lot.rows[0]?.grace_minutes ?? 15);
    const exitTimeMs = Date.now();
    const durationMin = Math.max(1, Math.ceil(
      Math.max(0, exitTimeMs - new Date(session.entry_time as string).getTime()) / 60_000
    ));
    const depositApplied = Number(session.deposit_applied ?? 0);
    const feeResult = calculateParkingFee(
      durationMin, graceMinutes, blockMinutes, pricePerBlock, depositApplied
    );
    const { fee, amountCharged, depositRefund } = feeResult;
    const invoiceId = `INV-${String(session.id).slice(-6).toUpperCase()}`;
    const payment = session.uid
      ? await client.query(
        `SELECT brand, last4 FROM payment_methods WHERE uid = $1
         ORDER BY is_default DESC, created_at LIMIT 1`,
        [session.uid]
      )
      : { rows: [] };
    const methodLabel = payment.rows[0]
      ? `${payment.rows[0].brand} •••• ${payment.rows[0].last4}`
      : "Thẻ thanh toán ảo (Demo)";
    const closed = await client.query(
      `UPDATE sessions SET status = 'completed', exit_requested = false,
         waiting_at_exit_gate = false, waiting_at_exit_gate_at = NULL,
         waiting_exit_gate_event_id = NULL, waiting_exit_image_url = NULL,
         exit_time = to_timestamp($2 / 1000.0), duration_min = $3, fee = $4,
         deposit_refund = $5, amount_charged = $6, transaction_id = $7,
         exit_image_url = $8
       WHERE id = $1 AND status = 'active' RETURNING id`,
      [session.id, exitTimeMs, durationMin, fee, depositRefund, amountCharged, invoiceId, body.imageUrl]
    );
    if (!closed.rowCount) {
      await client.query(
        `UPDATE gate_events SET status = 'error', decision = 'denied',
         deny_reason = 'SESSION_NOT_ACTIVE', updated_at = now() WHERE id = $1`,
        [body.id]
      );
      return { duplicate: false, status: "error", decision: "denied" };
    }
    if (session.uid && amountCharged > 0) {
      await client.query(
        `INSERT INTO transactions(uid, type, amount, balance_after, session_id,
          method_label, invoice_no, description)
         VALUES($1, 'parking_fee', $2, 0, $3, $4, $5, $6)`,
        [
          session.uid, -amountCharged, session.id, methodLabel, invoiceId,
          `Thanh toán phí đỗ xe ${durationMin} phút tại ${session.lot_name} (${methodLabel})`,
        ]
      );
    }
    const slotId = session.actual_slot_id || session.assigned_slot_id;
    if (slotId) {
      const freed = await client.query(
        `UPDATE slots SET status = CASE WHEN sensor_occupied THEN 'occupied' ELSE 'available' END,
           session_id = NULL, updated_at = now()
         WHERE lot_id = $1 AND id = $2 AND session_id = $3
         RETURNING status`,
        [session.lot_id, slotId, session.id]
      );
      if (freed.rows[0]?.status === "available") await refreshAvailableSlots(client, session.lot_id);
    }
    await client.query(
      `UPDATE gate_events SET status = 'processed', decision = 'accepted',
       session_id = $2, updated_at = now() WHERE id = $1`,
      [body.id, session.id]
    );
    if (session.uid) {
      await insertOutbox(client, "VEHICLE_EXITED", {
        uid: session.uid,
        sessionId: session.id,
        invoiceId,
        amountPaid: String(amountCharged),
        depositRefund: String(depositRefund),
        title: "Xe đã rời bãi",
        body: `Xe ${session.plate_display} đã ra khỏi ${session.lot_name}. Phí đỗ xe: ${fee.toLocaleString("vi-VN")}đ (${methodLabel}).`,
      });
    }
    await insertOutbox(client, "SESSION_COMPLETED", {
      uid: session.uid,
      sessionId: session.id,
      lotId: session.lot_id,
      plate,
    });
    return {
      duplicate: false, status: "processed", decision: "accepted",
      sessionId: session.id, fee, amountCharged, depositRefund, durationMin, invoiceId,
    };
  });
  return { accepted: true, eventId: body.id, ...outcome };
}

let maintenanceRunning = false;
let lastReconciliationAt = 0;

async function expireReservations(): Promise<void> {
  const candidates = await pool.query(
    `SELECT id, uid, plate FROM reservations
     WHERE status = 'active' AND expires_at <= now()
     ORDER BY expires_at LIMIT 100`
  );
  for (const candidate of candidates.rows) {
    await withTransaction(async client => {
      await acquireAdvisoryLocks(client, [
        ...(candidate.uid ? [userLock(candidate.uid)] : []),
        plateLock(candidate.plate),
      ]);
      const current = await client.query(
        `SELECT id, uid, plate, lot_id, lot_name, slot_id, reservation_version, status
         FROM reservations WHERE id = $1 FOR UPDATE`,
        [candidate.id]
      );
      const reservation = current.rows[0];
      if (!reservation || reservation.status !== "active") return;
      const updated = await client.query(
        `UPDATE reservations SET status = 'expired', expired_at = now()
         WHERE id = $1 AND status = 'active' AND expires_at <= now()
         RETURNING id`,
        [reservation.id]
      );
      if (updated.rowCount) await releaseReservation(client, reservation, "expired");
    });
  }
}

async function enqueueExpiringReminders(): Promise<void> {
  const candidates = await pool.query(
    `SELECT id, uid, plate FROM reservations
     WHERE status = 'active' AND reminded_expiring = false
       AND expires_at > now() AND expires_at <= now() + interval '5 minutes'
     ORDER BY expires_at LIMIT 100`
  );
  for (const candidate of candidates.rows) {
    await withTransaction(async client => {
      await acquireAdvisoryLocks(client, [
        ...(candidate.uid ? [userLock(candidate.uid)] : []),
        plateLock(candidate.plate),
      ]);
      const updated = await client.query(
        `UPDATE reservations SET reminded_expiring = true
         WHERE id = $1 AND status = 'active' AND reminded_expiring = false
           AND expires_at > now() AND expires_at <= now() + interval '5 minutes'
         RETURNING id, uid, lot_id, lot_name, slot_id`,
        [candidate.id]
      );
      const reservation = updated.rows[0];
      if (reservation?.uid) {
        await insertOutbox(client, "RESERVATION_EXPIRING", {
          uid: reservation.uid,
          reservationId: reservation.id,
          lotId: reservation.lot_id,
          lotName: reservation.lot_name,
          slotCode: reservation.slot_id,
          title: "Sắp hết hạn giữ chỗ",
          body: `Lượt giữ chỗ ô ${reservation.slot_id} tại ${reservation.lot_name} sắp hết hạn.`,
        });
      }
    });
  }
}

async function reconcileInvariants(): Promise<void> {
  const [reservedSlots, activeReservations, staleGuards, missingGuards] = await Promise.all([
    pool.query(
      `SELECT count(*)::integer AS count FROM slots s
       WHERE s.status = 'reserved' AND 1 <> (
         SELECT count(*) FROM reservations r WHERE r.id = s.reservation_id
           AND r.status = 'active' AND r.reservation_version = s.reservation_version
           AND r.lot_id = s.lot_id AND r.slot_id = s.id
       )`
    ),
    pool.query(
      `SELECT count(*)::integer AS count FROM reservations r
       WHERE r.status = 'active' AND NOT EXISTS (
         SELECT 1 FROM slots s WHERE s.lot_id = r.lot_id AND s.id = r.slot_id
           AND s.status = 'reserved' AND s.reservation_id = r.id
           AND s.reservation_version = r.reservation_version
       )`
    ),
    pool.query(
      `SELECT count(*)::integer AS count FROM reservation_guards g
       WHERE NOT EXISTS (
         SELECT 1 FROM reservations r WHERE r.id = g.reservation_id
           AND r.status = 'active' AND r.reservation_version = g.reservation_version
           AND ((g.scope = 'user' AND r.uid = g.guard_key)
             OR (g.scope = 'plate' AND r.plate = g.guard_key))
       )`
    ),
    pool.query(
      `SELECT count(*)::integer AS count FROM reservations r
       WHERE r.status = 'active' AND (
         NOT EXISTS (SELECT 1 FROM reservation_guards g
           WHERE g.scope = 'plate' AND g.guard_key = r.plate
             AND g.reservation_id = r.id AND g.reservation_version = r.reservation_version)
         OR (r.uid IS NOT NULL AND NOT EXISTS (SELECT 1 FROM reservation_guards g
           WHERE g.scope = 'user' AND g.guard_key = r.uid
             AND g.reservation_id = r.id AND g.reservation_version = r.reservation_version))
       )`
    ),
  ]);
  const counts = {
    reservedSlotsWithoutActiveReservation: Number(reservedSlots.rows[0].count),
    activeReservationsWithoutReservedSlot: Number(activeReservations.rows[0].count),
    staleReservationGuards: Number(staleGuards.rows[0].count),
    activeReservationsWithoutGuards: Number(missingGuards.rows[0].count),
  };
  if (Object.values(counts).some(count => count > 0)) {
    app.log.error({ counts }, "Reservation invariants require investigation.");
  }
}

async function runMaintenance(): Promise<void> {
  if (maintenanceRunning) return;
  maintenanceRunning = true;
  try {
    await expireReservations();
    await enqueueExpiringReminders();
    if (Date.now() - lastReconciliationAt >= 5 * 60_000) {
      await reconcileInvariants();
      lastReconciliationAt = Date.now();
    }
  } catch (error) {
    app.log.error({ err: error }, "Parking maintenance job failed.");
  } finally {
    maintenanceRunning = false;
  }
}

await migrate("src/services/parking-service/migrations");
const stopOutboxPublisher = await startOutboxPublisher();
await app.listen({ host: "0.0.0.0", port });
const maintenanceTimer = setInterval(() => { void runMaintenance(); }, 15_000);

const shutdown = async () => {
  clearInterval(maintenanceTimer);
  await stopOutboxPublisher();
  await app.close();
  await pool.end();
  process.exit(0);
};
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);

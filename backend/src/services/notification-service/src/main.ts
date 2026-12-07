import amqp, { type ConsumeMessage } from "amqplib";
import Fastify from "fastify";
import { z } from "zod";
import {
  firebaseMessaging,
  HttpError,
  migrate,
  pool,
  registerCommonHooks,
  registerHealthRoutes,
  requireUser,
  withTransaction,
} from "../../../common/src/index.js";

const port = Number(process.env.PORT || 8082);
const app = Fastify({ logger: true, bodyLimit: 10 * 1024 });
const notificationTypes = new Set([
  "RESERVATION_CREATED",
  "RESERVATION_CANCELLED",
  "RESERVATION_EXPIRED",
  "RESERVATION_EXPIRING",
  "VEHICLE_ENTERED",
  "VEHICLE_EXITED",
  "WALLET_CHANGED",
  "EXIT_WAITING_CONFIRM",
]);
registerCommonHooks(app);

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new HttpError(400, "INVALID_ARGUMENT", parsed.error.message);
  return parsed.data;
}

registerHealthRoutes(app);
app.get("/ready", async (_request, reply) => {
  await pool.query("SELECT 1");
  return reply.send({ status: "ready" });
});

app.post("/api/v1/notifications/tokens", async (request, reply) => {
  const user = requireUser(request);
  const body = parseBody(z.object({
    token: z.string().min(20).max(4096),
    platform: z.enum(["android", "web"]).default("android"),
  }).strict(), request.body);
  await pool.query(
    `INSERT INTO device_tokens(uid, token, platform)
     VALUES($1, $2, $3)
     ON CONFLICT(uid, token) DO UPDATE SET platform = EXCLUDED.platform, updated_at = now()`,
    [user.uid, body.token, body.platform]
  );
  return reply.code(204).send();
});

app.delete("/api/v1/notifications/tokens", async (request, reply) => {
  const user = requireUser(request);
  const body = parseBody(z.object({ token: z.string().min(20).max(4096) }).strict(), request.body);
  await pool.query("DELETE FROM device_tokens WHERE uid = $1 AND token = $2", [user.uid, body.token]);
  return reply.code(204).send();
});

app.get("/api/v1/notifications/me", async request => {
  const user = requireUser(request);
  const query = parseBody(z.object({
    since: z.string().datetime().optional(),
    limit: z.coerce.number().int().min(1).max(200).default(100),
  }), request.query);
  const result = await pool.query(
    `SELECT id, type, title, body, ref_id AS "refId", data, read,
       event_id AS "eventId",
       (extract(epoch from created_at) * 1000)::bigint AS "createdAt"
     FROM notifications
     WHERE uid = $1 AND ($2::timestamptz IS NULL OR created_at > $2::timestamptz)
     ORDER BY created_at DESC LIMIT $3`,
    [user.uid, query.since || null, query.limit]
  );
  return { items: result.rows };
});

app.patch<{ Params: { id: string } }>("/api/v1/notifications/:id/read", async (request, reply) => {
  const user = requireUser(request);
  const result = await pool.query(
    `UPDATE notifications SET read = true WHERE id = $1 AND uid = $2 RETURNING id`,
    [request.params.id, user.uid]
  );
  if (!result.rowCount) throw new HttpError(404, "NOTIFICATION_NOT_FOUND", "Không tìm thấy thông báo.");
  return reply.code(204).send();
});

app.post("/api/v1/notifications/read-all", async (request, reply) => {
  const user = requireUser(request);
  await pool.query("UPDATE notifications SET read = true WHERE uid = $1 AND read = false", [user.uid]);
  return reply.code(204).send();
});

async function dispatchMessage(channel: amqp.Channel, message: ConsumeMessage): Promise<void> {
  const event = JSON.parse(message.content.toString()) as {
    eventId?: string;
    type?: string;
    payload?: Record<string, unknown>;
  };
  const eventId = z.string().uuid().parse(event.eventId);
  const type = z.string().min(1).parse(event.type);
  const payload = z.record(z.string(), z.unknown()).parse(event.payload);
  if (!notificationTypes.has(type)) {
    channel.ack(message);
    return;
  }
  const uid = typeof payload.uid === "string" ? payload.uid : "";
  if (!uid) {
    app.log.warn({ eventId, type }, "Notification event missing uid.");
    channel.ack(message);
    return;
  }

  const title = typeof payload.title === "string" ? payload.title : type;
  const body = typeof payload.body === "string" ? payload.body : "";
  const refId = String(payload.reservationId || payload.sessionId || payload.refId || "");
  const saved = await withTransaction(async client => {
    const inserted = await client.query(
      `INSERT INTO notifications(uid, event_id, type, title, body, ref_id, data)
       VALUES($1, $2, $3, $4, $5, $6, $7::jsonb)
       ON CONFLICT(uid, event_id) DO NOTHING
       RETURNING id`,
      [uid, eventId, type, title, body, refId, JSON.stringify(payload)]
    );
    const existing = inserted.rowCount
      ? inserted.rows[0]
      : (await client.query(
        "SELECT id, delivery_status FROM notifications WHERE uid = $1 AND event_id = $2",
        [uid, eventId]
      )).rows[0];
    return existing as { id: string; delivery_status?: string };
  });

  if (saved.delivery_status === "SENT" || saved.delivery_status === "NO_TOKEN") {
    channel.ack(message);
    return;
  }

  const tokenRows = await pool.query("SELECT token FROM device_tokens WHERE uid = $1", [uid]);
  const tokens = tokenRows.rows.map(row => row.token as string);
  if (tokens.length === 0) {
    await pool.query(
      "UPDATE notifications SET delivery_status = 'NO_TOKEN' WHERE id = $1",
      [saved.id]
    );
    channel.ack(message);
    return;
  }

  const data = Object.fromEntries(
    Object.entries(payload)
      .filter((entry): entry is [string, string | number | boolean] =>
        entry[1] === null || ["string", "number", "boolean"].includes(typeof entry[1])
      )
      .map(([key, value]) => [key, String(value ?? "")])
  );
  data.type = type;
  data.eventId = eventId;
  data.title = title;
  data.body = body;

  let failedCount = 0;
  const deadTokens: string[] = [];
  for (let offset = 0; offset < tokens.length; offset += 500) {
    const batch = tokens.slice(offset, offset + 500);
    const response = await firebaseMessaging.sendEachForMulticast({
      tokens: batch,
      data,
      android: { priority: "high" },
    });
    response.responses.forEach((result, index) => {
      if (result.success || !result.error) return;
      if (
        result.error.code === "messaging/registration-token-not-registered" ||
        result.error.code === "messaging/invalid-registration-token"
      ) {
        deadTokens.push(batch[index]);
      } else {
        failedCount++;
      }
    });
  }
  if (deadTokens.length) {
    await pool.query(
      "DELETE FROM device_tokens WHERE uid = $1 AND token = ANY($2::text[])",
      [uid, deadTokens]
    );
  }
  if (failedCount) {
    await pool.query(
      `UPDATE notifications SET delivery_attempts = delivery_attempts + 1
       WHERE id = $1`,
      [saved.id]
    );
    throw new Error(`FCM delivery failed for ${failedCount} token(s).`);
  }
  await pool.query(
    `UPDATE notifications SET delivery_status = 'SENT', delivery_attempts = delivery_attempts + 1,
       delivered_at = now() WHERE id = $1`,
    [saved.id]
  );
  channel.ack(message);
}

await migrate("src/services/notification-service/migrations");
await app.listen({ host: "0.0.0.0", port });

const rabbitUrl: string = process.env.RABBITMQ_URL || "";
if (!rabbitUrl) throw new Error("RABBITMQ_URL must be configured.");
let consumerConnection: amqp.ChannelModel | null = null;
let consumerChannel: amqp.Channel | null = null;
let stopping = false;

async function connectConsumer(): Promise<void> {
  while (!stopping) {
    try {
      consumerConnection = await amqp.connect(rabbitUrl);
      const activeConnection = consumerConnection;
      activeConnection.on("close", () => {
        consumerConnection = null;
        consumerChannel = null;
        if (!stopping) setTimeout(() => { void connectConsumer(); }, 3_000);
      });
      activeConnection.on("error", error => {
        app.log.error({ err: error }, "Notification consumer connection error.");
      });
      consumerChannel = await consumerConnection.createChannel();
      await consumerChannel.assertExchange("parking.events", "topic", { durable: true });
      await consumerChannel.assertQueue("parking.notifications", { durable: true });
      await consumerChannel.bindQueue("parking.notifications", "parking.events", "parking.#");
      await consumerChannel.prefetch(10);
      await consumerChannel.consume("parking.notifications", message => {
        if (!message || !consumerChannel) return;
        const activeChannel = consumerChannel;
        void dispatchMessage(activeChannel, message).catch(error => {
          app.log.error({ err: error }, "Notification event processing failed.");
          if (error instanceof SyntaxError || error instanceof z.ZodError) {
            activeChannel.ack(message);
            return;
          }
          setTimeout(() => {
            try {
              activeChannel.nack(message, false, true);
            } catch (nackError) {
              app.log.warn({ err: nackError }, "Unable to requeue notification event.");
            }
          }, 3_000);
        });
      });
      app.log.info("Notification consumer connected.");
      return;
    } catch (error) {
      app.log.error({ err: error }, "Notification consumer connection failed.");
      await new Promise(resolve => setTimeout(resolve, 3_000));
    }
  }
}

void connectConsumer();

const shutdown = async () => {
  stopping = true;
  await consumerChannel?.close();
  await consumerConnection?.close();
  await app.close();
  await pool.end();
  process.exit(0);
};
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);

import { randomUUID } from "node:crypto";
import amqp from "amqplib";
import type { PoolClient } from "pg";
import { pool } from "./database.js";

export interface OutboxEvent {
  eventId: string;
  type: string;
  payload: Record<string, unknown>;
}

export async function insertOutbox(
  client: PoolClient,
  type: string,
  payload: Record<string, unknown>,
  eventId = randomUUID()
): Promise<OutboxEvent> {
  const event = { eventId, type, payload };
  await client.query(
    `INSERT INTO outbox (event_id, routing_key, envelope)
     VALUES ($1, $2, $3::jsonb)`,
    [eventId, `parking.${type.toLowerCase().replace(/_/g, ".")}`, JSON.stringify(event)]
  );
  return event;
}

export async function startOutboxPublisher(): Promise<() => Promise<void>> {
  const url = process.env.RABBITMQ_URL;
  if (!url) throw new Error("RABBITMQ_URL must be configured.");
  let stopping = false;
  let channel: amqp.ConfirmChannel | null = null;
  let connection: amqp.ChannelModel | null = null;
  let timer: NodeJS.Timeout | null = null;
  let polling = false;

  const connect = async (): Promise<void> => {
    while (!stopping && !channel) {
      try {
        connection = await amqp.connect(url);
        const confirmChannel = await connection.createConfirmChannel();
        await confirmChannel.assertExchange("parking.events", "topic", { durable: true });
        confirmChannel.on("close", () => { channel = null; connection = null; });
        confirmChannel.on("error", error => console.error("RABBITMQ_CHANNEL_ERROR", error));
        channel = confirmChannel;
      } catch (error) {
        console.error("RABBITMQ_CONNECT_FAILED", error);
        await new Promise(resolve => setTimeout(resolve, 3_000));
      }
    }
  };

  const poll = async (): Promise<void> => {
    if (polling || stopping) return;
    polling = true;
    try {
      await connect();
      const currentChannel = channel;
      if (!currentChannel) return;
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const pending = await client.query(
          `SELECT id, event_id, routing_key, envelope
           FROM outbox
           WHERE status = 'PENDING' AND next_attempt_at <= now()
           ORDER BY created_at LIMIT 20 FOR UPDATE SKIP LOCKED`
        );
        for (const event of pending.rows) {
          try {
            currentChannel.publish(
              "parking.events",
              event.routing_key,
              Buffer.from(JSON.stringify(event.envelope)),
              { persistent: true, contentType: "application/json", messageId: event.event_id }
            );
            await currentChannel.waitForConfirms();
            await client.query(
              "UPDATE outbox SET status = 'SENT', sent_at = now() WHERE id = $1",
              [event.id]
            );
          } catch (error) {
            console.error("OUTBOX_PUBLISH_FAILED", { eventId: event.event_id, error });
            await client.query(
              `UPDATE outbox SET attempt_count = attempt_count + 1,
               next_attempt_at = now() + interval '3 seconds' WHERE id = $1`,
              [event.id]
            );
          }
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        console.error("OUTBOX_TRANSACTION_FAILED", error);
      } finally {
        client.release();
      }
    } catch (error) {
      console.error("OUTBOX_POLL_FAILED", error);
    } finally {
      polling = false;
    }
  };

  timer = setInterval(() => { void poll(); }, 500);
  void poll();

  return async () => {
    stopping = true;
    if (timer) clearInterval(timer);
    if (channel) await channel.close();
    if (connection) await connection.close();
    channel = null;
    connection = null;
  };
}

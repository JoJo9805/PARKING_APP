import { onSchedule } from "firebase-functions/v2/scheduler";
import * as admin from "firebase-admin";
import { REGION } from "../config";
import { dispatchOutboxEvent } from "../services/outboxService";

/** Retries notifications left pending after an FCM or function failure. */
export const outboxCron = onSchedule(
  { schedule: "every 1 minutes", region: REGION },
  async () => {
    const db = admin.firestore();
    const [pending, processing] = await Promise.all([
      db.collection("outbox").where("status", "==", "PENDING").limit(25).get(),
      db.collection("outbox").where("status", "==", "PROCESSING").limit(25).get(),
    ]);
    const ids = [...pending.docs, ...processing.docs].map(doc => doc.id);
    await Promise.all(ids.map(async id => {
      try { await dispatchOutboxEvent(id); }
      catch (error) { console.warn("OUTBOX_DISPATCH_FAILED", { eventId: id, error }); }
    }));
  }
);

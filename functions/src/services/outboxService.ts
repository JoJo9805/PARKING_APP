import { FieldValue } from "firebase-admin/firestore";
import * as admin from "firebase-admin";
import { FcmPayloadData, FcmService } from "./fcmService";

export type OutboxNotification = {
  uid: string;
  data: FcmPayloadData;
  inbox: { title: string; body: string; refId?: string };
};

export function enqueueNotification(
  transaction: FirebaseFirestore.Transaction,
  eventRef: FirebaseFirestore.DocumentReference,
  event: OutboxNotification
): void {
  transaction.set(eventRef, {
    kind: "FCM",
    status: "PENDING",
    attemptCount: 0,
    ...event,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
}

/** Claims a pending/abandoned event and sends it once the claim is committed. */
export async function dispatchOutboxEvent(eventId: string): Promise<boolean> {
  const db = admin.firestore();
  const eventRef = db.collection("outbox").doc(eventId);
  const claimId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const event = await db.runTransaction(async transaction => {
    const snapshot = await transaction.get(eventRef);
    if (!snapshot.exists) return null;
    const data = snapshot.data() || {};
    const leaseUntilMs = typeof data.leaseUntil?.toMillis === "function"
      ? data.leaseUntil.toMillis()
      : 0;
    const leaseExpired = leaseUntilMs <= Date.now();
    if (data.status === "SENT" || (data.status === "PROCESSING" && !leaseExpired)) return null;
    if (data.kind !== "FCM" || !data.uid || !data.data || !data.inbox) return null;

    transaction.update(eventRef, {
      status: "PROCESSING",
      claimId,
      leaseUntil: new Date(Date.now() + 120_000),
      attemptCount: Number(data.attemptCount || 0) + 1,
      updatedAt: FieldValue.serverTimestamp(),
    });
    return data as OutboxNotification;
  });
  if (!event) return false;

  try {
    await FcmService.sendDataOnly(
      event.uid,
      { ...event.data, eventId },
      event.inbox,
      eventId
    );
    await db.runTransaction(async transaction => {
      const current = await transaction.get(eventRef);
      if (current.data()?.claimId !== claimId) return;
      transaction.update(eventRef, {
        status: "SENT",
        sentAt: FieldValue.serverTimestamp(),
        leaseUntil: FieldValue.delete(),
        claimId: FieldValue.delete(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    });
    return true;
  } catch (error) {
    await db.runTransaction(async transaction => {
      const current = await transaction.get(eventRef);
      if (current.data()?.claimId !== claimId) return;
      transaction.update(eventRef, {
        status: "PENDING",
        leaseUntil: FieldValue.delete(),
        claimId: FieldValue.delete(),
        lastError: error instanceof Error ? error.message : String(error),
        updatedAt: FieldValue.serverTimestamp(),
      });
    });
    throw error;
  }
}

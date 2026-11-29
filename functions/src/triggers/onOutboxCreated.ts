import { onDocumentCreated } from "firebase-functions/v2/firestore";
import { REGION } from "../config";
import { dispatchOutboxEvent } from "../services/outboxService";

export const onOutboxCreated = onDocumentCreated(
  { document: "outbox/{eventId}", region: REGION },
  async event => {
    await dispatchOutboxEvent(event.params.eventId);
  }
);

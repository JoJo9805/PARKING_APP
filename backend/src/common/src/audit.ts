import type { PoolClient } from "pg";

export async function insertAuditEvent(
  client: PoolClient,
  action: string,
  entityType: string,
  entityId: string,
  actorUid: string | null,
  details: Record<string, unknown> = {}
): Promise<void> {
  await client.query(
    `INSERT INTO audit_events(actor_uid, action, entity_type, entity_id, details)
     VALUES($1, $2, $3, $4, $5::jsonb)`,
    [actorUid, action, entityType, entityId, JSON.stringify(details)]
  );
}

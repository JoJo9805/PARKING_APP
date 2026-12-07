ALTER TABLE device_commands
  ADD COLUMN IF NOT EXISTS claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS result jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS device_commands_pending_idx
  ON device_commands(device_id, status, created_at);

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  uid text PRIMARY KEY,
  email text,
  display_name text NOT NULL DEFAULT '',
  locale text NOT NULL DEFAULT 'vi',
  wallet_balance bigint NOT NULL DEFAULT 0 CHECK (wallet_balance >= 0),
  default_vehicle_id text,
  default_planned_duration_min integer NOT NULL DEFAULT 60 CHECK (default_planned_duration_min > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS lots (
  id text PRIMARY KEY,
  name text NOT NULL,
  address text NOT NULL DEFAULT '',
  latitude double precision,
  longitude double precision,
  available_slots integer NOT NULL DEFAULT 0,
  total_slots integer NOT NULL DEFAULT 0,
  price_per_block integer NOT NULL DEFAULT 5000,
  block_minutes integer NOT NULL DEFAULT 60,
  grace_minutes integer NOT NULL DEFAULT 15,
  device_id text,
  status text NOT NULL DEFAULT 'active',
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS slots (
  lot_id text NOT NULL REFERENCES lots(id),
  id text NOT NULL,
  zone text NOT NULL DEFAULT '',
  sensor_occupied boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'available'
    CHECK (status IN ('available', 'reserved', 'occupied')),
  reservation_id uuid,
  reservation_version integer,
  session_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (lot_id, id)
);

CREATE TABLE IF NOT EXISTS vehicles (
  plate text PRIMARY KEY,
  owner_uid text REFERENCES users(uid),
  plate_display text NOT NULL,
  type text NOT NULL DEFAULT 'car',
  nickname text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS vehicles_owner_idx ON vehicles(owner_uid);

CREATE TABLE IF NOT EXISTS reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  uid text,
  lot_id text NOT NULL REFERENCES lots(id),
  lot_name text NOT NULL,
  slot_id text NOT NULL,
  reservation_version integer NOT NULL CHECK (reservation_version > 0),
  plate text NOT NULL,
  plate_display text NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'cancelled', 'expired', 'fulfilled')),
  created_by text NOT NULL DEFAULT 'user',
  created_by_uid text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  reminded_expiring boolean NOT NULL DEFAULT false,
  extend_count integer NOT NULL DEFAULT 0,
  max_extend_count integer NOT NULL DEFAULT 1,
  deposit_amount bigint NOT NULL DEFAULT 0,
  deposit_status text NOT NULL DEFAULT 'none',
  cancel_reason text,
  cancelled_at timestamptz,
  expired_at timestamptz,
  fulfilled_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS reservation_active_user_unique
  ON reservations(uid) WHERE status = 'active' AND uid IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS reservation_active_plate_unique
  ON reservations(plate) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS reservations_expiry_idx
  ON reservations(expires_at) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS reservations_created_idx ON reservations(created_at DESC);

CREATE TABLE IF NOT EXISTS sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  uid text,
  plate text NOT NULL,
  plate_display text NOT NULL,
  lot_id text NOT NULL REFERENCES lots(id),
  lot_name text NOT NULL,
  assigned_slot_id text NOT NULL DEFAULT '',
  actual_slot_id text NOT NULL DEFAULT '',
  reservation_id uuid REFERENCES reservations(id),
  status text NOT NULL CHECK (status IN ('active', 'completed')),
  entry_time timestamptz NOT NULL DEFAULT now(),
  planned_end_time timestamptz NOT NULL,
  exit_time timestamptz,
  reminded_long_parking boolean NOT NULL DEFAULT false,
  duration_min integer NOT NULL DEFAULT 0,
  fee bigint NOT NULL DEFAULT 0,
  deposit_applied bigint NOT NULL DEFAULT 0,
  deposit_refund bigint NOT NULL DEFAULT 0,
  amount_charged bigint NOT NULL DEFAULT 0,
  transaction_id text,
  entry_image_url text NOT NULL DEFAULT '',
  exit_image_url text NOT NULL DEFAULT '',
  exit_requested boolean NOT NULL DEFAULT false,
  exit_requested_at timestamptz,
  exit_request_expires_at timestamptz,
  waiting_at_exit_gate boolean NOT NULL DEFAULT false,
  waiting_at_exit_gate_at timestamptz,
  waiting_exit_gate_event_id text,
  waiting_exit_image_url text,
  closed_by_admin boolean NOT NULL DEFAULT false,
  close_reason text,
  flags jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS sessions_active_plate_unique
  ON sessions(plate) WHERE status = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS sessions_active_user_unique
  ON sessions(uid) WHERE status = 'active' AND uid IS NOT NULL;
CREATE INDEX IF NOT EXISTS sessions_uid_created_idx ON sessions(uid, entry_time DESC);

CREATE TABLE IF NOT EXISTS reservation_guards (
  scope text NOT NULL CHECK (scope IN ('user', 'plate')),
  guard_key text NOT NULL,
  reservation_id uuid NOT NULL REFERENCES reservations(id),
  reservation_version integer NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(scope, guard_key)
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  uid text NOT NULL,
  request_id uuid NOT NULL,
  request_fingerprint text NOT NULL,
  result jsonb NOT NULL,
  reservation_id uuid NOT NULL REFERENCES reservations(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(uid, request_id)
);

CREATE TABLE IF NOT EXISTS payment_methods (
  id text NOT NULL,
  uid text NOT NULL REFERENCES users(uid),
  brand text NOT NULL DEFAULT 'Visa',
  last4 text NOT NULL DEFAULT '0000',
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(uid, id)
);

CREATE TABLE IF NOT EXISTS transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  uid text NOT NULL REFERENCES users(uid),
  type text NOT NULL,
  amount bigint NOT NULL,
  balance_after bigint NOT NULL,
  session_id uuid REFERENCES sessions(id),
  reservation_id uuid REFERENCES reservations(id),
  method_label text NOT NULL DEFAULT '',
  invoice_no text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS transactions_uid_created_idx ON transactions(uid, created_at DESC);

CREATE TABLE IF NOT EXISTS gate_events (
  id text PRIMARY KEY,
  lot_id text NOT NULL,
  device_id text,
  direction text NOT NULL CHECK (direction IN ('in', 'out')),
  plate_normalized text NOT NULL DEFAULT '',
  plate_raw text NOT NULL DEFAULT '',
  plate_display text NOT NULL DEFAULT '',
  image_url text NOT NULL DEFAULT '',
  crop_image_url text NOT NULL DEFAULT '',
  decision text,
  status text NOT NULL DEFAULT 'pending',
  deny_reason text,
  assigned_slot_id text,
  matched_reservation_id uuid REFERENCES reservations(id),
  session_id uuid REFERENCES sessions(id),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gate_events_created_idx ON gate_events(created_at DESC);

CREATE TABLE IF NOT EXISTS devices (
  id text PRIMARY KEY,
  lot_id text,
  name text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'offline',
  last_seen_at timestamptz
);

CREATE TABLE IF NOT EXISTS device_commands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id text NOT NULL,
  action text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending',
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE TABLE IF NOT EXISTS outbox (
  id bigserial PRIMARY KEY,
  event_id uuid UNIQUE NOT NULL,
  routing_key text NOT NULL,
  envelope jsonb NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SENT', 'FAILED')),
  attempt_count integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
CREATE INDEX IF NOT EXISTS parking_outbox_pending_idx
  ON outbox(next_attempt_at, created_at) WHERE status = 'PENDING';

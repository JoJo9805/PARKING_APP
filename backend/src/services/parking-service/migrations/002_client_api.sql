ALTER TABLE lots
  ADD COLUMN IF NOT EXISTS photos jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS is_live boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS device_online boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS deposit_amount bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS free_cancel_minutes integer NOT NULL DEFAULT 2,
  ADD COLUMN IF NOT EXISTS hold_duration_minutes integer NOT NULL DEFAULT 15,
  ADD COLUMN IF NOT EXISTS max_extend_count integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS vehicle_types jsonb NOT NULL DEFAULT '["car"]'::jsonb,
  ADD COLUMN IF NOT EXISTS has_roof boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS has_ev boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS open_hours text NOT NULL DEFAULT '24/7',
  ADD COLUMN IF NOT EXISTS rating real NOT NULL DEFAULT 4.5,
  ADD COLUMN IF NOT EXISTS rating_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cam_online boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS barrier_open boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS barrier_in_open boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS barrier_out_open boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS gate_in_state text NOT NULL DEFAULT 'IDLE',
  ADD COLUMN IF NOT EXISTS gate_out_state text NOT NULL DEFAULT 'IDLE';

ALTER TABLE payment_methods
  ADD COLUMN IF NOT EXISTS holder_name text NOT NULL DEFAULT '';

ALTER TABLE devices
  ADD COLUMN IF NOT EXISTS type text NOT NULL DEFAULT 'gate_controller',
  ADD COLUMN IF NOT EXISTS online boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS barrier_in_open boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS barrier_out_open boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS gate_in_state text NOT NULL DEFAULT 'IDLE',
  ADD COLUMN IF NOT EXISTS gate_out_state text NOT NULL DEFAULT 'IDLE',
  ADD COLUMN IF NOT EXISTS simulator boolean NOT NULL DEFAULT false;

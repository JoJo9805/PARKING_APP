INSERT INTO lots (
  id, name, address, latitude, longitude,
  available_slots, total_slots, price_per_block, block_minutes, grace_minutes,
  device_id, status, is_live, device_online, deposit_amount,
  free_cancel_minutes, hold_duration_minutes, max_extend_count,
  vehicle_types, has_roof, has_ev, open_hours, rating, rating_count
) VALUES (
  'lot_live_01',
  'Bãi đỗ Thông Minh A-B (Web Giả lập)',
  'Số 1 Đại Cồ Việt, Hai Bà Trưng, Hà Nội',
  21.005, 105.843,
  4, 4, 20000, 60, 0,
  'WEB_SIM_01', 'active', true, false, 0,
  2, 15, 1,
  '["car"]'::jsonb, true, true, '24/7', 4.9, 128
) ON CONFLICT (id) DO NOTHING;

INSERT INTO slots (lot_id, id, zone, sensor_occupied, status) VALUES
  ('lot_live_01', 'A1', 'A', false, 'available'),
  ('lot_live_01', 'A2', 'A', false, 'available'),
  ('lot_live_01', 'B1', 'B', false, 'available'),
  ('lot_live_01', 'B2', 'B', false, 'available')
ON CONFLICT (lot_id, id) DO NOTHING;

INSERT INTO devices (id, lot_id, name, type, status, online, simulator)
VALUES ('WEB_SIM_01', 'lot_live_01', 'Web Parking Simulator', 'web_simulator', 'offline', false, true)
ON CONFLICT (id) DO NOTHING;

UPDATE lots
SET device_id = 'WEB_SIM_01',
    name = CASE
      WHEN name ILIKE '%esp32%' THEN 'Bãi đỗ Thông Minh A-B (Web Giả lập)'
      ELSE name
    END
WHERE device_id = 'ESP32_PARKING_01';

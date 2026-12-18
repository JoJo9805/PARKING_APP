INSERT INTO lots (
  id, name, address, latitude, longitude,
  photos, available_slots, total_slots,
  price_per_block, block_minutes, grace_minutes,
  device_id, status, is_live, device_online,
  deposit_amount, free_cancel_minutes, hold_duration_minutes, max_extend_count,
  vehicle_types, has_roof, has_ev, open_hours, rating, rating_count
) VALUES
  (
    'lot_mock_01',
    'Bãi xe Công viên Thống Nhất',
    '354A Lê Duẩn, Hai Bà Trưng, Hà Nội',
    21.0128, 105.8415,
    '["https://images.unsplash.com/photo-1506521781263-d8422e82f27a?auto=format&fit=crop&w=800&q=80"]'::jsonb,
    18, 40,
    10000, 30, 5,
    NULL, 'active', false, false,
    5000, 2, 15, 1,
    '["car", "motorbike"]'::jsonb, false, false, '06:00 - 22:00', 4.4, 86
  ),
  (
    'lot_mock_02',
    'Hầm đỗ xe Vincom Center Bà Triệu',
    '191 Bà Triệu, Hai Bà Trưng, Hà Nội',
    21.0114, 105.8496,
    '["https://images.unsplash.com/photo-1590674899484-d5640e854abe?auto=format&fit=crop&w=800&q=80"]'::jsonb,
    12, 60,
    25000, 30, 5,
    NULL, 'active', false, false,
    5000, 2, 15, 1,
    '["car", "motorbike"]'::jsonb, true, true, '08:00 - 22:30', 4.8, 214
  ),
  (
    'lot_mock_03',
    'Bãi đỗ xe Times City Mega Mall',
    '458 Minh Khai, Hai Bà Trưng, Hà Nội',
    20.9952, 105.8685,
    '["https://images.unsplash.com/photo-1573348722427-f1d6819fdf98?auto=format&fit=crop&w=800&q=80"]'::jsonb,
    45, 120,
    15000, 30, 5,
    NULL, 'active', false, false,
    5000, 2, 15, 1,
    '["car", "motorbike"]'::jsonb, true, true, '24/7', 4.7, 342
  ),
  (
    'lot_mock_04',
    'Bãi đỗ xe Ga Hà Nội',
    '120 Lê Duẩn, Hoàn Kiếm, Hà Nội',
    21.0245, 105.8412,
    '["https://images.unsplash.com/photo-1486006920555-c77dce18193b?auto=format&fit=crop&w=800&q=80"]'::jsonb,
    0, 35,
    15000, 30, 5,
    NULL, 'active', false, false,
    5000, 2, 15, 1,
    '["car"]'::jsonb, false, false, '24/7', 4.1, 67
  ),
  (
    'lot_mock_05',
    'Hầm đỗ xe Royal City Nguyễn Trãi',
    '72A Nguyễn Trãi, Thanh Xuân, Hà Nội',
    21.0029, 105.8153,
    '["https://images.unsplash.com/photo-1542314831-068cd1dbfeeb?auto=format&fit=crop&w=800&q=80"]'::jsonb,
    32, 100,
    10000, 30, 5,
    NULL, 'active', false, false,
    5000, 2, 15, 1,
    '["car", "motorbike"]'::jsonb, true, false, '24/7', 4.6, 195
  ),
  (
    'lot_mock_06',
    'Bãi đỗ xe Tràng Tiền Plaza',
    '24 Hai Bà Trưng, Hoàn Kiếm, Hà Nội',
    21.0249, 105.8535,
    '["https://images.unsplash.com/photo-1526628953301-3e589a6a8b74?auto=format&fit=crop&w=800&q=80"]'::jsonb,
    6, 30,
    40000, 30, 5,
    NULL, 'active', false, false,
    5000, 2, 15, 1,
    '["car"]'::jsonb, true, true, '09:00 - 22:00', 4.9, 153
  )
ON CONFLICT (id) DO NOTHING;

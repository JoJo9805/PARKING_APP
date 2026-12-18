# Tài Liệu Kỹ Thuật Backend — Hệ Thống Bãi Đỗ Xe Thông Minh (Smart Parking)

Tài liệu này giải thích chi tiết kiến trúc, cơ sở dữ liệu, API, các luồng nghiệp vụ, cơ chế đảm bảo độ tin cậy và hướng dẫn vận hành phần **Backend** của dự án `PARKING_APP`, được tổng hợp trực tiếp từ mã nguồn thực tế trong repository.

---

## 1. Tổng quan kiến trúc Backend

Trong repository hiện tại tồn tại **hai thế hệ backend song song** phản ánh quá trình chuyển đổi kiến trúc từ Firebase Serverless sang Microservices tự chủ:

1. **Backend chính hiện tại (`../backend/`) — Kiến trúc Microservices (Node.js + Fastify + PostgreSQL + RabbitMQ):**
   - Được đóng gói và điều phối bằng Docker Compose với 3 service Node.js/TypeScript (`api-gateway`, `parking-service`, `notification-service`), 2 cơ sở dữ liệu PostgreSQL độc lập (`parking-db`, `notification-db`) và 1 message broker `RabbitMQ`.
   - Cả ứng dụng di động Android (`../android-app/`, qua `ParkingApiClient`) và bảng điều khiển quản trị Web (`../admin-web/`, qua `adminApi.ts`, `useParkingData.ts`, `simulatorService.ts`) hiện đều đang gọi trực tiếp tới REST API `/api/v1/*` của hệ thống này.
2. **Dịch vụ Firebase tiếp tục sử dụng (Auth & FCM):**
   - **Firebase Authentication** vẫn đóng vai trò nhà cung cấp danh tính (Identity Provider). Mọi request từ Android App và Web Admin đều gửi **Firebase ID Token** qua header `Authorization: Bearer <token>`; quyền quản trị được xác định bằng Custom Claim `admin: true`.
   - **Firebase Cloud Messaging (FCM)** được `notification-service` sử dụng để đẩy thông báo dạng `data-only` xuống thiết bị Android.
3. **Backend Firebase Serverless cũ / song song (`../functions/` + rules ở thư mục gốc):**
   - Sử dụng **Firebase Cloud Functions v2** (TypeScript, Node 20, region `asia-southeast1`), **Cloud Firestore**, **Cloud Storage** và **Firebase Hosting**.
   - Hiện vẫn được giữ lại trong repo cùng bộ script khởi tạo dữ liệu (`seed.ts`, `setAdminClaim.ts`, `mockFcmPush.ts`), security rules (`firestore.rules`, `storage.rules`) và bộ unit test đối soát với `../contracts/`.

### Sơ đồ kiến trúc tổng thể (`backend/`)

```mermaid
flowchart TB
    subgraph Clients["Ứng dụng & Giả lập Client"]
        AND["Android App (Kotlin)"]
        WEB["Admin Web &amp; Web Giả lập (React + Vite)"]
    end

    subgraph Firebase["Dịch vụ Firebase Cloud"]
        AUTH["Firebase Authentication"]
        FCM["Firebase Cloud Messaging (FCM)"]
    end

    subgraph Backend["Backend Microservices (Docker Compose)"]
        GW["api-gateway (:8080)<br/>CORS, Auth, Proxy"]
        PS["parking-service (:8081)<br/>Nghiệp vụ đỗ xe &amp; Cron bảo trì"]
        NS["notification-service (:8082)<br/>Consumer &amp; FCM Dispatcher"]
        PDB[("parking-db<br/>PostgreSQL 16")]
        NDB[("notification-db<br/>PostgreSQL 16")]
        RMQ["RabbitMQ 4.1<br/>Exchange: parking.events"]
    end

    AND -- "HTTPS + Bearer ID Token" --> GW
    WEB -- "HTTPS + Bearer ID Token" --> GW

    GW -. "Verify ID Token" .-> AUTH
    PS -. "Verify ID Token (Direct/Common)" .-> AUTH

    GW -- "Proxy /api/v1/*" --> PS
    GW -- "Proxy /api/v1/notifications/*" --> NS

    PS <--> PDB
    PS -- "Outbox Poller (500ms)" --> RMQ
    RMQ -- "Queue: parking.notifications" --> NS
    NS <--> NDB
    NS -- "Multicast Data-Only" --> FCM
    FCM -. "Push Notification" .-> AND
```

### Cấu trúc thư mục liên quan đến Backend

| Đường dẫn | Vai trò |
| :--- | :--- |
| `../backend/` | Backend Microservices chính (Fastify 5, PostgreSQL 16, RabbitMQ 4.1, Docker Compose) |
| `../backend/src/common/` | Thư viện dùng chung: kết nối PostgreSQL, migration, advisory lock, Firebase Admin, HTTP hooks, Outbox, Audit |
| `../backend/src/services/api-gateway/` | Cổng vào duy nhất `:8080`, xử lý CORS, xác thực JWT/Internal Token và Reverse Proxy |
| `../backend/src/services/parking-service/` | Service nghiệp vụ lõi `:8081` (bãi đỗ, đặt chỗ, phiên đỗ, ví, cổng vào/ra, thiết bị, worker bảo trì) |
| `../backend/src/services/notification-service/` | Service thông báo `:8082` (lưu device token, inbox thông báo, tiêu thụ RabbitMQ và gửi FCM) |
| `../functions/` | Backend Cloud Functions v2 (TypeScript) dùng Firestore, FCM và scripts quản trị (`seed`, `setAdminClaim`) |
| `../contracts/` | Bộ test vector dùng chung (`fee_test_cases.json`, `plate_test_cases.json`) làm chuẩn đối soát logic |
| `../firebase.json` | Cấu hình Firebase Emulators (Auth `9099`, Functions `5001`, Firestore `8080`, Storage `9199`, Hosting `5000`, UI `4000`) |
| `../firestore.rules` | Quy tắc phân quyền truy cập trực tiếp Cloud Firestore |
| `../firestore.indexes.json` | 7 Composite Indexes phục vụ truy vấn Firestore |
| `../storage.rules` | Quy tắc phân quyền đọc/ghi ảnh bãi đỗ (`lot_photos/`) và ảnh biển số (`plate_images/`, `gate/`) |

---

## 2. Kiến trúc Microservices (`backend/`) — Chi tiết từng thành phần

Toàn bộ workspace `../backend/` chạy trên **Node.js 24** (`>=24 <25`), sử dụng ESM (`"type": "module"`), **Fastify 5.6**, **Zod 4** để validate dữ liệu đầu vào và **pg** để kết nối PostgreSQL.

### 2.1. Thư viện dùng chung (`../backend/src/common/src/`)

| Tệp | Chức năng & Cơ chế hoạt động |
| :--- | :--- |
| `database.ts` | - Khởi tạo `pg.Pool` (tối đa `DB_POOL_SIZE` mặc định `10` kết nối, `idleTimeoutMillis: 30000`, `connectionTimeoutMillis: 5000`).<br/>- `migrate(directory)`: Dùng `SELECT pg_advisory_xact_lock(730301)` để đảm bảo chỉ một instance chạy migration tại một thời điểm, tạo bảng `schema_migrations`, đọc tuần tự các tệp SQL dạng `^\d+.*\.sql$` và áp dụng các file chưa có trong `schema_migrations`.<br/>- `withTransaction(work)`: Bọc hàm xử lý trong `BEGIN` / `COMMIT` / `ROLLBACK` và tự giải phóng client.<br/>- `acquireAdvisoryLocks(client, keys)`: Loại bỏ trùng lặp, **sắp xếp key theo thứ tự tăng dần** trước khi gọi `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))` nhằm ngăn ngừa deadlock giữa các giao dịch đồng thời. |
| `firebase.ts` | - Kiểm tra biến `FIREBASE_PROJECT_ID` và khởi tạo `firebase-admin` qua `applicationDefault()` (đọc từ `GOOGLE_APPLICATION_CREDENTIALS`).<br/>- Export `firebaseAuth` và `firebaseMessaging`. |
| `http.ts` | - Định nghĩa `HttpError(statusCode, code, message)`.<br/>- `registerCommonHooks(app)`: Gắn header `X-Correlation-ID` (lấy từ request hoặc `request.id`), phân tích `Authorization: Bearer <token>` qua `firebaseAuth.verifyIdToken()`, gán `request.principal = { uid, email, isAdmin }` (trong đó `isAdmin = decoded.admin === true`).<br/>- Global error handler: trả về cấu trúc thống nhất `{ code, message, correlationId }`; nếu `statusCode >= 500` sẽ log chi tiết và chỉ trả `"Lỗi hệ thống."` ra ngoài.<br/>- Cung cấp các guard: `requireUser`, `requireAdmin`, `requireInternal` (so khớp header `x-internal-token` với `process.env.INTERNAL_TOKEN`), `requireValue`, và `registerHealthRoutes` (`GET /health`). |
| `outbox.ts` | - `insertOutbox(client, type, payload, eventId)`: Sinh routing key dạng `parking.<type_lowercase_dot>` (ví dụ `RESERVATION_CREATED` → `parking.reservation.created`) và ghi vào bảng `outbox` trong cùng transaction nghiệp vụ.<br/>- `startOutboxPublisher()`: Kết nối RabbitMQ bằng `ConfirmChannel`, khai báo durable topic exchange `parking.events`. Cứ mỗi `500ms` (chống chạy chồng qua cờ `polling`), hàm `poll()` đọc tối đa 20 bản ghi `PENDING` có `next_attempt_at <= now()` bằng `FOR UPDATE SKIP LOCKED`, publish message `persistent: true` kèm `waitForConfirms()`. Thành công → cập nhật `SENT`; thất bại → tăng `attempt_count` và lùi `next_attempt_at` thêm `3 giây`. |
| `audit.ts` | - `insertAuditEvent(client, action, entityType, entityId, actorUid, details)`: Ghi vết kiểm toán vào bảng `audit_events` trong cùng transaction. |

### 2.2. API Gateway (`../backend/src/services/api-gateway/src/main.ts`, port `8080`)

API Gateway là cổng tiếp nhận duy nhất ra bên ngoài (`127.0.0.1:8080`):
- **Giới hạn & Bảo vệ HTTP:**
  - `bodyLimit: 10 * 1024` (10 KB) tránh payload quá lớn.
  - `@fastify/cors`: Chỉ cho phép `PUBLIC_ORIGIN` (mặc định `http://localhost:3000`), cho phép header `Authorization`, `Content-Type`, `Idempotency-Key`, `X-Correlation-ID` và expose `X-Correlation-ID`.
- **Kiểm soát truy cập (`onRequest`):**
  - Các route `/health` và `/ready` không cần xác thực.
  - Các route `/internal/*` và `/api/v1/internal/*` yêu cầu đúng `x-internal-token`; nếu sai hoặc thiếu sẽ bị chặn ngay bằng `403 INTERNAL_ROUTE_BLOCKED`.
  - Mọi route `/api/v1/*` còn lại bắt buộc đã đăng nhập (`requireUser`), tức phải có Firebase ID token hợp lệ.
- **Định tuyến Reverse Proxy (`@fastify/http-proxy`, timeout `5000ms`):**
  - `/api/v1/notifications/*` → chuyển tiếp tới `NOTIFICATION_SERVICE_URL` (`http://notification-service:8082`).
  - `/api/v1/*` → chuyển tiếp tới `PARKING_SERVICE_URL` (`http://parking-service:8081`).

### 2.3. Parking Service (`../backend/src/services/parking-service/src/main.ts`, port `8081`)

Đây là service lõi xử lý toàn bộ dữ liệu bãi đỗ, ô đỗ, hồ sơ người dùng, phương tiện, đặt chỗ, phiên đỗ xe, ví nội bộ, phương thức thanh toán, quản trị viên, sự kiện cổng vào/ra và hàng đợi lệnh thiết bị IoT.

Ngoài các REST endpoint, `parking-service` chạy một **vòng lặp bảo trì nền mỗi 15 giây** (`runMaintenance()`, được bảo vệ bởi cờ `maintenanceRunning` để tránh chạy chồng lấn):
1. **`expireReservations()`**: Lấy tối đa `100` lượt đặt chỗ `active` có `expires_at <= now()`. Với mỗi lượt, mở transaction, xin advisory lock theo `user` và `plate`, khóa dòng `FOR UPDATE`, đổi trạng thái thành `expired` và gọi `releaseReservation()` để trả slot về `available`, cập nhật `lots.available_slots`, xóa `reservation_guards`, ghi `audit_events` và đẩy event `RESERVATION_EXPIRED` vào `outbox`.
2. **`enqueueExpiringReminders()`**: Lấy tối đa `100` lượt đặt chỗ `active` có `reminded_expiring = false` và còn tối đa `5 phút` là hết hạn (`expires_at > now() AND expires_at <= now() + interval '5 minutes'`), bật `reminded_expiring = true` và đẩy event `RESERVATION_EXPIRING` vào `outbox`.
3. **`reconcileInvariants()`** (chạy mỗi `5 phút`, **chỉ đọc**): Kiểm tra 4 bất biến toàn vẹn dữ liệu giữa `slots`, `reservations` và `reservation_guards`:
   - `reservedSlotsWithoutActiveReservation`: Ô đang `reserved` nhưng không khớp đúng 1 reservation `active` cùng `reservation_version`.
   - `activeReservationsWithoutReservedSlot`: Reservation `active` nhưng ô tương ứng không ở trạng thái `reserved` khớp phiên bản.
   - `staleReservationGuards`: Guard trỏ tới reservation không còn `active` hoặc lệch version.
   - `activeReservationsWithoutGuards`: Reservation `active` nhưng thiếu guard theo `plate` hoặc `user`.
   Nếu bất kỳ bộ đếm nào `> 0`, hệ thống ghi log mức `error` để vận hành viên kiểm tra.

### 2.4. Notification Service (`../backend/src/services/notification-service/src/main.ts`, port `8082`)

`notification-service` tách biệt hoàn toàn CSDL (`notification-db`) khỏi `parking-service` và vận hành song song 2 vai trò:
1. **REST API quản lý token & hộp thư thông báo**: Đăng ký/xóa FCM token, lấy danh sách thông báo của người dùng, đánh dấu đã đọc.
2. **RabbitMQ Consumer**:
   - Kết nối tới `RABBITMQ_URL`, tự động kết nối lại sau `3 giây` nếu mất kết nối.
   - Khai báo durable topic exchange `parking.events`, durable queue `parking.notifications`, bind theo pattern `parking.#` với `prefetch(10)`.
   - Chỉ xử lý **8 loại sự kiện thông báo**:
     - `RESERVATION_CREATED`
     - `RESERVATION_CANCELLED`
     - `RESERVATION_EXPIRED`
     - `RESERVATION_EXPIRING`
     - `VEHICLE_ENTERED`
     - `VEHICLE_EXITED`
     - `WALLET_CHANGED`
     - `EXIT_WAITING_CONFIRM`
   - Các event khác (ví dụ `RESERVATION_FULFILLED`, `SESSION_COMPLETED`) được `ack` bỏ qua.
   - **Idempotency & Lưu hộp thư:** Chèn vào bảng `notifications` với `ON CONFLICT(uid, event_id) DO NOTHING`. Nếu bản ghi đã ở trạng thái `SENT` hoặc `NO_TOKEN`, consumer `ack` ngay không gửi trùng FCM.
   - **Gửi FCM & Dọn token chết:** Gửi qua `firebaseMessaging.sendEachForMulticast()` theo lô `500` token với `android: { priority: "high" }` (payload dạng `data-only` chứa toàn bộ giá trị chuỗi). Các token trả lỗi `messaging/registration-token-not-registered` hoặc `messaging/invalid-registration-token` bị xóa khỏi `device_tokens`. Nếu lỗi khác xảy ra ở mức tạm thời, consumer chờ `3 giây` rồi `nack(message, false, true)` để thử lại; nếu message hỏng JSON/Zod thì `ack` bỏ qua để tránh tắc queue.

---

## 3. Thiết kế Cơ sở dữ liệu PostgreSQL

### 3.1. Cơ sở dữ liệu `parking-db`

Database được khởi tạo và nâng cấp tự động qua 5 tệp migration trong `../backend/src/services/parking-service/migrations/`:
- `001_init.sql`: Extension `pgcrypto` và 14 bảng cốt lõi (`users`, `lots`, `slots`, `vehicles`, `reservations`, `sessions`, `reservation_guards`, `idempotency_keys`, `payment_methods`, `transactions`, `gate_events`, `devices`, `device_commands`, `outbox`).
- `002_client_api.sql`: Bổ sung metadata hiển thị & trạng thái barie cho `lots`, `holder_name` cho `payment_methods`, và trạng thái cổng/simulator cho `devices`.
- `003_audit_log.sql`: Tạo bảng `audit_events` và các index tra cứu theo thực thể / người thực hiện.
- `004_edge_commands.sql`: Thêm `claimed_at`, `result` và index `device_commands_pending_idx` cho bảng `device_commands`.
- `005_simulator_seed.sql`: Seed idempotent bãi `lot_live_01` với 4 ô (`A1`, `A2`, `B1`, `B2`) và trạm giả lập `WEB_SIM_01`.

Ngoài ra còn có bảng hệ thống `schema_migrations(name, applied_at)` do `migrate()` quản lý.

#### Danh sách các bảng nghiệp vụ trong `parking-db`

| Bảng | Khóa chính | Mục đích & Ràng buộc nổi bật |
| :--- | :--- | :--- |
| `users` | `uid` | Hồ sơ người dùng, `wallet_balance >= 0` (`CHECK`), `default_vehicle_id`, `default_planned_duration_min > 0`, `locale`. |
| `lots` | `id` | Thông tin bãi đỗ (`name`, `address`, tọa độ, `available_slots`, `total_slots`), cấu hình giá (`price_per_block`, `block_minutes`, `grace_minutes`, `deposit_amount`), chính sách giữ chỗ (`free_cancel_minutes`, `hold_duration_minutes`, `max_extend_count`), trạng thái cổng/barie/camera (`is_live`, `device_online`, `barrier_in_open`, `barrier_out_open`, `gate_in_state`, `gate_out_state`). |
| `slots` | `(lot_id, id)` | Từng ô đỗ (`zone`, `sensor_occupied`, `status` thuộc `'available' | 'reserved' | 'occupied'`), `reservation_id`, `reservation_version` (fencing token), `session_id`. |
| `vehicles` | `plate` | Phương tiện đã đăng ký (`owner_uid`, `plate_display`, `type`, `nickname`). Index `vehicles_owner_idx(owner_uid)`. |
| `reservations` | `id` (`uuid`) | Lượt đặt chỗ (`status`: `'active' | 'cancelled' | 'expired' | 'fulfilled'`), `reservation_version > 0`, `expires_at`, `extend_count`, `max_extend_count`, `deposit_amount`, `deposit_status`. Có partial unique index: `reservation_active_user_unique(uid)` và `reservation_active_plate_unique(plate)` khi `status = 'active'`. |
| `sessions` | `id` (`uuid`) | Phiên đỗ xe (`status`: `'active' | 'completed'`), `entry_time`, `planned_end_time`, `exit_time`, chi tiết tính phí (`duration_min`, `fee`, `deposit_applied`, `deposit_refund`, `amount_charged`, `transaction_id`), cờ ra cổng (`exit_requested`, `waiting_at_exit_gate`, `closed_by_admin`). Có partial unique index: `sessions_active_plate_unique(plate)` và `sessions_active_user_unique(uid)` khi `status = 'active'`. |
| `reservation_guards` | `(scope, guard_key)` | Bảng khóa mềm bảo vệ 1 lượt giữ chỗ duy nhất theo `scope` (`'user'` hoặc `'plate'`), gắn chặt với `reservation_id` và `reservation_version`. |
| `idempotency_keys` | `(uid, request_id)` | Lưu `request_fingerprint` (SHA-256) và `result` JSONB để chống tạo trùng lượt đặt chỗ khi client retry. |
| `payment_methods` | `(uid, id)` | Thẻ thanh toán liên kết của người dùng (`brand`, `last4`, `holder_name`, `is_default`). |
| `transactions` | `id` (`uuid`) | Lịch sử giao dịch ví và thanh toán (`type`: `top_up`, `parking_fee`, `deposit_refund`, `adjustment`), `amount`, `balance_after`, `invoice_no`. |
| `gate_events` | `id` (`text`) | Sự kiện camera/cổng vào ra (`direction`: `'in' | 'out'`, `plate_normalized`, `plate_raw`, `decision`, `status`, `deny_reason`, `image_url`, `payload`). |
| `devices` | `id` (`text`) | Thiết bị điều khiển cổng (`lot_id`, `type`, `online`, `status`, `last_seen_at`, trạng thái barie vào/ra, `simulator`). |
| `device_commands` | `id` (`uuid`) | Hàng đợi lệnh xuống phần cứng Edge (`OPEN_GATE`, `CLOSE_GATE`), trạng thái `pending` / `sent` / `executed` / `failed`, `claimed_at`, `result`. Index `device_commands_pending_idx(device_id, status, created_at)`. |
| `outbox` | `id` (`bigserial`) | Transactional Outbox (`event_id` unique, `routing_key`, `envelope`, `status`: `'PENDING' | 'SENT' | 'FAILED'`, `attempt_count`, `next_attempt_at`). Index `parking_outbox_pending_idx`. |
| `audit_events` | `id` (`bigserial`) | Nhật ký kiểm toán hành động (`actor_uid`, `action`, `entity_type`, `entity_id`, `details`). |

#### Sơ đồ quan hệ thực thể (ER Diagram — `parking-db`)

```mermaid
erDiagram
    users ||--o{ vehicles : "owns"
    users ||--o{ payment_methods : "has"
    users ||--o{ transactions : "records"
    users ||--o{ reservations : "books"
    users ||--o{ sessions : "parks"
    lots ||--o{ slots : "contains"
    lots ||--o{ reservations : "receives"
    lots ||--o{ sessions : "hosts"
    lots ||--o{ devices : "links"
    reservations ||--o| sessions : "fulfills_into"
    reservations ||--o{ reservation_guards : "guarded_by"
    reservations ||--o{ idempotency_keys : "created_from"
    sessions ||--o{ transactions : "billed_by"
    sessions ||--o{ gate_events : "tracked_by"
    devices ||--o{ device_commands : "executes"
```

### 3.2. Cơ sở dữ liệu `notification-db`

Khởi tạo bởi `../backend/src/services/notification-service/migrations/001_init.sql`:

| Bảng | Khóa chính | Mô tả |
| :--- | :--- | :--- |
| `processed_messages` | `event_id` (`uuid`) | Bảng lưu ID sự kiện đã xử lý (`received_at`). |
| `device_tokens` | `(uid, token)` | Danh sách FCM token của từng người dùng theo `platform` (mặc định `'android'`). |
| `notifications` | `id` (`uuid`) | Hộp thư thông báo (`uid`, `event_id`, `type`, `title`, `body`, `ref_id`, `data`, `read`, `delivery_status` thuộc `'PENDING' | 'SENT' | 'NO_TOKEN'`, `delivery_attempts`, `delivered_at`). Có ràng buộc `UNIQUE(uid, event_id)` để chống gửi lặp. |

---

## 4. Danh mục REST API (`backend/`)

Mọi endpoint dưới tiền tố `/api/v1/*` đều yêu cầu header `Authorization: Bearer <Firebase_ID_Token>`. Các endpoint `/api/v1/admin/*` yêu cầu thêm custom claim `admin: true`. Các sự kiện cổng và lệnh điều khiển barie được điều phối trực tiếp qua các endpoint quản trị phục vụ Web Giả lập Bãi đỗ (`WEB_SIM_01`).

### 4.1. Hệ thống & Bãi đỗ

| Method | Đường dẫn | Quyền | Mô tả |
| :--- | :--- | :--- | :--- |
| `GET` | `/health` | Public | Kiểm tra process service đang sống (`{ status: "ok" }`). |
| `GET` | `/ready` | Public | Kiểm tra kết nối PostgreSQL sẵn sàng (`SELECT 1` trên service). |
| `GET` | `/api/v1/time` | User | Trả về `{ nowMs }` để Android đồng bộ lệch đồng hồ (`TimeOffsetProvider`). |
| `GET` | `/api/v1/lots` | User | Lấy danh sách toàn bộ bãi đỗ xe (sắp xếp theo tên). |
| `GET` | `/api/v1/lots/:lotId` | User | Lấy chi tiết cấu hình và số chỗ trống của một bãi đỗ. |
| `GET` | `/api/v1/lots/:lotId/slots` | User | Lấy danh sách các ô đỗ (`slots`) trong bãi theo thứ tự `id`. |

### 4.2. Người dùng & Phương tiện

| Method | Đường dẫn | Quyền | Mô tả |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/users/me` | User | Tự động upsert hồ sơ user nếu chưa có và trả về thông tin người dùng hiện tại. |
| `PATCH` | `/api/v1/users/me` | User | Cập nhật hồ sơ (`displayName`, `defaultVehicleId`, `defaultPlannedDurationMin` từ 15–1440, `locale` `'vi' | 'en'`). |
| `GET` | `/api/v1/vehicles/me` | User | Liệt kê phương tiện thuộc sở hữu của user. |
| `POST` | `/api/v1/vehicles` | User | Đăng ký/cập nhật xe theo biển số chuẩn hóa (`/^\d{2}[A-Z]\d{4,5}$/`), tùy chọn đặt làm xe mặc định (`setDefault`). Trả `409 PLATE_ALREADY_REGISTERED` nếu thuộc người khác. |
| `DELETE` | `/api/v1/vehicles/:plate` | User | Xóa phương tiện của user và gỡ `default_vehicle_id` nếu trùng. |

### 4.3. Đặt chỗ (User)

| Method | Đường dẫn | Quyền | Mô tả |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/v1/reservations` | User | Tạo lượt giữ chỗ 15 phút (hỗ trợ idempotency qua header `Idempotency-Key` hoặc body `requestId` UUID). Trả `201` lần đầu, `200` nếu replay cùng nội dung. |
| `GET` | `/api/v1/reservations/me/active` | User | Lấy lượt đặt chỗ đang `active` hiện tại của user (hoặc `null`). |
| `GET` | `/api/v1/reservations/me` | User | Lấy tối đa 100 lượt đặt chỗ gần nhất của user. |
| `POST` | `/api/v1/reservations/:id/cancel` | User / Admin | Hủy lượt đặt chỗ đang `active`, giải phóng slot & guard, ghi audit & outbox `RESERVATION_CANCELLED`. |
| `POST` | `/api/v1/reservations/:id/extend` | User | Gia hạn lượt đặt chỗ thêm `15 phút` (tối đa `max_extend_count` lần, mặc định 1), reset `reminded_expiring = false`. |

### 4.4. Phiên đỗ xe (User)

| Method | Đường dẫn | Quyền | Mô tả |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/sessions/me/active` | User | Lấy phiên đỗ đang `active` của user (hoặc `null`). |
| `GET` | `/api/v1/sessions/me` | User | Lấy tối đa 100 phiên đỗ gần nhất của user. |
| `GET` | `/api/v1/sessions/:id` | User / Admin | Xem chi tiết một phiên đỗ thuộc sở hữu user (hoặc bất kỳ nếu là Admin). |
| `POST` | `/api/v1/sessions/:id/extend` | User | Tăng `planned_end_time` thêm `addMinutes` (1–1440 phút). |
| `POST` | `/api/v1/sessions/:id/request-exit` | User | Nếu xe đang chờ tại Cổng RA (`waiting_at_exit_gate = true`), tự động đóng phiên, tính phí và tạo lệnh `OPEN_GATE` cho `WEB_SIM_01`; ngược lại đánh dấu `exit_requested = true` hiệu lực `5 phút`. |
| `POST` | `/api/v1/sessions/:id/cancel-exit-request` | User | Hủy yêu cầu ra khỏi bãi trên phiên đang `active`. |

### 4.5. Ví, Giao dịch & Thanh toán

| Method | Đường dẫn | Quyền | Mô tả |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/wallet` | User | Lấy số dư ví hiện tại (`{ balance }`). |
| `POST` | `/api/v1/wallet/top-up` | User | Nạp tiền vào ví (`amount` từ `1.000` đến `100.000.000`), ghi `transactions` loại `top_up` và phát event `WALLET_CHANGED`. |
| `GET` | `/api/v1/transactions/me` | User | Lấy tối đa 100 giao dịch gần nhất của user. |
| `GET` | `/api/v1/payment-methods/me` | User | Liệt kê thẻ thanh toán giả lập đã lưu của user. |
| `POST` | `/api/v1/payment-methods` | User | Thêm phương thức thanh toán (`brand`, `last4`, `holderName`, `isDefault`). |
| `DELETE` | `/api/v1/payment-methods/:id` | User | Xóa phương thức thanh toán; nếu không còn thẻ mặc định sẽ tự gán thẻ cũ nhất còn lại làm mặc định. |
| `PUT` | `/api/v1/payment-methods/:id/default` | User | Đặt một phương thức thanh toán làm mặc định. |

### 4.6. Thông báo (`notification-service`)

| Method | Đường dẫn | Quyền | Mô tả |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/v1/notifications/tokens` | User | Đăng ký hoặc cập nhật FCM device token (`platform`: `'android' | 'web'`). |
| `DELETE` | `/api/v1/notifications/tokens` | User | Xóa FCM token khi người dùng đăng xuất. |
| `GET` | `/api/v1/notifications/me` | User | Lấy danh sách thông báo của user (hỗ trợ query `since` ISO datetime và `limit` 1–200). |
| `PATCH` | `/api/v1/notifications/:id/read` | User | Đánh dấu 1 thông báo là đã đọc. |
| `POST` | `/api/v1/notifications/read-all` | User | Đánh dấu toàn bộ thông báo của user là đã đọc. |

### 4.7. Quản trị (`Admin` — claim `admin: true`)

| Method | Đường dẫn | Mô tả |
| :--- | :--- | :--- |
| `GET` | `/api/v1/admin/reservations` | Lấy 200 lượt đặt chỗ mới nhất toàn hệ thống. |
| `POST` | `/api/v1/admin/reservations` | Admin tạo lượt đặt chỗ cho biển số (tự động gắn `uid` nếu xe đã đăng ký, tùy chọn `lotId`, `slotId`, `holdMinutes` 1–1440, `max_extend_count = 0`). |
| `POST` | `/api/v1/admin/reservations/:id/cancel` | Admin hủy lượt đặt chỗ đang `active`; nếu có cọc đang `held` sẽ hoàn tiền vào ví và ghi transaction `deposit_refund`. |
| `POST` | `/api/v1/admin/reservations/:id/refund-deposit` | Admin duyệt hoàn cọc thủ công cho lượt đặt chỗ có `deposit_status = 'forfeited'` (chống hoàn trùng 2 lần). |
| `GET` | `/api/v1/admin/sessions` | Lấy 200 phiên đỗ xe mới nhất toàn hệ thống. |
| `POST` | `/api/v1/admin/sessions/:id/close` | Admin đóng phiên đỗ thủ công (tùy chọn `exitTimeMs`, `waiveFee`, `closeReason`), tính phí, giải phóng slot và phát `SESSION_COMPLETED`. |
| `PATCH` | `/api/v1/admin/sessions/:id/exit-gate` | Xóa cờ `waiting_at_exit_gate` của phiên đang hoạt động. |
| `GET` | `/api/v1/admin/users` | Lấy 200 tài khoản người dùng mới nhất. |
| `POST` | `/api/v1/admin/users/:uid/wallet-adjustments` | Admin cộng/trừ số dư ví (`deltaAmount != 0`, không cho phép âm ví) và ghi transaction `adjustment`. |
| `GET` | `/api/v1/admin/transactions` | Lấy 200 giao dịch gần nhất toàn hệ thống. |
| `GET` | `/api/v1/admin/devices` | Lấy danh sách thiết bị IoT cổng vào/ra và trạng thái barie. |
| `GET` | `/api/v1/admin/device-commands` | Lấy danh sách lệnh điều khiển barie gần nhất (`limit` 1–200, mặc định 50). |
| `POST` | `/api/v1/admin/device-commands` | Tạo lệnh `OPEN_GATE` hoặc `CLOSE_GATE` đưa vào hàng đợi `device_commands`. |
| `PATCH` | `/api/v1/admin/device-commands/:id` | Cập nhật trạng thái lệnh (`sent`, `executed`, `failed` — phục vụ Web Admin/Simulator). |
| `GET` | `/api/v1/admin/gate-events` | Lấy danh sách sự kiện cổng (lọc tùy chọn theo `lotId`, `limit` 1–200). |
| `POST` | `/api/v1/admin/gate-events` | Tiếp nhận sự kiện cổng từ Web Giả lập / Admin để xử lý trực tiếp qua `processGateEvent()`. |
| `POST` | `/api/v1/admin/gate-events/:id/dismiss` | Bỏ qua sự kiện cổng (`status = 'ignored'`, `decision = 'denied'`). |
| `POST` | `/api/v1/admin/gate-events/:id/correct` | Đính chính biển số OCR / chọn phiên xe đang đỗ để xử lý sự kiện cổng vào hoặc ra, tùy chọn `openGate: true` để tạo lệnh `OPEN_GATE`. |
| `PUT` | `/api/v1/admin/lots/:lotId` | Cập nhật cấu hình bãi đỗ (`name`, `address`, `totalSlots`, giá block, thời gian giữ chỗ, `isLive`, tiện ích...). |
| `PATCH` | `/api/v1/admin/lots/:lotId/device-state` | Đồng bộ trạng thái thiết bị (`online`, `barrierInOpen`, `barrierOutOpen`, `gateInState`, `gateOutState`, `simulator`) xuống cả `devices` và `lots`. |
| `POST` | `/api/v1/admin/lots/:lotId/slots/:slotId/sensor` | Cập nhật trạng thái cảm biến vật lý `sensor_occupied` của một ô đỗ và tính lại `lots.available_slots`. |
| `POST` | `/api/v1/admin/lots/:lotId/reset` | Reset toàn bộ ô đỗ của bãi về `available` (`sensor_occupied = false`), hủy đặt chỗ/đóng phiên đang active và đưa 2 barie về `IDLE`. |

---

## 5. Các luồng nghiệp vụ cốt lõi & Cơ chế đảm bảo độ tin cậy

### 5.1. Luồng đặt chỗ & Chống tranh chấp (Concurrency, Idempotency & Fencing)

Khi nhiều người dùng hoặc nhiều request retry đồng thời gửi yêu cầu đặt chỗ (`POST /api/v1/reservations`), `parking-service` áp dụng 4 lớp bảo vệ lồng nhau trong cùng một PostgreSQL transaction:

1. **Advisory Locks sắp xếp thứ tự (`acquireAdvisoryLocks`)**: Khóa đồng thời `reservation:user:<uid>` và `reservation:plate:<plate>` theo thứ tự bảng chữ cái để triệt tiêu race condition và deadlock khi hai giao dịch cùng đặt cho một người hoặc một biển số.
2. **Idempotency Key (`idempotency_keys`)**: Bắt buộc có `Idempotency-Key` (hoặc `requestId` UUID). Hệ thống tính SHA-256 của `{ lotId, slotId, plate }`. Nếu `request_id` đã tồn tại và khớp fingerprint → trả kết quả cũ (`200 OK`); nếu khác fingerprint → từ chối `409 IDEMPOTENCY_KEY_REUSED`.
3. **Khóa hàng & Bỏ qua ô đang bận (`FOR UPDATE SKIP LOCKED`)**:
   - Nếu client chỉ định `slotId`: khóa dòng slot bằng `FOR UPDATE` và kiểm tra `status = 'available' AND sensor_occupied = false`.
   - Nếu client để trống `slotId`: chọn ô khả dụng đầu tiên theo `ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1` để hai request song song không tranh giành cùng một ô.
4. **Fencing Token (`reservation_version`) & Guards (`reservation_guards`) + Partial Unique Index**:
   - Mỗi lần một ô được đặt mới, `reservation_version` tăng lên `current + 1` và được ghi đồng bộ vào `reservations`, `slots` và `reservation_guards` (cho cả `user` và `plate`).
   - Dọn guard mồ côi nếu reservation cũ không còn `active`, sau đó kiểm tra ràng buộc không có reservation/session nào đang `active`. Ngoài logic ứng dụng, PostgreSQL còn cưỡng chế ở mức CSDL bằng các partial unique index (`reservation_active_user_unique`, `reservation_active_plate_unique`).

```mermaid
sequenceDiagram
    autonumber
    actor User as "Android App"
    participant GW as "api-gateway (:8080)"
    participant PS as "parking-service (:8081)"
    participant DB as "parking-db (PostgreSQL)"
    participant RMQ as "RabbitMQ"
    participant NS as "notification-service (:8082)"
    participant FCM as "Firebase Cloud Messaging"

    User->>GW: "POST /api/v1/reservations (Bearer Token, Idempotency-Key)"
    GW->>GW: "Verify Firebase ID Token"
    GW->>PS: "Proxy request"
    PS->>DB: "BEGIN + acquireAdvisoryLocks(user, plate)"
    PS->>DB: "Check idempotency_keys & active reservations/sessions"
    PS->>DB: "SELECT slot FOR UPDATE (SKIP LOCKED)"
    PS->>DB: "INSERT reservations, UPDATE slots (reserved, version+1), INSERT guards & outbox"
    DB-->>PS: "COMMIT"
    PS-->>User: "201 Created { reservationId, slotId, expiresAtMs }"

    Note over PS,RMQ: "Outbox Poller (mỗi 500ms)"
    PS->>DB: "SELECT outbox FOR UPDATE SKIP LOCKED"
    PS->>RMQ: "Publish parking.reservation.created"
    RMQ->>NS: "Deliver to queue parking.notifications"
    NS->>DB: "INSERT notification (notification-db)"
    NS->>FCM: "sendEachForMulticast(data-only, priority=high)"
    FCM-->>User: "Push RESERVATION_CREATED"
```

### 5.2. Luồng xe VÀO / RA cổng & Duyệt thủ công (Gate Events)

Mọi sự kiện cổng từ Web Giả lập (`POST /api/v1/admin/gate-events`) đều đi qua hàm `processGateEvent()` với cơ chế chống trùng theo `event.id` (`INSERT INTO gate_events ... ON CONFLICT(id) DO NOTHING`):

- **Trường hợp cần duyệt thủ công (`pending_manual`):**
  - Nếu không đọc được biển số (`plate` rỗng), hoặc Edge gửi `decision = "WAIT_MANUAL"` / `denyReason = "PLATE_NOT_IN_LOT"`, sự kiện được đánh dấu `status = 'pending_manual', decision = 'pending'` để nhân viên xử lý trên Web Admin.
- **Luồng xe VÀO (`direction = "in"`):**
  - Xin advisory lock theo `plate` (và `uid` nếu tìm được chủ xe từ đặt chỗ hoặc bảng `vehicles`).
  - Kiểm tra xe/chủ xe chưa có phiên đỗ `active`; nếu có lượt đặt chỗ (`matchedReservationId` hoặc lượt `active` khớp biển số), kiểm tra đúng `lotId`, slot còn ở trạng thái `reserved` khớp `reservation_id` và `reservation_version`, đồng thời xác thực cả `reservation_guards` (fence validation).
  - Nếu hợp lệ: chuyển `reservation` sang `fulfilled`, tạo `session` mới (`planned_end_time = now + default_planned_duration_min`), chuyển `slot` sang `occupied`, xóa guards, cập nhật `gate_events` thành `processed`, ghi `audit_events` và đẩy `VEHICLE_ENTERED` (cũng như `RESERVATION_FULFILLED`) vào `outbox`.
- **Luồng xe RA (`direction = "out"`):**
  - Khóa phiên đỗ `active` khớp `lot_id` và `plate` bằng `FOR UPDATE`. Nếu không tìm thấy xe đang ở trong bãi → đưa về `pending_manual` với `deny_reason = 'PLATE_NOT_IN_LOT'`.
  - Nếu `decision = "DENY"` hoặc `denyReason = "NO_EXIT_REQUEST"`: đánh dấu `sessions.waiting_at_exit_gate = true`, cập nhật `gate_events` là `denied` và đẩy thông báo `EXIT_WAITING_CONFIRM` để chủ xe bấm xác nhận trên App.
  - Nếu cho phép ra: tính thời gian đỗ (`durationMin`), tính phí bằng `calculateParkingFee()`, tạo mã hóa đơn `INV-<6 ký tự cuối sessionId>`, lấy nhãn phương thức thanh toán mặc định từ `payment_methods` (mặc định `"Thẻ thanh toán ảo (Demo)"`), đóng phiên (`status = 'completed'`), ghi `transactions` loại `parking_fee` (nếu `amountCharged > 0`), giải phóng `slot` (về `'occupied'` nếu `sensor_occupied = true`, ngược lại `'available'` và tính lại `lots.available_slots`), đẩy `VEHICLE_EXITED` và `SESSION_COMPLETED` vào `outbox`.
- **Đính chính biển số thủ công (`POST /api/v1/admin/gate-events/:id/correct`):**
  - Với xe VÀO: nếu đã có phiên active theo biển số cũ đọc nhầm thì cập nhật lại biển số và `uid` chủ xe trên phiên đó; nếu chưa có phiên thì gọi trực tiếp `processGateEvent()` với `source: "admin_correction"`.
  - Với xe RA: đóng phiên đang active tương ứng qua `processGateEvent()`.
  - Nếu `openGate = true`, tự động chèn lệnh `OPEN_GATE` vào `device_commands` cho trạm `WEB_SIM_01`.

```mermaid
sequenceDiagram
    autonumber
    participant Sim as "Web Giả lập (WEB_SIM_01)"
    participant PS as "parking-service"
    participant DB as "parking-db"
    participant Admin as "Web Admin"

    Sim->>PS: "POST /api/v1/admin/gate-events (direction: in/out)"
    PS->>DB: "INSERT gate_events ON CONFLICT(id) DO NOTHING"
    alt "Biển số rỗng / WAIT_MANUAL / Xe ra không có trong bãi"
        PS->>DB: "UPDATE gate_events SET status='pending_manual'"
        Admin->>PS: "POST /api/v1/admin/gate-events/:id/correct (openGate=true)"
        PS->>PS: "Cập nhật session hoặc gọi processGateEvent()"
        PS->>DB: "INSERT device_commands (OPEN_GATE)"
    else "Xe VÀO hợp lệ"
        PS->>DB: "Verify reservation fence + guards (nếu có)"
        PS->>DB: "INSERT sessions (active), UPDATE slots (occupied), INSERT outbox (VEHICLE_ENTERED)"
    else "Xe RA bị chặn (NO_EXIT_REQUEST)"
        PS->>DB: "UPDATE sessions SET waiting_at_exit_gate=true"
        PS->>DB: "INSERT outbox (EXIT_WAITING_CONFIRM)"
    else "Xe RA hợp lệ"
        PS->>DB: "Tính phí, UPDATE sessions (completed), INSERT transactions, giải phóng slot"
        PS->>DB: "INSERT outbox (VEHICLE_EXITED, SESSION_COMPLETED)"
    end
```

### 5.3. Công thức tính phí đỗ xe (`calculateParkingFee` / `FeeCalculator`)

Logic tính phí được hiện thực trong `../backend/src/services/parking-service/src/parkingFee.ts` (và `../functions/src/domain/feeCalculator.ts`), đối soát với `../contracts/fee_test_cases.json`:

- Nếu thời gian đỗ nằm trong thời gian ân hạn (`durationMin <= graceMinutes`): `fee = 0`.
- Ngược lại: tính số block làm tròn lên:
  - `chargeableMin = max(1, durationMin - graceMinutes)`
  - `blocks = ceil(chargeableMin / blockMinutes)`
  - `fee = blocks * pricePerBlock`
- Đối trừ tiền cọc (`depositApplied`):
  - `amountCharged = max(0, fee - depositApplied)` (phần phải trả thêm)
  - `depositRefund = max(0, depositApplied - fee)` (phần cọc dư hoàn lại)

Một số ví dụ từ `../contracts/fee_test_cases.json` và `parkingFee.test.ts`:

| Thời gian đỗ (`durationMin`) | Ân hạn (`graceMinutes`) | Độ dài block (`blockMinutes`) | Đơn giá (`pricePerBlock`) | Cọc đã giữ (`depositApplied`) | Tổng phí (`fee`) | Cần thu thêm (`amountCharged`) | Hoàn cọc dư (`depositRefund`) |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 5 phút | 10 phút | 30 phút | 5.000đ | 5.000đ | 0đ | 0đ | 5.000đ |
| 10 phút | 0 phút | 30 phút | 5.000đ | 5.000đ | 5.000đ | 0đ | 0đ |
| 31 phút | 0 phút | 30 phút | 5.000đ | 5.000đ | 10.000đ | 5.000đ | 0đ |
| 75 phút | 0 phút | 30 phút | 5.000đ | 0đ | 15.000đ | 15.000đ | 0đ |
| 75 phút | 15 phút | 60 phút | 5.000đ | 7.000đ | 5.000đ | 0đ | 2.000đ |

### 5.4. Transactional Outbox & Hàng đợi lệnh Barie (`device_commands`)

- **Transactional Outbox (At-least-once + Idempotent Consumer):** Mọi sự kiện gửi thông báo đều được ghi vào bảng `outbox` trong cùng transaction với thay đổi dữ liệu (đặt chỗ, hủy chỗ, xe vào/ra, nạp ví), đảm bảo không bao giờ xảy ra tình trạng DB đã ghi nhận nhưng mất thông báo (hoặc gửi thông báo khi transaction rollback). Ở đầu nhận, `notification-service` dùng `UNIQUE(uid, event_id)` để khử trùng lặp nếu RabbitMQ gửi lại message.
- **Hàng đợi lệnh Barie cho Web Giả lập (`device_commands`):**
  - Khi Admin bấm Mở/Đóng barie, duyệt biển thủ công (`openGate: true`), hoặc Android App bấm **Gửi yêu cầu ra** lúc xe đang chờ ở Cổng RA, `parking-service` tạo bản ghi `status = 'pending'` trong `device_commands` cho trạm `WEB_SIM_01`.
  - Web Giả lập poll danh sách lệnh qua `GET /api/v1/admin/device-commands`, thực thi nâng/hạ barie tương ứng và cập nhật trạng thái về `'sent'` rồi `'executed'` qua `PATCH /api/v1/admin/device-commands/:id`.

---

## 6. Backend Firebase Cloud Functions (Kiến trúc cũ / Song song trong `functions/`)

Thư mục `../functions/` (Node 20, `firebase-functions` v6, `firebase-admin` v12, region `asia-southeast1`) chứa toàn bộ hiện thực serverless trên Firebase.

### 6.1. Danh sách 18 Callable Functions (`../functions/src/index.ts`)

| Nhóm | Tệp nguồn | Tên Function | Mô tả ngắn |
| :--- | :--- | :--- | :--- |
| Hệ thống | `callable/system.ts` | `getServerTime` | Trả về `nowMs` phục vụ đồng bộ đồng hồ client. |
| Xe | `callable/vehicle.ts` | `addVehicle` | Chuẩn hóa/kiểm tra biển số qua `PlateUtils`, tạo user nếu chưa có, tự liên kết các `sessions` và `reservations` active mồ côi trùng biển số. |
| Xe | `callable/vehicle.ts` | `removeVehicle` | Xóa xe nếu không có đặt chỗ hoặc phiên đỗ đang `active`, gỡ `defaultVehicleId` nếu trùng. |
| Ví | `callable/wallet.ts` | `topUpWallet` | Nạp tiền vào `users/{uid}.walletBalance`, ghi `transactions` và gửi FCM `WALLET_CHANGED`. |
| Đặt chỗ | `callable/reservation.ts` | `createReservation` | Đặt chỗ 15 phút với idempotency (`reservationRequests`), fencing token `reservationVersion`, guards (`reservationGuards`), ghi outbox audit & FCM. |
| Đặt chỗ | `callable/reservation.ts` | `cancelReservation` | Hủy lượt giữ chỗ, kiểm tra fence trước khi giải phóng slot/guards, ghi outbox audit & FCM. |
| Đặt chỗ | `callable/reservation.ts` | `extendReservation` | Gia hạn giữ chỗ thêm `15 phút` (tối đa 1 lần), reset `remindedExpiring = false`. |
| Phiên đỗ | `callable/session.ts` | `extendPlannedDuration` | Chỉ cho phép tăng thêm `30` hoặc `60` phút vào `plannedEndTime`. |
| Phiên đỗ | `callable/session.ts` | `requestExit` | Nếu `waitingAtExitGate == true` (trong vòng 5 phút) → gọi `SessionService.closeSession()` và tạo `deviceCommands` `OPEN_GATE` ngay lập tức; ngược lại đặt `exitRequested = true` hiệu lực 5 phút. |
| Phiên đỗ | `callable/session.ts` | `cancelExitRequest` | Xóa cờ `exitRequested`, `exitRequestedAt`, `exitRequestExpiresAt`. |
| Admin | `callable/admin.ts` | `adminCorrectPlate` | Đính chính biển số sự kiện cổng vào/ra, cập nhật/mở/đóng phiên đỗ và tự động mở barie nếu cần. |
| Admin | `callable/admin.ts` | `adminDismissGateEvent` | Chuyển `gateEvents` sang `status = 'ignored'`, `decision = 'denied'`. |
| Admin | `callable/admin.ts` | `adminOpenGate` | Tạo lệnh `OPEN_GATE` hoặc `CLOSE_GATE` trong collection `deviceCommands`. |
| Admin | `callable/admin.ts` | `adminCloseSession` | Đóng phiên đỗ thủ công qua `SessionService.closeSession` (hỗ trợ `waiveFee`). |
| Admin | `callable/admin.ts` | `adminAdjustBalance` | Cộng/trừ `walletBalance` của người dùng và ghi `transactions` loại `adjustment`. |
| Admin | `callable/admin.ts` | `adminRefundDeposit` | Hoàn cọc khi `depositStatus === 'forfeited'` (chống hoàn trùng 2 lần). |
| Admin | `callable/admin.ts` | `adminCreateReservation` | Admin đặt chỗ cho biển số trên Firestore (kèm fence & guards). |
| Admin | `callable/admin.ts` | `adminCancelReservation` | Admin hủy đặt chỗ, hoàn cọc nếu `depositStatus === 'held'`, giải phóng slot/guards. |

### 6.2. 3 Firestore Triggers & 5 Scheduled Cronjobs

- **Firestore Triggers (`../functions/src/triggers/`):**
  - `onGateEventCreated` (`gateEvents/{eventId}`): Tự động xử lý xe vào (`SessionService.openSession`), xe ra (`SessionService.closeSession`), đưa về `pending_manual` khi không nhận diện được biển số hoặc xe không có trong bãi, hoặc bật `waitingAtExitGate` + đẩy FCM `EXIT_WAITING_CONFIRM` khi bị chặn `NO_EXIT_REQUEST`.
  - `onSlotUpdated` (`lots/{lotId}/slots/{slotId}`): Tính lại `availableSlots` (số slot `status == 'available'` và `sensorOccupied !== true`) và `totalSlots` trên document `lots/{lotId}`.
  - `onOutboxCreated` (`outbox/{eventId}`): Kích hoạt `dispatchOutboxEvent()` ngay khi có bản ghi outbox mới được tạo trong transaction.
- **Scheduled Cronjobs (`../functions/src/scheduled/`):**
  - `reservationCron` (`every 1 minutes`): Hết hạn các đặt chỗ quá `expiresAt` (giải phóng slot/guards, ghi outbox `RESERVATION_EXPIRED`), hoặc gửi nhắc nhở `RESERVATION_EXPIRING` trước 5 phút.
  - `reminderCron` (`every 1 minutes`): Nhắc nhở `PLANNED_DURATION_NEAR` trước 10 phút khi phiên đỗ sắp chạm `plannedEndTime`.
  - `mockLotsCron` (`every 5 minutes`): Biến thiên ngẫu nhiên `availableSlots` (trong khoảng 10%–90% `totalSlots`) cho các bãi giả lập `isLive == false`.
  - `outboxCron` (`every 1 minutes`): Thử lại các document `outbox` còn ở trạng thái `PENDING` hoặc `PROCESSING` (quá lease 120s).
  - `reservationReconciliationCron` (`every 5 minutes`): Đối soát read-only bất biến giữa `reservations`, `slots` và `reservationGuards`, ghi báo cáo vào collection `reconciliationReports`.

### 6.3. Bảo mật Firebase & Scripts hỗ trợ

- **`../firestore.rules`**:
  - Cho phép đọc công khai `lots/{lotId}` và `lots/{lotId}/slots/{slotId}`.
  - `users/{uid}`: chủ tài khoản được tạo và chỉ được cập nhật whitelist 5 trường (`displayName`, `defaultVehicleId`, `fcmTokens`, `locale`, `defaultPlannedDurationMin`) — **cấm client tự sửa `walletBalance`**.
  - `users/{uid}/paymentMethods`: chủ tài khoản đọc/ghi CRUD thẻ giả lập.
  - `users/{uid}/notifications`: chủ tài khoản chỉ được đọc và cập nhật trường `read`.
  - Các collection `vehicles`, `reservations`, `sessions`, `transactions`: user chỉ đọc dữ liệu của mình, chỉ `isAdmin()` (hoặc Admin SDK trong Cloud Functions) được ghi.
  - `gateEvents`, `devices`, `deviceCommands`: chỉ `isAdmin()` được đọc và ghi.
- **`../storage.rules`**: `lot_photos/{photoId}` đọc công khai; `plate_images/{imageId}` và `gate/{allPaths=**}` cho user đã đăng nhập đọc; chỉ admin mới được ghi.
- **`../firestore.indexes.json`**: Khai báo 7 composite indexes cho truy vấn lịch sử `reservations`, `sessions` (theo `entryTime` và `exitTime`), `transactions`, `vehicles`, `gateEvents`, `notifications`.
- **Scripts (`../functions/scripts/`):**
  - `seed.ts`: Khởi tạo 1 bãi Live (`lot_live_01` gắn trạm giả lập `WEB_SIM_01` với 4 slot `A1`, `A2`, `B1`, `B2`), 6 bãi vệ tinh (`lot_mock_01`..`lot_mock_06`) và tài khoản admin mẫu (`admin@iotparking.com` / `AdminPassword123!` có claim `admin: true`).
  - `setAdminClaim.ts`: Cấp quyền `admin: true` cho một email trên Firebase Auth.
  - `mockFcmPush.ts`: Gửi thử thông báo FCM data-only tới một `uid` cụ thể.

---

## 7. So sánh `backend/` vs `functions/` & Lưu ý Migration

Qua đối chiếu trực tiếp mã nguồn, hai hệ thống có một số khác biệt quan trọng cần nắm rõ khi vận hành hoặc phát triển tiếp:

| Tiêu chí | `backend/` (Microservices hiện tại) | `functions/` (Firebase Cloud Functions) |
| :--- | :--- | :--- |
| **Lưu trữ & Messaging** | PostgreSQL (`parking-db`, `notification-db`) + RabbitMQ | Cloud Firestore + Outbox trên Firestore |
| **Giao tiếp điều khiển cổng** | Polling lệnh từ Web Giả lập (`GET /api/v1/admin/device-commands`) + `PATCH /api/v1/admin/device-commands/:id` | Firestore listener (`onSnapshot` trên `deviceCommands`) |
| **Regex biển số xe** | `/^\d{2}[A-Z]\d{4,5}$/` (chặt hơn, tập trung biển ô tô chuẩn) | `PlateUtils`: hỗ trợ thêm series 2 ký tự/xe máy (`[0-9A-Z]?[0-9]{4,6}`) và biển đặc biệt (`NG`, `NN`, `QT`, `KT`, `HC`, `CD`, `MK`, `TD`) |
| **Cấu hình giá mặc định** | `price_per_block = 5000`, `block_minutes = 60`, `grace_minutes = 15` | `BUSINESS_CONFIG`: `DEFAULT_PRICE_PER_BLOCK = 20000`, `DEFAULT_BLOCK_MINUTES = 60`, `DEFAULT_GRACE_MINUTES = 0` |
| **Công thức khi `grace = 0, duration = 0`** | `durationMin <= graceMinutes` trả về `0đ` | `if (graceMinutes > 0 && ...)` → khi `graceMinutes = 0` và `durationMin = 0` sẽ tính `Math.max(1, 0)` = 1 block |
| **Gia hạn phiên (`extend`)** | Cho phép `addMinutes` bất kỳ trong khoảng `1..1440` phút | Chỉ nhận `30` hoặc `60` phút (`extendPlannedDuration`) |
| **Hành vi `requestExit` khi đang chờ ở cổng RA** | Đóng phiên, tính phí, giải phóng slot và chèn lệnh `OPEN_GATE` cho `WEB_SIM_01` nếu `waiting_at_exit_gate = true` | Nếu `waitingAtExitGate == true` sẽ gọi ngay `SessionService.closeSession()` và chèn lệnh `OPEN_GATE` |
| **Cron nhắc giờ đỗ dự kiến & mock lots** | Chưa có trong `runMaintenance()` của `parking-service` | Có `reminderCron` (nhắc trước 10 phút `plannedEndTime`) và `mockLotsCron` |

**Trạng thái hiện tại:**
- Hệ thống vận hành thuần với Web Giả lập Bãi đỗ (`WEB_SIM_01`), không cần kết nối phần cứng ESP32 hay Edge Server ngoài.
- Dữ liệu khởi tạo `lot_live_01`, 4 ô `A1`–`B2` và `WEB_SIM_01` được tự động nạp qua migration `005_simulator_seed.sql`.
- Chưa có công cụ import dữ liệu từ Firestore sang PostgreSQL và kiểm thử E2E trên stack Docker vẫn cần chạy xác nhận trên môi trường thật.

---

## 8. Hướng dẫn cài đặt, chạy cục bộ & Kiểm thử

### 8.1. Biến môi trường & Dịch vụ trong `../backend/`

Tệp cấu hình mẫu tại `../backend/.env.example`:

| Biến môi trường | Ý nghĩa | Giá trị mẫu / Mặc định |
| :--- | :--- | :--- |
| `POSTGRES_PASSWORD` | Mật khẩu PostgreSQL cho `parking-db` | Bắt buộc đặt secret riêng |
| `NOTIFICATION_DB_PASSWORD` | Mật khẩu PostgreSQL cho `notification-db` | Bắt buộc đặt secret riêng |
| `RABBITMQ_PASSWORD` | Mật khẩu user `parking` của RabbitMQ | Bắt buộc đặt secret riêng |
| `INTERNAL_TOKEN` | Secret xác thực header `X-Internal-Token` cho route `/api/v1/internal/*` | Bắt buộc đặt secret riêng |
| `FIREBASE_PROJECT_ID` | ID dự án Firebase dùng để verify ID token và gửi FCM | Tùy dự án Firebase |
| `FIREBASE_SERVICE_ACCOUNT_PATH` | Đường dẫn tới file service account JSON (mount vào `/run/secrets/firebase-admin.json`) | `./secrets/firebase-admin.json` |
| `FIREBASE_AUTH_EMULATOR_HOST` | Host Firebase Auth Emulator khi chạy local (để trống nếu dùng Auth production) | `host.docker.internal:9099` |
| `PUBLIC_ORIGIN` | Origin được phép gọi CORS tới `api-gateway` | `http://localhost:3000` |
| `API_PORT` | Cổng public trên `127.0.0.1` của `api-gateway` | `8080` |

**Các container trong `../backend/compose.yaml`:**
- `parking-db` (`postgres:16.13-alpine`, volume `parking-data`, mạng `private`)
- `notification-db` (`postgres:16.13-alpine`, volume `notification-data`, mạng `private`)
- `rabbitmq` (`rabbitmq:4.1.4-management-alpine`, volume `rabbit-data`, mạng `private`)
- `parking-service` (build từ `deploy/Dockerfile`, port nội bộ `8081`, healthcheck `/ready`)
- `notification-service` (port nội bộ `8082`, healthcheck `/ready`)
- `api-gateway` (port `127.0.0.1:${API_PORT:-8080}:8080`, healthcheck `/ready`)

### 8.2. Lệnh chạy & kiểm thử

**Với Backend Microservices (`../backend/`):**

```powershell
cd backend
Copy-Item .env.example .env   # Sau đó cấu hình secret và service-account JSON
npm ci
npm run typecheck             # Kiểm tra TypeScript (tsc --noEmit)
npm test                      # Chạy Vitest (parkingFee.test.ts)
npm run build                 # Biên dịch TypeScript sang dist/
npm run up                    # Khởi động toàn bộ stack bằng Docker Compose
```

**Với Firebase Cloud Functions (`../functions/`):**

```powershell
cd functions
npm install
npm run build                 # Biên dịch TypeScript sang lib/
npm test                      # Chạy Jest test đối soát với contracts/
npm run seed                  # Nạp dữ liệu mẫu vào Firestore/Auth Emulator
npm run serve                 # Build và chạy Functions Emulator
```

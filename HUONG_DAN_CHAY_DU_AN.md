# Hướng Dẫn Cài Đặt & Chạy Dự Án Smart Parking Trên Máy Khác

Tài liệu này hướng dẫn chi tiết cách thiết lập môi trường và khởi chạy toàn bộ hệ thống **Smart Parking** (Backend Microservices trên Docker, Firebase Auth Emulator, Web Admin / Bộ giả lập cổng & cảm biến IoT, và ứng dụng Android) khi copy hoặc giải nén mã nguồn sang một máy tính mới.

---

## 1. Tổng Quan Thành Phần & Cổng Dịch Vụ

| Thành phần | Địa chỉ / Cổng | Ghi chú |
|---|---|---|
| **API Gateway** (`api-gateway`) | `0.0.0.0:8080` (`http://127.0.0.1:8080/health`) | Cổng REST API chính cho App Android & Web Admin |
| **Firebase Auth Emulator** | `0.0.0.0:9099` (UI: `http://localhost:4000/auth`) | Xác thực người dùng JWT cục bộ |
| **Admin Dashboard** (`admin-web`) | `http://localhost:3000` | Bảng điều khiển quản trị bãi đỗ |
| **Web Parking Simulator** | `http://localhost:3000/?sim=1` | Giả lập camera, cảm biến ô `A1–B2` & barie (`WEB_SIM_01`) |
| **Docker nội bộ** | `parking-service` (`8081`), `notification-service` (`8082`), `parking-db` (PostgreSQL 16), `notification-db` (PostgreSQL 16), `rabbitmq` (`4.1.4`) | Chỉ giao tiếp nội bộ trong mạng Docker Compose |

---

## 2. Yêu Cầu Phần Mềm Trên Máy Mới

- **Docker Desktop** (đã cài đặt và **đang chạy**)
- **Node.js** (khuyến nghị bản LTS 20–24) kèm `npm`
- **Java JDK 17+** (cần cho Firebase Emulator và build Android)
- **Firebase CLI**: cài toàn cục bằng lệnh:
  ```bash
  npm install -g firebase-tools
  ```
- **Android Studio** (hỗ trợ **Android SDK 35**, `minSdk 26`)

---

## 3. Bước 1 – Cấu Hình Môi Trường Lần Đầu

Thực hiện tại thư mục gốc của dự án (`PARKING_APP/`).

### 3.1. Tạo file `backend/.env`

Copy từ `backend/.env.example` sang `backend/.env`:

```powershell
# Windows PowerShell
Copy-Item backend\.env.example backend\.env
```

```bash
# macOS / Linux
cp backend/.env.example backend/.env
```

Sau đó chỉnh sửa nội dung `backend/.env`:

```env
POSTGRES_PASSWORD=chon-mot-mat-khau-manh-1
RABBITMQ_PASSWORD=chon-mot-mat-khau-manh-2
NOTIFICATION_DB_PASSWORD=chon-mot-mat-khau-manh-3
INTERNAL_TOKEN=chon-mot-chuoi-bi-mat-bat-ky
FIREBASE_PROJECT_ID=demo-iot-parking-smart
FIREBASE_SERVICE_ACCOUNT_PATH=./secrets/firebase-admin.json
FIREBASE_AUTH_EMULATOR_HOST=host.docker.internal:9099
PUBLIC_ORIGIN=http://localhost:3000
API_PORT=8080
```

> **Quan trọng:** `FIREBASE_PROJECT_ID` phải là `demo-iot-parking-smart` để khớp với `android-app/app/google-services.json` và `admin-web/.env` (tránh lỗi `401 Unauthorized` khi xác thực token).

### 3.2. Thiết lập `backend/secrets/firebase-admin.json`

- **Chế độ chạy cục bộ bằng Auth Emulator (mặc định, KHÔNG cần khóa Firebase thật):**
  Tạo một **thư mục rỗng** tên là `backend/secrets/firebase-admin.json`:

  ```powershell
  # Windows PowerShell
  New-Item -ItemType Directory -Path backend\secrets\firebase-admin.json -Force
  ```

  ```bash
  # macOS / Linux
  mkdir -p backend/secrets/firebase-admin.json
  ```

  Khi đường dẫn này là thư mục (không phải file), Docker vẫn mount hợp lệ và `backend/src/common/src/firebase.ts` sẽ tự động bỏ qua `GOOGLE_APPLICATION_CREDENTIALS` để chạy ở chế độ Emulator.
  > **Cảnh báo:** **Không** tạo file rỗng hoặc file `{}` tên `firebase-admin.json`, vì Backend sẽ báo lỗi đọc khóa (private key).

- **Chế độ dùng dự án Firebase thật (production):**
  Thay thế bằng **file** Service Account JSON thật tại `backend/secrets/firebase-admin.json`, và để trống `FIREBASE_AUTH_EMULATOR_HOST=` trong `backend/.env`.

### 3.3. Tạo file `admin-web/.env`

```powershell
# Windows PowerShell
Copy-Item admin-web\.env.example admin-web\.env
```

```bash
# macOS / Linux
cp admin-web/.env.example admin-web/.env
```

Giữ nguyên các giá trị mặc định trong `admin-web/.env` (đặc biệt là `VITE_FIREBASE_PROJECT_ID=demo-iot-parking-smart`, `VITE_USE_EMULATOR=true`, `VITE_EMULATOR_HOST=127.0.0.1`).

### 3.4. Lưu ý về `android-app/local.properties`

- **Không** copy `android-app/local.properties` từ máy cũ.
- Khi mở thư mục `android-app/` bằng Android Studio trên máy mới, IDE sẽ tự động sinh lại `local.properties` với đường dẫn `sdk.dir` đúng của máy đó.

---

## 4. Bước 2 – Khởi Động Backend, Auth Emulator & Web Admin / Simulator

### Cách 1: Tự động trên Windows (Khuyến nghị)

Mở PowerShell tại thư mục gốc dự án và chạy:

```powershell
.\start.ps1
```

(Hoặc nhấp đúp `start.bat`.)

Script sẽ tự động:
1. Kiểm tra Docker Desktop và `backend/.env`.
2. Khởi động **Firebase Auth Emulator** (cổng `9099`, tự lưu/nạp lại tài khoản ở `.run/emulator-data`).
3. Build & khởi động 6 container Backend bằng Docker Compose (tự chạy migration SQL, nạp sẵn `lot_live_01` với 4 ô `A1–B2` và 6 bãi đỗ mẫu).
4. Cài `node_modules` (nếu thiếu) và khởi động **Admin Web & Web Simulator** (cổng `3000`).

Các cờ tùy chọn hữu ích:
- `.\start.ps1 -NoBuild`: bỏ qua build lại Docker image khi khởi động lần sau (nhanh hơn).
- `.\start.ps1 -OpenBrowser`: tự mở trình duyệt sau khi sẵn sàng.
- `.\start.ps1 -SkipAdminWeb`: chỉ chạy Backend + Auth Emulator, bỏ qua `admin-web`.

### Cách 2: Thủ công (macOS / Linux / Windows)

Mở **3 cửa sổ terminal riêng**:

**Terminal 1 – Firebase Auth Emulator:**
```bash
firebase emulators:start --only auth --project demo-iot-parking-smart
```

**Terminal 2 – Backend Docker Compose:**
```bash
docker compose -f backend/compose.yaml --env-file backend/.env up --build -d
```

**Terminal 3 – Admin Web & Simulator:**
```bash
cd admin-web
npm install
npm run dev
```

### Kiểm tra sau khi khởi động

- API Gateway Health: `http://127.0.0.1:8080/health` (trả HTTP `200`)
- Auth Emulator UI: `http://localhost:4000/auth`
- Admin Dashboard: `http://localhost:3000`
- Web Parking Simulator: `http://localhost:3000/?sim=1`

---

## 5. Bước 3 – Chạy Ứng Dụng Android (`android-app/`)

### Cách A: Chạy trên Android Emulator (Mặc định)

Trong `android-app/app/build.gradle.kts`, giá trị mặc định đã trỏ sẵn về máy host từ Emulator:
- `PARKING_API_BASE_URL=http://10.0.2.2:8080`
- `FIREBASE_AUTH_EMULATOR_HOST=10.0.2.2`

Thao tác:
1. Mở **Android Studio** -> **File -> Open** -> chọn thư mục `android-app/`.
2. Đợi Gradle Sync hoàn tất.
3. Chọn một thiết bị ảo (Android 8.0 / API 26 trở lên) rồi nhấn **Run**.

Hoặc build APK debug bằng dòng lệnh:
```powershell
cd android-app
.\gradlew.bat :app:assembleDebug
```

### Cách B: Chạy trên điện thoại Android thật (Wi-Fi LAN hoặc Mobile Hotspot)

1. Kết nối điện thoại và máy tính vào **cùng mạng Wi-Fi** (hoặc bật **Mobile Hotspot** trên Windows rồi cho điện thoại kết nối).
2. Lấy địa chỉ **IPv4** của máy tính:
   ```powershell
   ipconfig
   ```
   *(Với Windows Mobile Hotspot mặc định thường là `192.168.137.1`.)*
3. Mở **Windows Firewall** cho TCP cổng `8080` và `9099` (chạy PowerShell bằng **Run as Administrator**):
   ```powershell
   New-NetFirewallRule -DisplayName "SmartParking API 8080" -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow
   New-NetFirewallRule -DisplayName "SmartParking Auth 9099" -Direction Inbound -Protocol TCP -LocalPort 9099 -Action Allow
   ```
4. Build file APK trỏ tới IP máy tính (trên Windows PowerShell 5.1 cần đặt dấu nháy kép quanh tham số `-P`):
   ```powershell
   cd android-app
   .\gradlew.bat :app:assembleDebug "-PPARKING_API_BASE_URL=http://<IP_MAY_TINH>:8080" "-PFIREBASE_AUTH_EMULATOR_HOST=<IP_MAY_TINH>"
   ```
   Ví dụ với Mobile Hotspot:
   ```powershell
   .\gradlew.bat :app:assembleDebug "-PPARKING_API_BASE_URL=http://192.168.137.1:8080" "-PFIREBASE_AUTH_EMULATOR_HOST=192.168.137.1"
   ```
   *(Trên macOS/Linux dùng `./gradlew`.)*
5. Cài file APK vừa xuất tại `android-app/app/build/outputs/apk/debug/app-debug.apk`:
   - Cắm cáp USB và bật USB Debugging: `adb install -r app/build/outputs/apk/debug/app-debug.apk`
   - Hoặc copy file `.apk` sang điện thoại để cài trực tiếp.

---

## 6. Bước 4 – Luồng Kiểm Thử / Demo Nhanh (End-to-End)

1. Mở ứng dụng Android -> **Đăng ký** tài khoản mới -> đăng nhập.
2. Vào **Tài khoản -> Phương tiện** thêm biển số xe (ví dụ `30A-999.88`) và thêm thẻ thanh toán ảo ở tab **Thẻ**.
3. Quay lại tab **Khám phá**, chọn **Bãi đỗ Thông Minh A-B (Web Giả lập)** (`lot_live_01`) -> chọn ô trống và xác nhận **Đặt chỗ giữ vị trí**.
4. Mở **Web Simulator** tại `http://localhost:3000/?sim=1`, giả lập xe đúng biển số đi qua **Cổng VÀO** -> ứng dụng tự động chuyển sang màn hình **Phiên đỗ hiện tại**, bật thông báo đếm giờ liên tục và cập nhật Widget màn hình chính.
5. Gửi yêu cầu ra cổng hoặc giả lập xe tới **Cổng RA** rồi xác nhận mở barie trên App (có hỗ trợ xác thực sinh trắc học nếu máy đã cài khóa màn hình/vân tay) -> ứng dụng tự động chuyển sang **Chi tiết hóa đơn** với mức phí đúng biểu giá (`20.000đ` ngay từ phút đầu tại `lot_live_01`).

---

## 7. Bước 5 – Chạy Unit Tests & Dừng / Reset Hệ Thống

### Chạy kiểm thử tự động

- **Backend (TypeScript + Vitest):**
  ```bash
  cd backend
  npm ci
  npm run typecheck
  npm test
  ```
- **Android (JUnit 4):**
  ```powershell
  cd android-app
  .\gradlew.bat :app:testDebugUnitTest
  ```

### Dừng & làm sạch dữ liệu

- **Windows:**
  ```powershell
  .\stop.ps1                  # Dừng toàn bộ (giữ nguyên dữ liệu DB & tài khoản Auth)
  .\stop.ps1 -Volumes         # Dừng và xóa database Docker để reset sạch về seed gốc
  .\stop.ps1 -ClearAuthData   # Xóa luôn tài khoản đã lưu trong .run/emulator-data
  ```
  *(Hoặc nhấp đúp `stop.bat` để dừng nhanh.)*
- **macOS / Linux:** nhấn `Ctrl + C` ở terminal chạy Firebase Emulator và Admin Web, sau đó chạy:
  ```bash
  docker compose -f backend/compose.yaml --env-file backend/.env down
  # Thêm -v nếu muốn reset toàn bộ database
  ```

---

## 8. Xử Lý Nhanh Các Lỗi Thường Gặp

| Hiện tượng lỗi | Nguyên nhân & Cách xử lý |
|---|---|
| Backend lỗi đọc `firebase-admin.json` / private key | Bạn đã tạo **file** rỗng thay vì **thư mục** rỗng. Xóa file đó và tạo thư mục `backend/secrets/firebase-admin.json` (xem mục 3.2). |
| App hoặc Admin Web báo `401 Unauthorized` | Lệch `FIREBASE_PROJECT_ID`. Đảm bảo cả `backend/.env` và `admin-web/.env` đều dùng `demo-iot-parking-smart` (khớp với `android-app/app/google-services.json`). |
| Điện thoại thật không kết nối được API hoặc đăng nhập lỗi | Kiểm tra cùng mạng Wi-Fi/Hotspot, xác nhận lại IPv4 (`ipconfig`), mở Firewall TCP `8080` và `9099`, rồi build lại APK với đúng `-PPARKING_API_BASE_URL` và `-PFIREBASE_AUTH_EMULATOR_HOST`. |
| Lỗi cổng `8080`, `9099` hoặc `3000` đã được sử dụng | Chạy `.\stop.ps1` hoặc tắt tiến trình đang chiếm cổng (`Get-NetTCPConnection -LocalPort 8080`). |
| Lỗi `Docker daemon is not running` | Mở ứng dụng **Docker Desktop**, đợi biểu tượng chuyển xanh (Running) rồi chạy lại lệnh khởi động. |
| Lỗi Gradle / JDK trên Android Studio | Vào **Settings -> Build, Execution, Deployment -> Build Tools -> Gradle** và chọn **Gradle JDK = 17** (hoặc JDK đi kèm Android Studio). |
| Thông báo liên tục không hiện trên Android 13+ | Vào **Cài đặt máy -> Ứng dụng -> IOT Parking -> Quyền / Thông báo** và bật quyền thông báo. |
| Hộp thoại sinh trắc học báo thiết bị chưa thiết lập | Cài vân tay/khuôn mặt/mã PIN trong Cài đặt máy, hoặc tắt tạm công tắc **Bảo mật sinh trắc học** trong mục **Cài đặt** của ứng dụng. |

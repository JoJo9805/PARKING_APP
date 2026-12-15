# Parking backend

The backend provides a Fastify API, PostgreSQL, RabbitMQ, and a notification
worker for the Smart Parking system. Firebase Auth remains the identity
provider (API requests use a Firebase ID token as a Bearer token), and FCM is
used for push delivery. Gate events, slot sensors, and barrier commands are
driven directly by the integrated Web Parking Simulator (`WEB_SIM_01`) inside
`admin-web`.

## Local setup

Requirements: Node.js 24, Docker Compose, and a Firebase service-account JSON
with permissions to verify tokens and send FCM messages.

1. Copy `.env.example` to `.env` and set unique secrets, the Firebase project
   ID, and the service-account path. Keep the service-account file out of Git.
   The sample environment targets a Firebase Auth Emulator on the host. For a
   production Firebase Auth project, clear `FIREBASE_AUTH_EMULATOR_HOST` and
   build Android with `-PFIREBASE_AUTH_EMULATOR=false`. Set
   `-PPARKING_API_BASE_URL=https://your-api-host` for the deployed API.
2. Run `npm ci`.
3. Start the stack with `npm run up`. The API Gateway listens on
   `127.0.0.1:8080` by default; PostgreSQL and RabbitMQ are private to the
   Compose network.
4. Run `npm run typecheck`, `npm test`, and `npm run build` for local checks.

Database migrations run automatically on service startup and are tracked in
`schema_migrations` (including `005_simulator_seed.sql`, which seeds
`lot_live_01` with slots `A1`–`B2` and virtual station `WEB_SIM_01`). Add new
numbered migrations rather than editing one that has already been applied.

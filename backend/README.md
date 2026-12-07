# Parking backend

The backend replaces Firestore/Cloud Functions for parking operations with a
Fastify API, PostgreSQL, RabbitMQ, and a notification worker. Firebase Auth
remains the identity provider; API requests use a Firebase ID token as a Bearer
token, and FCM is used for push delivery.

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
`schema_migrations`. Add new numbered migrations rather than editing one that
has already been applied.

## Migration status

The backend contains the reservation transaction/idempotency flow, reservation
audit log, gate in/out processing, transactional outbox, notification delivery,
expiry, and read-only reservation reconciliation. Android and Admin clients use
the REST API while Firebase Auth remains in place. Device command polling and
acknowledgement endpoints are available under `/api/v1/internal/devices`; they
require `X-Internal-Token` and are intended for trusted Edge integrations.

The Edge device software still needs to integrate with that contract. A device
polls `GET /api/v1/internal/devices/{deviceId}/commands?limit=20` and reports a
terminal result to `POST /api/v1/internal/devices/{deviceId}/commands/{id}/result`
with, for example, `{"status":"executed","result":{}}` (use `"failed"` for a
failed command). Unacknowledged commands
are made available again after two minutes, so Edge handlers should be
idempotent. Do not expose the internal token to mobile or browser clients.

There is not yet a Firestore data importer, verified backup/rollback procedure,
or production cutover. Docker-backed end-to-end validation is also pending.
Do not direct production traffic to this stack until those items are complete.

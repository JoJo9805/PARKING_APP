import cors from "@fastify/cors";
import proxy from "@fastify/http-proxy";
import rateLimit from "@fastify/rate-limit";
import Fastify from "fastify";
import {
  HttpError,
  registerCommonHooks,
  registerHealthRoutes,
  requireUser,
} from "../../../common/src/index.js";

const port = Number(process.env.PORT || 8080);
const parkingUrl = process.env.PARKING_SERVICE_URL || "http://parking-service:8081";
const notificationUrl = process.env.NOTIFICATION_SERVICE_URL || "http://notification-service:8082";
const app = Fastify({ logger: true, bodyLimit: 10 * 1024 });
registerCommonHooks(app);

await app.register(cors, {
  origin: process.env.PUBLIC_ORIGIN || "http://localhost:3000",
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Authorization", "Content-Type", "Idempotency-Key", "X-Correlation-ID"],
  exposedHeaders: ["X-Correlation-ID"],
});
await app.register(rateLimit, {
  hook: "preHandler",
  max: 120,
  timeWindow: "1 minute",
  keyGenerator: request => request.principal?.uid || request.ip,
});

registerHealthRoutes(app);
app.get("/ready", async (_request, reply) => reply.code(200).send({ status: "ready" }));
app.addHook("onRequest", async request => {
  const isInternal = request.url.startsWith("/internal/") ||
    request.url.startsWith("/api/v1/internal/");
  if (request.url.startsWith("/api/v1/") && !isInternal) requireUser(request);
  if (isInternal) {
    const expected = process.env.INTERNAL_TOKEN;
    if (!expected || request.headers["x-internal-token"] !== expected) {
      throw new HttpError(403, "INTERNAL_ROUTE_BLOCKED", "Endpoint nội bộ không được public.");
    }
  }
});

await app.register(proxy, {
  upstream: notificationUrl,
  prefix: "/api/v1/notifications",
  rewritePrefix: "/api/v1/notifications",
  httpMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
  proxyPayloads: false,
  http: { requestOptions: { timeout: 5_000 } },
});
await app.register(proxy, {
  upstream: parkingUrl,
  prefix: "/api/v1",
  rewritePrefix: "/api/v1",
  httpMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
  proxyPayloads: false,
  http: { requestOptions: { timeout: 5_000 } },
});

await app.listen({ host: "0.0.0.0", port });

const shutdown = async () => {
  await app.close();
  process.exit(0);
};
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);

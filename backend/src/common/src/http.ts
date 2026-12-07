import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { firebaseAuth } from "./firebase.js";

export interface AuthenticatedUser {
  uid: string;
  email: string | null;
  isAdmin: boolean;
}

declare module "fastify" {
  interface FastifyRequest {
    principal: AuthenticatedUser | null;
  }
}

export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export function registerCommonHooks(app: FastifyInstance): void {
  app.decorateRequest("principal", null);
  app.addHook("onRequest", async (request, reply) => {
    reply.header(
      "X-Correlation-ID",
      request.headers["x-correlation-id"]?.toString() || request.id
    );

    const authorization = request.headers.authorization;
    if (!authorization) return;
    const match = /^Bearer\s+(.+)$/i.exec(authorization);
    if (!match) throw new HttpError(401, "INVALID_AUTHORIZATION", "Bearer token không hợp lệ.");
    try {
      const decoded = await firebaseAuth.verifyIdToken(match[1]);
      request.principal = {
        uid: decoded.uid,
        email: decoded.email || null,
        isAdmin: decoded.admin === true,
      };
    } catch (error) {
      request.log.warn({ err: error }, "Firebase ID token verification failed.");
      throw new HttpError(401, "UNAUTHENTICATED", "Phiên đăng nhập không hợp lệ hoặc đã hết hạn.");
    }
  });

  app.setErrorHandler((error: FastifyError | HttpError, request, reply) => {
    const statusCode = error instanceof HttpError ? error.statusCode : error.statusCode || 500;
    const code = error instanceof HttpError ? error.code : "INTERNAL";
    if (statusCode >= 500) request.log.error({ err: error }, "Request failed.");
    else request.log.info({ code, statusCode }, "Request rejected.");
    reply.code(statusCode).send({
      code,
      message: statusCode >= 500 ? "Lỗi hệ thống." : error.message,
      correlationId: request.id,
    });
  });
}

export function requireUser(request: FastifyRequest): AuthenticatedUser {
  if (!request.principal) {
    throw new HttpError(401, "UNAUTHENTICATED", "Vui lòng đăng nhập.");
  }
  return request.principal;
}

export function requireAdmin(request: FastifyRequest): AuthenticatedUser {
  const principal = requireUser(request);
  if (!principal.isAdmin) throw new HttpError(403, "FORBIDDEN", "Không có quyền quản trị.");
  return principal;
}

export function requireInternal(request: FastifyRequest): void {
  const expected = process.env.INTERNAL_TOKEN;
  if (!expected || request.headers["x-internal-token"] !== expected) {
    throw new HttpError(403, "INTERNAL_AUTH_REQUIRED", "Endpoint nội bộ không được phép.");
  }
}

export function registerHealthRoutes(app: FastifyInstance): void {
  app.get("/health", async () => ({ status: "ok" }));
}

export function requireValue<T>(value: T | null | undefined, code: string, message: string): T {
  if (value === null || value === undefined) throw new HttpError(404, code, message);
  return value;
}

export type Reply = FastifyReply;

import { auth } from "../firebase";

const apiBaseUrl = (
  import.meta.env.VITE_PARKING_API_BASE_URL || "http://127.0.0.1:8080"
).replace(/\/+$/, "");

export class ParkingApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export async function parkingApi<T = unknown>(
  path: string,
  init: RequestInit = {}
): Promise<T> {
  const user = auth.currentUser;
  if (!user) throw new ParkingApiError(401, "UNAUTHENTICATED", "Vui lòng đăng nhập.");
  const token = await user.getIdToken();
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  headers.set("Accept", "application/json");
  if (init.body !== undefined) headers.set("Content-Type", "application/json");

  const response = await fetch(`${apiBaseUrl}${path}`, { ...init, headers });
  const text = await response.text();
  const body = text ? JSON.parse(text) : undefined;
  if (!response.ok) {
    throw new ParkingApiError(
      response.status,
      body?.code || `HTTP_${response.status}`,
      body?.message || `Yêu cầu thất bại (HTTP ${response.status}).`
    );
  }
  return body as T;
}

export function apiJson(method: string, value?: unknown): RequestInit {
  return {
    method,
    ...(value === undefined ? {} : { body: JSON.stringify(value) }),
  };
}

import { findSession, type AuthEnv } from "./auth-session";
import { readBearerToken, verifyAccessToken } from "./identity";
import type { D1Database } from "./memory-store";

export type IdentityMemoryEnv = AuthEnv & {
  AUTH_NATIVE_CLIENT_IDS?: string;
  CORTANA_VECTORIZE?: {
    upsert(vectors: Array<{ id: string; values: number[]; metadata: Record<string, string> }>): Promise<unknown>;
    deleteByIds(ids: string[]): Promise<unknown>;
  };
  CORTANA_LLM_API_KEY?: string;
  CORTANA_LLM_BASE_URL?: string;
  CORTANA_EMBEDDING_MODEL?: string;
};

export type IdentityPrincipal = { issuer: string; subject: string };
export type IdentityMemorySpace = { space_id: string; created_at: string };
export type IdentityPrincipalResolution =
  | { ok: true; principal: IdentityPrincipal; authType: "browser-session" | "native-access-token" }
  | { ok: false; status: 401 | 403 | 503; code: string; message: string };

export function jsonResponse(data: unknown, status = 200, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(extraHeaders);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("Pragma", "no-cache");
  headers.set("X-Content-Type-Options", "nosniff");
  let payload = data;
  if (data !== null && typeof data === "object" && "error" in data &&
      typeof (data as { error?: unknown }).error === "string") {
    const message = (data as { error: string }).error;
    const code = status === 400 ? "BAD_REQUEST"
      : status === 401 ? "UNAUTHORIZED"
      : status === 403 ? "FORBIDDEN"
      : status === 404 ? "NOT_FOUND"
      : status === 409 ? "CONFLICT"
      : status >= 500 ? "SERVICE_UNAVAILABLE"
      : "MEMORY_REQUEST_REJECTED";
    payload = { error: { code, message, requestId: crypto.randomUUID(), retryable: status >= 500 } };
  }
  return new Response(JSON.stringify(payload), { status, headers });
}

/**
 * Browser mutations require exact same-origin Origin.
 * Native calls may omit Origin, but must carry a JWT-shaped bearer token;
 * the route must still verify signature, client allowlist and scope.
 */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  if (!origin) return readBearerToken(request) !== null;
  try { return new URL(origin).origin === new URL(request.url).origin; }
  catch { return false; }
}

export function parseBearerCapability(request: Request): string | null {
  const authorization = request.headers.get("Authorization") || "";
  const fromAuthorization = /^Bearer ([a-f0-9]{64})$/.exec(authorization)?.[1];
  if (fromAuthorization) return fromAuthorization;
  const fromNativeHeader = request.headers.get("X-Cortana-Memory-Capability") || "";
  return /^[a-f0-9]{64}$/.test(fromNativeHeader) ? fromNativeHeader : null;
}

export async function parseJsonObject(request: Request, maxBytes = 8_000): Promise<Record<string, unknown> | null> {
  if (!request.headers.get("Content-Type")?.toLowerCase().includes("application/json")) return null;
  let raw: string;
  try { raw = await request.text(); } catch { return null; }
  if (new TextEncoder().encode(raw).byteLength > maxBytes) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown>
      : null;
  } catch { return null; }
}

export async function resolveIdentityPrincipal(
  env: IdentityMemoryEnv,
  request: Request,
  requiredScopes: string[] = [],
): Promise<IdentityPrincipalResolution> {
  const token = readBearerToken(request);
  if (token) {
    const allowedClientIds = (env.AUTH_NATIVE_CLIENT_IDS || "").split(",").map((item) => item.trim()).filter(Boolean);
    if (!allowedClientIds.length) {
      return { ok: false, status: 503, code: "NATIVE_AUTH_NOT_CONFIGURED", message: "Uwierzytelnianie klientów natywnych nie jest skonfigurowane." };
    }
    const verified = await verifyAccessToken(token, {
      issuer: env.AUTH_ISSUER || "",
      audience: env.AUTH_AUDIENCE || "",
      jwksUrl: env.AUTH_JWKS_URL || "",
      allowedClientIds,
    });
    if (!verified.ok) {
      if (verified.reason === "provider_unavailable") {
        return { ok: false, status: 503, code: "IDENTITY_PROVIDER_UNAVAILABLE", message: "Dostawca kluczy tożsamości jest chwilowo niedostępny." };
      }
      if (verified.reason === "not_configured") {
        return { ok: false, status: 503, code: "NATIVE_AUTH_NOT_CONFIGURED", message: "Weryfikacja tokenów klientów natywnych nie jest skonfigurowana." };
      }
      return { ok: false, status: 401, code: "INVALID_ACCESS_TOKEN", message: "Token dostępu jest nieprawidłowy lub wygasł." };
    }
    const missingScopes = requiredScopes.filter((scope) => !verified.principal.scopes.includes(scope));
    if (missingScopes.length) {
      return { ok: false, status: 403, code: "INSUFFICIENT_SCOPE", message: "Token nie zawiera wymaganych uprawnień." };
    }
    return {
      ok: true,
      authType: "native-access-token",
      principal: { issuer: verified.principal.issuer, subject: verified.principal.subject },
    };
  }
  const session = await findSession(env, request);
  if (!session) {
    return { ok: false, status: 401, code: "LOGIN_REQUIRED", message: "Zaloguj się albo przekaż prawidłowy token dostępu." };
  }
  return { ok: true, authType: "browser-session", principal: { issuer: session.row.issuer, subject: session.row.subject } };
}

export async function findIdentityMemorySpace(db: D1Database, principal: IdentityPrincipal): Promise<IdentityMemorySpace | null> {
  return db.prepare(
    "SELECT space_id, created_at FROM identity_memory_spaces WHERE issuer = ? AND subject = ? LIMIT 1",
  ).bind(principal.issuer, principal.subject).first<IdentityMemorySpace>();
}

export async function createIdempotentEntryId(principal: IdentityPrincipal, idempotencyKey: string): Promise<string> {
  const material = new TextEncoder().encode(principal.issuer + "\u0000" + principal.subject + "\u0000" + idempotencyKey);
  const digest = await crypto.subtle.digest("SHA-256", material);
  const hex = Array.from(new Uint8Array(digest).slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("").split("");
  hex[12] = "5";
  hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const value = hex.join("");
  return value.slice(0, 8) + "-" + value.slice(8, 12) + "-" + value.slice(12, 16) + "-" + value.slice(16, 20) + "-" + value.slice(20);
}

export function parseTags(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((tag): tag is string => typeof tag === "string")
      .map((tag) => tag.trim().slice(0, 40)).filter(Boolean).slice(0, 10)
    : [];
}

import { findSession, type AuthEnv } from "./auth-session";
import type { D1Database } from "./memory-store";

export type IdentityMemoryEnv = AuthEnv & {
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
    payload = {
      error: {
        code,
        message,
        requestId: crypto.randomUUID(),
        retryable: status >= 500,
      },
    };
  }
  return new Response(JSON.stringify(payload), { status, headers });
}

export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  if (!origin) return false;
  try { return new URL(origin).origin === new URL(request.url).origin; }
  catch { return false; }
}

export function parseBearerCapability(request: Request): string | null {
  const value = request.headers.get("Authorization") || "";
  const match = /^Bearer ([a-f0-9]{64})$/.exec(value);
  return match?.[1] || null;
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

export async function findIdentityMemorySpace(
  db: D1Database,
  principal: IdentityPrincipal,
): Promise<IdentityMemorySpace | null> {
  return db.prepare(
    "SELECT space_id, created_at FROM identity_memory_spaces WHERE issuer = ? AND subject = ? LIMIT 1",
  ).bind(principal.issuer, principal.subject).first<IdentityMemorySpace>();
}

export async function resolveIdentityMemory(
  env: IdentityMemoryEnv,
  request: Request,
): Promise<{ principal: IdentityPrincipal; space: IdentityMemorySpace } | null> {
  if (!env.CORTANA_DB) return null;
  const session = await findSession(env, request);
  if (!session) return null;
  const principal = { issuer: session.row.issuer, subject: session.row.subject };
  const space = await findIdentityMemorySpace(env.CORTANA_DB, principal);
  return space ? { principal, space } : null;
}

export async function createIdempotentEntryId(
  principal: IdentityPrincipal,
  idempotencyKey: string,
): Promise<string> {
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

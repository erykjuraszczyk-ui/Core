import { onRequestPost as legacyChat, onRequestPostWithMemorySpace } from "../chat";

import { findIdentityMemorySpace, resolveIdentityPrincipal, type IdentityMemoryEnv } from "../../lib/identity-memory";
import { readBearerToken } from "../../lib/identity";

type LegacyChatContext = Parameters<typeof legacyChat>[0];
type ChatContext = Omit<LegacyChatContext, "env"> & {
  env: LegacyChatContext["env"] & IdentityMemoryEnv;
};

const ALLOWED_BODY_KEYS = new Set(["messages", "personality", "mood", "useMemory"]);
const MAX_BODY_BYTES = 24_000;

function apiError(status: number, code: string, message: string, retryable = false): Response {
  return Response.json({
    error: {
      code,
      message,
      requestId: crypto.randomUUID(),
      retryable,
    },
  }, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function forwardedRequest(source: Request, body: string): Request {
  const headers = new Headers(source.headers);
  headers.delete("Content-Length");
  return new Request(source.url, {
    method: "POST",
    headers,
    body,
    signal: source.signal,
  });
}

function errorCode(status: number, supplied?: unknown): string {
  if (typeof supplied === "string" && /^[A-Z0-9_]{2,64}$/.test(supplied)) return supplied;
  if (status === 400) return "BAD_REQUEST";
  if (status === 401) return "UNAUTHORIZED";
  if (status === 403) return "FORBIDDEN";
  if (status === 413) return "PAYLOAD_TOO_LARGE";
  if (status === 415) return "UNSUPPORTED_MEDIA_TYPE";
  if (status === 429) return "RATE_LIMITED";
  if (status === 502) return "UPSTREAM_ERROR";
  if (status >= 500) return "SERVICE_UNAVAILABLE";
  return "REQUEST_REJECTED";
}

async function normalizeError(response: Response): Promise<Response> {
  if (response.ok || !response.headers.get("Content-Type")?.includes("application/json")) {
    return response;
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  const details = isRecord(payload) ? payload : {};
  const rawError = details.error;
  const message = typeof rawError === "string"
    ? rawError
    : "Żądanie nie mogło zostać przetworzone.";
  const headers = new Headers(response.headers);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");

  return new Response(JSON.stringify({
    error: {
      code: errorCode(response.status, details.code),
      message,
      requestId: crypto.randomUUID(),
      retryable: response.status === 429 || response.status >= 500,
    },
  }), { status: response.status, headers });
}

export async function onRequestPost(context: ChatContext): Promise<Response> {
  const { request } = context;
  const authorization = request.headers.get("Authorization");
  const capabilityMatch = /^Bearer ([a-f0-9]{64})$/.exec(authorization || "");
  const memoryCapability = capabilityMatch?.[1];
  const nativeAccessToken = authorization !== null && !memoryCapability;
  if (nativeAccessToken && !readBearerToken(request)) {
    return apiError(401, "INVALID_AUTHORIZATION", "Nieprawidłowy nagłówek Authorization.");
  }

  if (!request.headers.get("Content-Type")?.toLowerCase().includes("application/json")) {
    return normalizeError(await legacyChat(context));
  }

  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return apiError(400, "INVALID_REQUEST_BODY", "Nie udało się odczytać treści żądania.");
  }

  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) {
    return apiError(413, "PAYLOAD_TOO_LARGE", "Żądanie jest zbyt duże.");
  }

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return normalizeError(await legacyChat({
      ...context,
      request: forwardedRequest(request, raw),
    }));
  }

  if (!isRecord(payload)) {
    return apiError(400, "INVALID_REQUEST_BODY", "Treść żądania musi być obiektem JSON.");
  }

  if (payload.useMemory !== undefined && typeof payload.useMemory !== "boolean") {
    return apiError(400, "INVALID_MEMORY_OPTION", "useMemory musi mieć wartość true albo false.");
  }
  let nativeIdentity: Awaited<ReturnType<typeof resolveIdentityPrincipal>> | null = null;
  if (nativeAccessToken) {
    nativeIdentity = await resolveIdentityPrincipal(
      context.env,
      request,
      payload.useMemory === true
        ? ["cortana:chat:invoke", "cortana:memory:read"]
        : ["cortana:chat:invoke"],
    );
    if (!nativeIdentity.ok) {
      return apiError(nativeIdentity.status, nativeIdentity.code, nativeIdentity.message, nativeIdentity.status === 503);
    }
  }
  const unexpected = Object.keys(payload).find((key) => !ALLOWED_BODY_KEYS.has(key));
  if (unexpected) {
    return apiError(
      400,
      "UNSUPPORTED_FIELD",
      unexpected === "memoryToken"
        ? "Token pamięci musi być przekazany w nagłówku Authorization."
        : "Żądanie zawiera nieobsługiwane pole.",
    );
  }

  const { useMemory, ...chatPayload } = payload;
  if (useMemory === true) {
    if (memoryCapability) return apiError(400, "CONFLICTING_MEMORY_AUTH", "Wybierz pamięć konta albo lokalny token pamięci, nie oba jednocześnie.");
    const identity = nativeIdentity?.ok
      ? nativeIdentity
      : await resolveIdentityPrincipal(context.env, request, ["cortana:memory:read"]);
    if (!identity.ok) {
      return apiError(identity.status, identity.code, identity.message, identity.status === 503);
    }
    if (!context.env.CORTANA_DB) return apiError(503, "MEMORY_NOT_CONFIGURED", "Pamięć nie jest skonfigurowana po stronie serwera.", true);
    const space = await findIdentityMemorySpace(context.env.CORTANA_DB, identity.principal);
    if (!space) return apiError(409, "MEMORY_NOT_LINKED", "Najpierw utwórz lub powiąż pamięć z kontem.");
    return normalizeError(await onRequestPostWithMemorySpace({
      ...context,
      request: forwardedRequest(request, JSON.stringify(chatPayload)),
    }, space.space_id));
  }

  const body = JSON.stringify({
    ...chatPayload,
    ...(memoryCapability ? { memoryToken: memoryCapability } : {}),
  });
  return normalizeError(await legacyChat({
    ...context,
    request: forwardedRequest(request, body),
  }));
}

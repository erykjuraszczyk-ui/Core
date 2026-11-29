import { onRequestPost as legacyChat } from "../chat";

type ChatContext = Parameters<typeof legacyChat>[0];

const ALLOWED_BODY_KEYS = new Set(["messages", "personality", "mood"]);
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
  let memoryCapability: string | undefined;

  if (authorization !== null) {
    const match = /^Bearer ([a-f0-9]{64})$/.exec(authorization);
    if (!match) {
      return apiError(401, "INVALID_MEMORY_CAPABILITY", "Nieprawidłowy token pamięci.");
    }
    memoryCapability = match[1];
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
    const forwarded = new Request(request.url, {
      method: "POST",
      headers: request.headers,
      body: raw,
      signal: request.signal,
    });
    return normalizeError(await legacyChat({ ...context, request: forwarded }));
  }

  if (!isRecord(payload)) {
    return apiError(400, "INVALID_REQUEST_BODY", "Treść żądania musi być obiektem JSON.");
  }

  if (isRecord(payload)) {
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
    const body = JSON.stringify({
      ...payload,
      ...(memoryCapability ? { memoryToken: memoryCapability } : {}),
    });
    const forwarded = new Request(request.url, {
      method: "POST",
      headers: request.headers,
      body,
      signal: request.signal,
    });
    return normalizeError(await legacyChat({ ...context, request: forwarded }));
  }

  const forwarded = new Request(request.url, {
    method: "POST",
    headers: request.headers,
    body: raw,
    signal: request.signal,
  });
  return normalizeError(await legacyChat({ ...context, request: forwarded }));
}

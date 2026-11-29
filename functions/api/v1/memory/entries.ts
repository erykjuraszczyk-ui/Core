import {
  findIdentityMemorySpace, jsonResponse, parseJsonObject, parseTags, sameOrigin,
  type IdentityMemoryEnv,
} from "../../../../lib/identity-memory";
import { findSession } from "../../../../lib/auth-session";
import { mapMemoryRow, type MemoryEntry, type MemoryKind } from "../../../../lib/memory-store";
import { upsertMemoryVector, type VectorizeIndex } from "../../../../lib/vector-memory";

type Env = IdentityMemoryEnv & { CORTANA_VECTORIZE?: VectorizeIndex };
type MemoryRow = {
  id: string; kind: MemoryKind; content: string; tags_json: string;
  source: string; created_at: string; updated_at: string;
};

export async function onRequestGet(context: { request: Request; env: Env }): Promise<Response> {
  const { request, env } = context;
  if (!env.CORTANA_DB) return jsonResponse({ error: "Pamięć konta nie jest skonfigurowana." }, 503);
  const session = await findSession(env, request);
  if (!session) return jsonResponse({ error: "Wymagane jest zalogowanie." }, 401);
  const space = await findIdentityMemorySpace(env.CORTANA_DB, {
    issuer: session.row.issuer, subject: session.row.subject,
  });
  if (!space) return jsonResponse({ error: "Pamięć konta nie została jeszcze utworzona." }, 404);

  const result = await env.CORTANA_DB.prepare(
    "SELECT id, kind, content, tags_json, source, created_at, updated_at FROM memory_entries WHERE space_id = ? ORDER BY updated_at DESC LIMIT 100",
  ).bind(space.space_id).all<MemoryRow>();
  return jsonResponse({ entries: (result.results || []).map(mapMemoryRow) });
}

export async function onRequestPost(context: { request: Request; env: Env }): Promise<Response> {
  const { request, env } = context;
  if (!env.CORTANA_DB) return jsonResponse({ error: "Pamięć konta nie jest skonfigurowana." }, 503);
  if (!sameOrigin(request)) return jsonResponse({ error: "Niedozwolone źródło żądania." }, 403);
  const session = await findSession(env, request);
  if (!session) return jsonResponse({ error: "Wymagane jest zalogowanie." }, 401);
  const space = await findIdentityMemorySpace(env.CORTANA_DB, {
    issuer: session.row.issuer, subject: session.row.subject,
  });
  if (!space) return jsonResponse({ error: "Pamięć konta nie została jeszcze utworzona." }, 404);

  const body = await parseJsonObject(request, 12_000);
  if (!body || Object.keys(body).some((key) => !["kind", "content", "tags"].includes(key))) {
    return jsonResponse({ error: "Nieprawidłowa treść wpisu pamięci." }, 400);
  }
  if (typeof body.content !== "string" || !body.content.trim() || body.content.trim().length > 4000) {
    return jsonResponse({ error: "Treść pamięci musi mieć od 1 do 4000 znaków." }, 400);
  }
  if (body.kind !== "semantic" && body.kind !== "episode") {
    return jsonResponse({ error: "Rodzaj pamięci musi być semantic albo episode." }, 400);
  }
  const idempotencyKey = request.headers.get("Idempotency-Key") || "";
  if (!/^[A-Za-z0-9._:-]{16,128}$/.test(idempotencyKey)) {
    return jsonResponse({ error: "Wymagany jest prawidłowy nagłówek Idempotency-Key (16–128 znaków)." }, 400);
  }

  const content = body.content.trim();
  const kind = body.kind as MemoryKind;
  const tags = parseTags(body.tags);
  const id = await (await import("../../../../lib/identity-memory")).createIdempotentEntryId(
    { issuer: session.row.issuer, subject: session.row.subject }, idempotencyKey,
  );
  const now = new Date().toISOString();

  await env.CORTANA_DB.prepare(
    "INSERT OR IGNORE INTO memory_entries (id, space_id, kind, content, tags_json, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(id, space.space_id, kind, content, JSON.stringify(tags), "user-approved", now, now).run();

  const row = await env.CORTANA_DB.prepare(
    "SELECT id, kind, content, tags_json, source, created_at, updated_at FROM memory_entries WHERE id = ? AND space_id = ? LIMIT 1",
  ).bind(id, space.space_id).first<MemoryRow>();
  if (!row) return jsonResponse({ error: "Nie udało się odczytać zapisanego wpisu." }, 503);

  const entry = mapMemoryRow(row);
  if (entry.content !== content || entry.kind !== kind || JSON.stringify(entry.tags) !== JSON.stringify(tags)) {
    return jsonResponse({ error: "Idempotency-Key został już użyty dla innej treści." }, 409);
  }

  const indexed = await upsertMemoryVector(env.CORTANA_VECTORIZE, env, entry, space.space_id);
  const projection = indexed ? "indexed" : "unavailable";
  return jsonResponse({ entry, projection }, 201, { "Idempotency-Key": idempotencyKey });
}

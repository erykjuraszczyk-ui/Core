import {
  findIdentityMemorySpace, jsonResponse, parseJsonObject, parseTags, sameOrigin,
  type IdentityMemoryEnv,
} from "../../../../lib/identity-memory";
import { resolveIdentityPrincipal } from "../../../../lib/identity-memory";
import { mapMemoryRow, type MemoryEntry, type MemoryKind } from "../../../../lib/memory-store";
import { deleteMemoryVectors, upsertMemoryVector, type VectorizeIndex } from "../../../../lib/vector-memory";

type Env = IdentityMemoryEnv & { CORTANA_VECTORIZE?: VectorizeIndex };
type MemoryRow = {
  id: string; kind: MemoryKind; content: string; tags_json: string;
  source: string; created_at: string; updated_at: string;
};

export async function onRequestPatch(context: { request: Request; env: Env; params: { entryId: string } }): Promise<Response> {
  const { request, env, params } = context;
  if (!env.CORTANA_DB) return jsonResponse({ error: "Pamięć konta nie jest skonfigurowana." }, 503);
  if (!sameOrigin(request)) return jsonResponse({ error: "Niedozwolone źródło żądania." }, 403);
  const identity = await resolveIdentityPrincipal(env, request, ["cortana:memory:write"]);
  if (!identity.ok) return jsonResponse({ error: identity.message }, identity.status);
  if (!/^[a-f0-9-]{36}$/i.test(params.entryId)) return jsonResponse({ error: "Nieprawidłowy identyfikator wpisu." }, 400);
  const space = await findIdentityMemorySpace(env.CORTANA_DB, identity.principal);
  if (!space) return jsonResponse({ error: "Pamięć konta nie została utworzona." }, 404);

  const idempotencyKey = request.headers.get("Idempotency-Key") || "";
  if (!/^[A-Za-z0-9._:-]{16,128}$/.test(idempotencyKey)) {
    return jsonResponse({ error: "Wymagany jest prawidłowy nagłówek Idempotency-Key." }, 400);
  }
  const body = await parseJsonObject(request, 12_000);
  if (!body || !Object.keys(body).length || Object.keys(body).some((key) => !["kind", "content", "tags"].includes(key))) {
    return jsonResponse({ error: "Nieprawidłowe dane aktualizacji." }, 400);
  }

  const existing = await env.CORTANA_DB.prepare(
    "SELECT id, kind, content, tags_json, source, created_at, updated_at FROM memory_entries WHERE id = ? AND space_id = ? LIMIT 1",
  ).bind(params.entryId, space.space_id).first<MemoryRow>();
  if (!existing) return jsonResponse({ error: "Nie znaleziono wpisu pamięci." }, 404);

  const current = mapMemoryRow(existing);
  const kind = body.kind === undefined ? current.kind : body.kind;
  const content = body.content === undefined ? current.content : body.content;
  const tags = body.tags === undefined ? current.tags : parseTags(body.tags);
  if (kind !== "semantic" && kind !== "episode") return jsonResponse({ error: "Nieprawidłowy rodzaj pamięci." }, 400);
  if (typeof content !== "string" || !content.trim() || content.trim().length > 4000) {
    return jsonResponse({ error: "Treść pamięci musi mieć od 1 do 4000 znaków." }, 400);
  }
  const now = new Date().toISOString();
  await env.CORTANA_DB.prepare(
    "UPDATE memory_entries SET kind = ?, content = ?, tags_json = ?, updated_at = ? WHERE id = ? AND space_id = ?",
  ).bind(kind, content.trim(), JSON.stringify(tags), now, params.entryId, space.space_id).run();

  const updated: MemoryEntry = {
    ...current, kind, content: content.trim(), tags, updatedAt: now,
  };
  await upsertMemoryVector(env.CORTANA_VECTORIZE, env, updated, space.space_id);
  return jsonResponse({ entry: updated, updated: true }, 200, { "Idempotency-Key": idempotencyKey });
}

export async function onRequestDelete(context: { request: Request; env: Env; params: { entryId: string } }): Promise<Response> {
  const { request, env, params } = context;
  if (!env.CORTANA_DB) return jsonResponse({ error: "Pamięć konta nie jest skonfigurowana." }, 503);
  if (!sameOrigin(request)) return jsonResponse({ error: "Niedozwolone źródło żądania." }, 403);
  const identity = await resolveIdentityPrincipal(env, request, ["cortana:memory:delete"]);
  if (!identity.ok) return jsonResponse({ error: identity.message }, identity.status);
  if (!/^[a-f0-9-]{36}$/i.test(params.entryId)) return jsonResponse({ error: "Nieprawidłowy identyfikator wpisu." }, 400);
  const space = await findIdentityMemorySpace(env.CORTANA_DB, identity.principal);
  if (!space) return jsonResponse({ error: "Pamięć konta nie została utworzona." }, 404);

  const deleted = await env.CORTANA_DB.prepare(
    "DELETE FROM memory_entries WHERE id = ? AND space_id = ?",
  ).bind(params.entryId, space.space_id).run();
  if (!deleted.meta?.changes) return jsonResponse({ error: "Nie znaleziono wpisu pamięci." }, 404);
  await deleteMemoryVectors(env.CORTANA_VECTORIZE, [params.entryId]);
  return jsonResponse({ deleted: true });
}

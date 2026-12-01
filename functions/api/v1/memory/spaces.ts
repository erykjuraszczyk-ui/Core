import {
  createMemoryToken, hashMemoryToken,
} from "../../../lib/memory-store";
import { deleteMemoryVectors, type VectorizeIndex } from "../../../lib/vector-memory";
import {
  findIdentityMemorySpace, jsonResponse, parseJsonObject, sameOrigin, type IdentityMemoryEnv,
} from "../../../lib/identity-memory";
import { resolveIdentityPrincipal } from "../../../lib/identity-memory";

type Env = IdentityMemoryEnv & { CORTANA_VECTORIZE?: VectorizeIndex };
type MemoryIdRow = { id: string };

export async function onRequestGet(context: { request: Request; env: Env }): Promise<Response> {
  const { request, env } = context;
  if (!env.CORTANA_DB) return jsonResponse({ error: "Pamięć konta nie jest skonfigurowana." }, 503);
  const identity = await resolveIdentityPrincipal(env, request, ["cortana:memory:read"]);
  if (!identity.ok) return jsonResponse({ error: identity.message }, identity.status);

  const space = await findIdentityMemorySpace(env.CORTANA_DB, identity.principal);
  if (!space) return jsonResponse({ linked: false, entries: 0 });

  const count = await env.CORTANA_DB.prepare(
    "SELECT COUNT(*) AS total FROM memory_entries WHERE space_id = ?",
  ).bind(space.space_id).first<{ total: number }>();

  return jsonResponse({ linked: true, entries: count?.total || 0, createdAt: space.created_at });
}

export async function onRequestPost(context: { request: Request; env: Env }): Promise<Response> {
  const { request, env } = context;
  if (!env.CORTANA_DB) return jsonResponse({ error: "Pamięć konta nie jest skonfigurowana." }, 503);
  if (!sameOrigin(request)) return jsonResponse({ error: "Niedozwolone źródło żądania." }, 403);
  const identity = await resolveIdentityPrincipal(env, request, ["cortana:memory:write"]);
  if (!identity.ok) return jsonResponse({ error: identity.message }, identity.status);

  const body = await parseJsonObject(request);
  if (!body || body.consent !== true || Object.keys(body).some((key) => key !== "consent")) {
    return jsonResponse({ error: "Wymagana jest jawna zgoda na utworzenie pamięci konta." }, 400);
  }

  const principal = identity.principal;
  const existing = await findIdentityMemorySpace(env.CORTANA_DB, principal);
  if (existing) {
    const count = await env.CORTANA_DB.prepare(
      "SELECT COUNT(*) AS total FROM memory_entries WHERE space_id = ?",
    ).bind(existing.space_id).first<{ total: number }>();
    return jsonResponse({ created: false, linked: true, entries: count?.total || 0 });
  }

  if (!env.CORTANA_DB.batch) {
    return jsonResponse({ error: "Baza D1 nie udostępnia wymaganej transakcji batch." }, 503);
  }
  const id = crypto.randomUUID();
  const tokenHash = await hashMemoryToken(createMemoryToken());
  const now = new Date().toISOString();

  try {
    await env.CORTANA_DB.batch([
      env.CORTANA_DB.prepare(
        "INSERT INTO memory_spaces (id, token_hash, created_at) VALUES (?, ?, ?)",
      ).bind(id, tokenHash, now),
      env.CORTANA_DB.prepare(
        "INSERT INTO identity_memory_spaces (issuer, subject, space_id, created_at) VALUES (?, ?, ?, ?)",
      ).bind(principal.issuer, principal.subject, id, now),
    ]);
  } catch {
    const raced = await findIdentityMemorySpace(env.CORTANA_DB, principal);
    if (raced) {
      const count = await env.CORTANA_DB.prepare(
        "SELECT COUNT(*) AS total FROM memory_entries WHERE space_id = ?",
      ).bind(raced.space_id).first<{ total: number }>();
      return jsonResponse({ created: false, linked: true, entries: count?.total || 0 });
    }
    return jsonResponse({ error: "Nie udało się utworzyć przestrzeni pamięci." }, 503);
  }

  return jsonResponse({ created: true, linked: true, entries: 0 }, 201);
}

export async function onRequestDelete(context: { request: Request; env: Env }): Promise<Response> {
  const { request, env } = context;
  if (!env.CORTANA_DB) return jsonResponse({ error: "Pamięć konta nie jest skonfigurowana." }, 503);
  if (!sameOrigin(request)) return jsonResponse({ error: "Niedozwolone źródło żądania." }, 403);
  const identity = await resolveIdentityPrincipal(env, request, ["cortana:memory:delete"]);
  if (!identity.ok) return jsonResponse({ error: identity.message }, identity.status);

  const space = await findIdentityMemorySpace(env.CORTANA_DB, identity.principal);
  if (!space) return jsonResponse({ error: "Nie znaleziono pamięci konta." }, 404);

  const rows = await env.CORTANA_DB.prepare(
    "SELECT id FROM memory_entries WHERE space_id = ?",
  ).bind(space.space_id).all<MemoryIdRow>();
  const ids = (rows.results || []).map((row) => row.id);

  if (!env.CORTANA_DB.batch) {
    return jsonResponse({ error: "Baza D1 nie udostępnia wymaganej transakcji batch." }, 503);
  }
  await env.CORTANA_DB.batch([
    env.CORTANA_DB.prepare("DELETE FROM memory_entries WHERE space_id = ?").bind(space.space_id),
    env.CORTANA_DB.prepare(
      "DELETE FROM identity_memory_spaces WHERE issuer = ? AND subject = ? AND space_id = ?",
    ).bind(identity.principal.issuer, identity.principal.subject, space.space_id),
    env.CORTANA_DB.prepare("DELETE FROM memory_spaces WHERE id = ?").bind(space.space_id),
  ]);
  await deleteMemoryVectors(env.CORTANA_VECTORIZE, ids);

  return jsonResponse({ deleted: true });
}

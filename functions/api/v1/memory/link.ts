import { createMemoryToken, findMemorySpace, hashMemoryToken } from "../../../lib/memory-store";
import {
  findIdentityMemorySpace, jsonResponse, parseBearerCapability, parseJsonObject,
  sameOrigin, type IdentityMemoryEnv,
} from "../../../lib/identity-memory";
import { resolveIdentityPrincipal } from "../../../lib/identity-memory";

export async function onRequestPost(context: { request: Request; env: IdentityMemoryEnv }): Promise<Response> {
  const { request, env } = context;
  if (!env.CORTANA_DB) return jsonResponse({ error: "Pamięć konta nie jest skonfigurowana." }, 503);
  if (!sameOrigin(request)) return jsonResponse({ error: "Niedozwolone źródło żądania." }, 403);

  const identity = await resolveIdentityPrincipal(env, request, ["cortana:memory:link"]);
  if (!identity.ok) return jsonResponse({ error: identity.message }, identity.status);

  const body = await parseJsonObject(request);
  if (!body || body.consent !== true || Object.keys(body).some((key) => key !== "consent")) {
    return jsonResponse({ error: "Wymagana jest jawna zgoda na powiązanie istniejącej pamięci." }, 400);
  }

  const capability = parseBearerCapability(request);
  if (!capability) return jsonResponse({ error: "Brak prawidłowego tokenu istniejącej pamięci." }, 401);
  const memorySpace = await findMemorySpace(env.CORTANA_DB, capability);
  if (!memorySpace) return jsonResponse({ error: "Nie znaleziono pamięci dla podanego tokenu." }, 401);

  const principal = identity.principal;
  const current = await findIdentityMemorySpace(env.CORTANA_DB, principal);
  if (current) {
    if (current.space_id !== memorySpace.id) {
      return jsonResponse({ error: "To konto ma już inną przestrzeń pamięci. Automatyczne scalanie jest zablokowane." }, 409);
    }
    const replacementHash = await hashMemoryToken(createMemoryToken());
    const rotated = await env.CORTANA_DB.prepare(
      "UPDATE memory_spaces SET token_hash = ? WHERE id = ? AND token_hash = ?",
    ).bind(replacementHash, memorySpace.id, memorySpace.token_hash).run();
    return rotated.meta?.changes
      ? jsonResponse({ linked: true, alreadyLinked: true })
      : jsonResponse({ linked: true, alreadyLinked: true });
  }

  const otherOwner = await env.CORTANA_DB.prepare(
    "SELECT issuer, subject FROM identity_memory_spaces WHERE space_id = ? LIMIT 1",
  ).bind(memorySpace.id).first<{ issuer: string; subject: string }>();
  if (otherOwner) return jsonResponse({ error: "Ta pamięć jest już powiązana z innym kontem." }, 409);

  if (!env.CORTANA_DB.batch) {
    return jsonResponse({ error: "Baza D1 nie udostępnia wymaganej transakcji batch." }, 503);
  }
  const replacementHash = await hashMemoryToken(createMemoryToken());
  try {
    const results = await env.CORTANA_DB.batch([
      env.CORTANA_DB.prepare(
        "UPDATE memory_spaces SET token_hash = ? WHERE id = ? AND token_hash = ?",
      ).bind(replacementHash, memorySpace.id, memorySpace.token_hash),
      env.CORTANA_DB.prepare(
        "INSERT INTO identity_memory_spaces (issuer, subject, space_id, created_at) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM memory_spaces WHERE id = ? AND token_hash = ?)",
      ).bind(principal.issuer, principal.subject, memorySpace.id, new Date().toISOString(), memorySpace.id, replacementHash),
    ]);
    if (results[0]?.meta?.changes !== 1 || results[1]?.meta?.changes !== 1) {
      return jsonResponse({ error: "Nie udało się bezpiecznie powiązać pamięci. Token mógł zostać już wykorzystany." }, 409);
    }
  } catch {
    const raced = await findIdentityMemorySpace(env.CORTANA_DB, principal);
    if (raced?.space_id === memorySpace.id) return jsonResponse({ linked: true, alreadyLinked: true });
    return jsonResponse({ error: "Nie udało się bezpiecznie powiązać pamięci. Sprawdź stan konta i spróbuj ponownie." }, 409);
  }

  const count = await env.CORTANA_DB.prepare(
    "SELECT COUNT(*) AS total FROM memory_entries WHERE space_id = ?",
  ).bind(memorySpace.id).first<{ total: number }>();

  return jsonResponse({ linked: true, alreadyLinked: false, entries: count?.total || 0 }, 201);
}

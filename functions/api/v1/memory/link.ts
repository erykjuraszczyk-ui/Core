import { findMemorySpace } from "../../../../lib/memory-store";
import {
  findIdentityMemorySpace, jsonResponse, parseBearerCapability, parseJsonObject,
  sameOrigin, type IdentityMemoryEnv,
} from "../../../../lib/identity-memory";
import { findSession } from "../../../../lib/auth-session";

export async function onRequestPost(context: { request: Request; env: IdentityMemoryEnv }): Promise<Response> {
  const { request, env } = context;
  if (!env.CORTANA_DB) return jsonResponse({ error: "Pamięć konta nie jest skonfigurowana." }, 503);
  if (!sameOrigin(request)) return jsonResponse({ error: "Niedozwolone źródło żądania." }, 403);

  const session = await findSession(env, request);
  if (!session) return jsonResponse({ error: "Zaloguj się, aby powiązać pamięć z kontem." }, 401);

  const body = await parseJsonObject(request);
  if (!body || body.consent !== true || Object.keys(body).some((key) => key !== "consent")) {
    return jsonResponse({ error: "Wymagana jest jawna zgoda na powiązanie istniejącej pamięci." }, 400);
  }

  const capability = parseBearerCapability(request);
  if (!capability) return jsonResponse({ error: "Brak prawidłowego tokenu istniejącej pamięci." }, 401);
  const memorySpace = await findMemorySpace(env.CORTANA_DB, capability);
  if (!memorySpace) return jsonResponse({ error: "Nie znaleziono pamięci dla podanego tokenu." }, 401);

  const principal = { issuer: session.row.issuer, subject: session.row.subject };
  const current = await findIdentityMemorySpace(env.CORTANA_DB, principal);
  if (current) {
    return current.space_id === memorySpace.id
      ? jsonResponse({ linked: true, alreadyLinked: true })
      : jsonResponse({ error: "To konto ma już inną przestrzeń pamięci. Automatyczne scalanie jest zablokowane." }, 409);
  }

  const otherOwner = await env.CORTANA_DB.prepare(
    "SELECT issuer, subject FROM identity_memory_spaces WHERE space_id = ? LIMIT 1",
  ).bind(memorySpace.id).first<{ issuer: string; subject: string }>();
  if (otherOwner) return jsonResponse({ error: "Ta pamięć jest już powiązana z innym kontem." }, 409);

  try {
    await env.CORTANA_DB.prepare(
      "INSERT INTO identity_memory_spaces (issuer, subject, space_id, created_at) VALUES (?, ?, ?, ?)",
    ).bind(principal.issuer, principal.subject, memorySpace.id, new Date().toISOString()).run();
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

import { createMemoryToken, findMemorySpace, hashMemoryToken } from "../../../lib/memory-store";
import {
  findIdentityMemorySpace, jsonResponse, parseBearerCapability, parseJsonObject,
  sameOrigin, type IdentityMemoryEnv,
} from "../../../lib/identity-memory";
import { findSession } from "../../../lib/auth-session";

async function revokeLegacyCapability(
  env: IdentityMemoryEnv,
  memorySpaceId: string,
  previousHash: string,
): Promise<boolean> {
  if (!env.CORTANA_DB) return false;
  const replacementHash = await hashMemoryToken(createMemoryToken());
  const result = await env.CORTANA_DB.prepare(
    "UPDATE memory_spaces SET token_hash = ? WHERE id = ? AND token_hash = ?",
  ).bind(replacementHash, memorySpaceId, previousHash).run();
  return Boolean(result.meta?.changes);
}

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
    if (current.space_id !== memorySpace.id) {
      return jsonResponse({ error: "To konto ma już inną przestrzeń pamięci. Automatyczne scalanie jest zablokowane." }, 409);
    }
    const revoked = await revokeLegacyCapability(env, memorySpace.id, memorySpace.token_hash);
    return revoked
      ? jsonResponse({ linked: true, alreadyLinked: true })
      : jsonResponse({ error: "Pamięć jest powiązana, ale nie udało się potwierdzić unieważnienia starego tokenu. Ponów operację lub użyj sesji konta." }, 503);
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
    if (raced?.space_id === memorySpace.id) {
      const revoked = await revokeLegacyCapability(env, memorySpace.id, memorySpace.token_hash);
      return revoked
        ? jsonResponse({ linked: true, alreadyLinked: true })
        : jsonResponse({ error: "Pamięć jest powiązana, ale nie udało się unieważnić starego tokenu." }, 503);
    }
    return jsonResponse({ error: "Nie udało się bezpiecznie powiązać pamięci. Sprawdź stan konta i spróbuj ponownie." }, 409);
  }

  const revoked = await revokeLegacyCapability(env, memorySpace.id, memorySpace.token_hash);
  if (!revoked) {
    return jsonResponse({ error: "Pamięć została powiązana, ale nie udało się unieważnić starego tokenu. Ponów operację." }, 503);
  }

  const count = await env.CORTANA_DB.prepare(
    "SELECT COUNT(*) AS total FROM memory_entries WHERE space_id = ?",
  ).bind(memorySpace.id).first<{ total: number }>();

  return jsonResponse({ linked: true, alreadyLinked: false, entries: count?.total || 0 }, 201);
}

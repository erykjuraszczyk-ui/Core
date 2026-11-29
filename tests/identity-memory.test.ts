import { describe, expect, it } from "vitest";
import { createIdempotentEntryId, sameOrigin } from "../functions/lib/identity-memory";
import { onRequestPost as linkMemory } from "../functions/api/v1/memory/link";
import { onRequestGet as getMemorySpace } from "../functions/api/v1/memory/spaces";
import { onRequestGet as listEntries } from "../functions/api/v1/memory/entries";
import { onRequestPost as chatV1 } from "../functions/api/v1/chat";
import type { D1Database } from "../functions/lib/memory-store";

const db = {} as D1Database;

describe("CORTANA identity-bound memory", () => {
  it("derives a stable UUID from the identity and idempotency key", async () => {
    const principal = { issuer: "https://identity.example/", subject: "user-123" };
    const first = await createIdempotentEntryId(principal, "create-memory-entry-0001");
    const replay = await createIdempotentEntryId(principal, "create-memory-entry-0001");
    const otherKey = await createIdempotentEntryId(principal, "create-memory-entry-0002");
    const otherUser = await createIdempotentEntryId({ ...principal, subject: "user-456" }, "create-memory-entry-0001");

    expect(first).toMatch(/^[a-f0-9-]{36}$/);
    expect(replay).toBe(first);
    expect(otherKey).not.toBe(first);
    expect(otherUser).not.toBe(first);
  });

  it("requires an exact same-origin header for mutations", () => {
    expect(sameOrigin(new Request("https://core.example/api/v1/memory/spaces", {
      method: "POST",
      headers: { Origin: "https://core.example" },
    }))).toBe(true);
    expect(sameOrigin(new Request("https://core.example/api/v1/memory/spaces", {
      method: "POST",
      headers: { Origin: "https://evil.example" },
    }))).toBe(false);
    expect(sameOrigin(new Request("https://core.example/api/v1/memory/spaces", { method: "POST" }))).toBe(false);
  });

  it("rejects account-memory linking without an authenticated session", async () => {
    const response = await linkMemory({
      request: new Request("https://core.example/api/v1/memory/link", {
        method: "POST",
        headers: {
          Origin: "https://core.example",
          "Content-Type": "application/json",
          Authorization: "Bearer " + "a".repeat(64),
        },
        body: JSON.stringify({ consent: true }),
      }),
      env: { CORTANA_DB: db },
    });
    expect(response.status).toBe(401);
  });

  it("rejects cross-origin account-memory writes before session lookup", async () => {
    const response = await linkMemory({
      request: new Request("https://core.example/api/v1/memory/link", {
        method: "POST",
        headers: {
          Origin: "https://evil.example",
          "Content-Type": "application/json",
          Authorization: "Bearer " + "a".repeat(64),
        },
        body: JSON.stringify({ consent: true }),
      }),
      env: { CORTANA_DB: db },
    });
    expect(response.status).toBe(403);
  });

  it("does not disclose memory-space status without a session", async () => {
    const response = await getMemorySpace({
      request: new Request("https://core.example/api/v1/memory/spaces"),
      env: { CORTANA_DB: db },
    });
    expect(response.status).toBe(401);
  });

  it("does not list account memory entries without a session", async () => {
    const response = await listEntries({
      request: new Request("https://core.example/api/v1/memory/entries"),
      env: { CORTANA_DB: db },
    });
    expect(response.status).toBe(401);
  });

  it("requires a logged-in identity before account memory can be used in chat", async () => {
    const response = await chatV1({
      request: new Request("https://core.example/api/v1/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [{ role: "user", content: "Cześć" }],
          useMemory: true,
        }),
      }),
      env: { CORTANA_DB: db },
    });
    expect(response.status).toBe(401);
    const body = await response.json() as { error: { code: string } };
    expect(body.error.code).toBe("LOGIN_REQUIRED");
  });
});

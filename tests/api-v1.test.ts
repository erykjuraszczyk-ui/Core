import { describe, expect, it } from "vitest";
import { onRequestPost as chatV1 } from "../functions/api/v1/chat";
import { onRequestGet as healthV1 } from "../functions/api/v1/health";

describe("CORTANA Core API v1", () => {
  it("reports the current application version without exposing secrets", async () => {
    const response = await healthV1({
      env: {
        CORTANA_LLM_API_KEY: "server-only-secret",
        CORTANA_DB: {},
        CORTANA_VECTORIZE: {},
      },
    });
    const body = await response.json() as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(body.service).toBe("cortana-core");
    expect(body.version).toBe("0.13.0");
    expect(body.status).toBe("ok");
    expect(JSON.stringify(body)).not.toContain("server-only-secret");
  });

  it("reports degraded status when required integrations are absent", async () => {
    const response = await healthV1({ env: {} });
    const body = await response.json() as Record<string, unknown>;

    expect(body.status).toBe("degraded");
  });

  it("rejects malformed memory capability headers", async () => {
    const response = await chatV1({
      request: new Request("https://core.example/api/v1/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer not-a-capability",
        },
        body: JSON.stringify({ messages: [{ role: "user", content: "Cześć" }] }),
      }),
      env: {},
    });

    expect(response.status).toBe(401);
    const body = await response.json() as { error: { code: string } };
    expect(body.error.code).toBe("INVALID_MEMORY_CAPABILITY");
  });

  it("does not accept the legacy memoryToken field in the v1 JSON body", async () => {
    const response = await chatV1({
      request: new Request("https://core.example/api/v1/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [{ role: "user", content: "Cześć" }],
          memoryToken: "a".repeat(64),
        }),
      }),
      env: {},
    });

    expect(response.status).toBe(400);
    const body = await response.json() as { error: { code: string; message: string } };
    expect(body.error.code).toBe("UNSUPPORTED_FIELD");
    expect(body.error.message).toContain("Authorization");
  });

  it("normalizes legacy provider configuration errors into the v1 error envelope", async () => {
    const response = await chatV1({
      request: new Request("https://core.example/api/v1/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: "Cześć" }] }),
      }),
      env: {},
    });

    expect(response.status).toBe(503);
    const body = await response.json() as { error: { code: string; retryable: boolean } };
    expect(body.error.code).toBe("MODEL_NOT_CONFIGURED");
    expect(body.error.retryable).toBe(true);
  });

  it("routes an Authorization capability into the existing memory authorization path", async () => {
    const response = await chatV1({
      request: new Request("https://core.example/api/v1/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + "a".repeat(64),
        },
        body: JSON.stringify({ messages: [{ role: "user", content: "Cześć" }] }),
      }),
      env: { CORTANA_LLM_API_KEY: "test-only-key" },
    });

    expect(response.status).toBe(503);
    const body = await response.json() as { error: { message: string } };
    expect(body.error.message).toContain("Pamięć nie jest skonfigurowana");
  });
});

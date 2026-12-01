import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveIdentityPrincipal, sameOrigin, type IdentityMemoryEnv } from "../functions/lib/identity-memory";

const issuer = "https://identity.example/";
const audience = "https://api.cortana.example";
const jwksUrl = "https://identity.example/.well-known/jwks.json";
const clientIds = "android-native-client,desktop-native-client";
let privateKey: CryptoKey;
let publicJwk: JsonWebKey & { kid: string; alg: string; use: string };

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function encodeJson(value: unknown): string {
  return base64Url(new TextEncoder().encode(JSON.stringify(value)));
}

async function makeToken(overrides: Record<string, unknown> = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = encodeJson({ alg: "RS256", typ: "JWT", kid: "native-test-key" });
  const claims = encodeJson({
    iss: issuer,
    aud: audience,
    sub: "native-user-123",
    azp: "android-native-client",
    iat: now,
    exp: now + 600,
    scope: "openid cortana:chat:invoke cortana:memory:read cortana:memory:write",
    ...overrides,
  });
  const signingInput = header + "." + claims;
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(signingInput));
  return signingInput + "." + base64Url(new Uint8Array(signature));
}

const env: IdentityMemoryEnv = {
  AUTH_ISSUER: issuer,
  AUTH_AUDIENCE: audience,
  AUTH_JWKS_URL: jwksUrl,
  AUTH_NATIVE_CLIENT_IDS: clientIds,
};

describe("CORTANA native identity bridge", () => {
  beforeAll(async () => {
    const pair = await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    );
    privateKey = pair.privateKey;
    publicJwk = {
      ...(await crypto.subtle.exportKey("jwk", pair.publicKey)),
      kid: "native-test-key",
      alg: "RS256",
      use: "sig",
    };
  });

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ keys: [publicJwk] }), { status: 200 }),
    ));
  });

  it("accepts a signed access token from an allowlisted native client with the required scope", async () => {
    const jwt = await makeToken();
    const request = new Request("https://core.example/api/v1/memory/entries", {
      headers: { Authorization: `Bearer ${jwt}` },
    });
    const result = await resolveIdentityPrincipal(env, request, ["cortana:memory:read"]);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.authType).toBe("native-access-token");
      expect(result.principal).toEqual({ issuer, subject: "native-user-123" });
    }
  });

  it("rejects a token issued to a client outside the native allowlist", async () => {
    const jwt = await makeToken({ azp: "unregistered-client" });
    const result = await resolveIdentityPrincipal(env, new Request("https://core.example/api/v1/memory/entries", {
      headers: { Authorization: `Bearer ${jwt}` },
    }), ["cortana:memory:read"]);
    expect(result).toMatchObject({ ok: false, status: 401, code: "INVALID_ACCESS_TOKEN" });
  });

  it("rejects native access tokens missing the route scope", async () => {
    const jwt = await makeToken({ scope: "openid cortana:memory:read" });
    const result = await resolveIdentityPrincipal(env, new Request("https://core.example/api/v1/memory/entries", {
      headers: { Authorization: `Bearer ${jwt}` },
    }), ["cortana:memory:write"]);
    expect(result).toMatchObject({ ok: false, status: 403, code: "INSUFFICIENT_SCOPE" });
  });

  it("fails closed when the native client allowlist is not configured", async () => {
    const jwt = await makeToken();
    const result = await resolveIdentityPrincipal({ ...env, AUTH_NATIVE_CLIENT_IDS: "" }, new Request("https://core.example/api/v1/memory/entries", {
      headers: { Authorization: `Bearer ${jwt}` },
    }), ["cortana:memory:read"]);
    expect(result).toMatchObject({ ok: false, status: 503, code: "NATIVE_AUTH_NOT_CONFIGURED" });
  });

  it("allows native mutations without Origin only when a bearer JWT is present", () => {
    expect(sameOrigin(new Request("https://core.example/api/v1/memory/entries", {
      method: "POST",
      headers: { Authorization: "Bearer a.b.c" },
    }))).toBe(true);
    expect(sameOrigin(new Request("https://core.example/api/v1/memory/entries", { method: "POST" }))).toBe(false);
  });

  it("rejects cross-origin browser mutation even when a bearer header is present", () => {
    expect(sameOrigin(new Request("https://core.example/api/v1/memory/entries", {
      method: "POST",
      headers: { Origin: "https://evil.example", Authorization: "Bearer a.b.c" },
    }))).toBe(false);
  });
});

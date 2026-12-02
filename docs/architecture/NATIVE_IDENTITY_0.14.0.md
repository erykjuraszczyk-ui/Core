# CORTANA CORE v0.14.0 — Native Identity Bridge

## Purpose

This release extends the identity-bound memory API to first-party native clients without reusing the browser's opaque `HttpOnly` session cookie. Native apps authenticate with the identity provider as public OAuth clients and send short-lived JWT access tokens to the Core API.

## Trust boundaries

- Browser: OIDC Authorization Code + PKCE is completed by the Core Backend-for-Frontend. The browser receives only the Secure, HttpOnly session cookie.
- Native Android / Windows / Linux: Authorization Code + PKCE is completed by a native public client. Native apps do not contain a client secret.
- Core API: verifies RS256 signature, exact issuer, API audience, expiry / not-before, key ID, and the token's authorized native client ID. Each route also enforces required scopes.
- D1: maps the verified `issuer + subject` pair to the canonical memory-space ID. Clients never send a memory-space ID.
- Vectorize: remains a retrieval projection only and never grants identity or data access.

## Native OIDC registration

Create one or more **Native / Public** applications at the configured OIDC provider. Add the allowed client IDs to the Cloudflare Pages environment:

```text
AUTH_NATIVE_CLIENT_IDS=<android-client-id>,<windows-client-id>,<linux-client-id>
```

All native tokens must have `iss` exactly equal to `AUTH_ISSUER`, `aud` containing `AUTH_AUDIENCE`, `azp` or `client_id` matching one configured client ID, and a valid RS256 signature from `AUTH_JWKS_URL`.

## Authorization Code + PKCE

Native clients must:

1. Generate a cryptographically random `code_verifier` (43–128 URL-safe characters), `state` and OIDC `nonce`.
2. Derive `code_challenge = BASE64URL(SHA-256(code_verifier))`.
3. Open the provider authorization endpoint in the **system browser**, using `response_type=code`, `code_challenge_method=S256`, the native client ID, the configured API audience, and the scopes below.
4. Use a platform-verified callback: Android App Links / verified HTTPS link; Windows and Linux loopback redirect on an ephemeral localhost port where supported by the provider. Do not rely on an unverified custom URI scheme when a verified callback is available.
5. Validate `state` and the OIDC nonce, then exchange the code at the token endpoint with `code_verifier`. The token request contains no client secret.
6. Store any refresh token only in OS-protected storage and use the identity provider's refresh-token rotation / reuse-detection settings. Never put access or refresh tokens in logs, URLs, analytics, Git, or ordinary preferences.
7. Send only the short-lived access token to Core as `Authorization: Bearer <JWT>`.

Suggested platform storage:
- Android: Android Keystore-backed encrypted storage.
- Windows: Windows Credential Manager / DPAPI.
- Linux: Secret Service / libsecret when available; otherwise require an explicit secure-storage decision.

## Scopes

| Scope | Purpose |
| --- | --- |
| `cortana:chat:invoke` | Call the authenticated chat API from native clients |
| `cortana:memory:read` | Read current account memory and use it as chat context |
| `cortana:memory:write` | Create or update explicitly approved memory entries and spaces |
| `cortana:memory:delete` | Delete entries or the current account memory space |
| `cortana:memory:link` | Link a legacy browser memory capability to the signed-in identity |

Browser BFF sessions retain their server-side session semantics; they are not forced to carry these native scopes. Native bearer tokens must carry the endpoint's listed scope.

## Endpoint authorization

| Endpoint | Browser BFF | Native bearer |
| --- | --- | --- |
| `GET /api/v1/memory/spaces` | Session cookie | `cortana:memory:read` |
| `POST /api/v1/memory/spaces` | Session cookie + consent | `cortana:memory:write` + consent |
| `DELETE /api/v1/memory/spaces` | Session cookie | `cortana:memory:delete` |
| `GET /api/v1/memory/entries` | Session cookie | `cortana:memory:read` |
| `POST /api/v1/memory/entries` | Session cookie | `cortana:memory:write` |
| `PATCH /api/v1/memory/entries/{entryId}` | Session cookie | `cortana:memory:write` |
| `DELETE /api/v1/memory/entries/{entryId}` | Session cookie | `cortana:memory:delete` |
| `POST /api/v1/memory/link` | Session + legacy capability | `cortana:memory:link` + `X-Cortana-Memory-Capability` |

For native calls, `Origin` is not required. The server still verifies the bearer JWT, client allowlist and route scope before reading or mutating memory. Browser mutations continue to require exact same-origin `Origin`. A malformed or invalid bearer token fails authentication; Core does not silently fall back to a browser cookie when a JWT bearer is present.

## Rollout and limits

- Merge v0.13.0 first and apply migrations 0001–0003.
- Configure `AUTH_NATIVE_CLIENT_IDS` only after creating public OIDC clients and restricting their allowed callback URLs.
- Native clients should initially ship behind an explicit sign-in and memory opt-in control.
- The API does not expose a native refresh-token endpoint. The app obtains/renews its token directly with the configured OIDC provider using its public-client PKCE flow.
- This release adds the shared server-side API contract; separate Android, Windows and Linux client repositories still need platform-specific PKCE and secure-storage implementations.

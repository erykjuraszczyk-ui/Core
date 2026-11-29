# CORTANA Core API v1 — 0.12.0

## Release scope

This release introduces the first runtime slice of the versioned API contract:

- `GET /api/v1/health` — reports application version and integration readiness without exposing credentials.
- `POST /api/v1/chat` — streams the existing model response through the versioned boundary.
- The browser chat client uses `/api/v1/chat`.
- Legacy `/api/chat` and `/api/health` remain available during migration.

## Chat request contract

The v1 JSON body accepts only:

- `messages`
- `personality`
- `mood`

An optional existing memory capability is supplied as `Authorization: Bearer <64-character-hex-capability>`. It is translated server-side to the legacy memory service input. The old `memoryToken` JSON property is rejected by v1 so a capability is not placed in the request payload or persisted in client-side transcripts.

The route reuses the established chat handler rather than copying model-provider logic. Provider errors are normalized to the `ApiError` envelope from the OpenAPI contract. Successful streams remain `text/event-stream` and are not buffered or persisted by this adapter.

## Compatibility and explicit limits

- No production credentials are added.
- No chat transcript persistence is introduced.
- No new identity-to-memory ownership mapping is introduced.
- No cross-device memory sharing is enabled.
- Existing `/api/v1/memory/*` definitions in OpenAPI remain contract-first and are not claimed as deployed routes in this release.
- The existing `/api/chat`, `/api/memory`, and `/api/health` routes remain compatibility endpoints.

## Verification

The Vitest suite covers health readiness, secret non-disclosure, malformed capability rejection, rejection of the legacy JSON token field, v1 error normalization, and delegation to the existing memory authorization boundary.

CI must run `npm test`, `npm run typecheck`, and `npm run build` on this branch before merge.

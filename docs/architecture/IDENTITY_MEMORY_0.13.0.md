# CORTANA CORE v0.13.0 — Unified Memory & Identity Engine

## Goal

Bind an explicitly opted-in D1 memory space to the authenticated OIDC identity without exposing the legacy bearer capability to new browser sessions.

## Data ownership

- D1 `memory_spaces` and `memory_entries` remain canonical.
- `identity_memory_spaces` maps one `issuer + subject` pair to one memory-space ID.
- A unique constraint on `space_id` prevents the same space from being assigned to multiple identities.
- Vectorize stores only a rebuildable retrieval projection. Candidate IDs are resolved through D1 and scoped to the currently authorized space.
- Chat transcripts and raw microphone/camera data are not persisted.

## Linking existing memory

`POST /api/v1/memory/link` requires all of the following:

1. A valid Core BFF session cookie.
2. The existing 256-bit memory capability in the Authorization header.
3. A JSON body containing only `{"consent":true}`.
4. The memory space must not already belong to another identity.
5. The identity must not already point to a different memory space.

On successful link, Core binds the current OIDC `issuer + subject` to the existing space and rotates the stored capability hash. The old bearer token is therefore no longer accepted by the legacy memory route. There is no automatic merge of two spaces.

## New account memory

- `GET /api/v1/memory/spaces` reports whether the active identity has a memory space.
- `POST /api/v1/memory/spaces` creates one only after `consent: true`.
- New account memory does not return a bearer capability to browser JavaScript.
- `DELETE /api/v1/memory/spaces` removes the current space and all canonical entries; vector cleanup is best effort.

## Entry API

- `GET /api/v1/memory/entries` lists at most 100 entries for the active identity.
- `POST /api/v1/memory/entries` requires `Idempotency-Key`. A deterministic entry UUID is derived from the issuer, subject and key. Reusing the key with a different payload returns 409 instead of creating a duplicate.
- `PATCH /api/v1/memory/entries/{entryId}` updates only an entry owned by the active identity and requires an idempotency header. The update is a state-setting operation and can be safely replayed with the same payload.
- `DELETE /api/v1/memory/entries/{entryId}` deletes only from the active identity's space.

Every mutating route requires a same-origin request and a valid server-side session. The client cannot select a memory-space ID.

## Chat integration

The browser sends `useMemory: true` only while the user has explicitly enabled account memory. The v1 route resolves the active session, reads the server-owned identity mapping and passes the trusted space ID to the existing chat implementation. The client never supplies the space ID.

## Migration and deployment

Apply:

```bash
npx wrangler d1 execute YOUR_DATABASE_NAME --remote --file=migrations/0003_identity_memory_spaces.sql
```

The D1 database must already contain migrations 0001 and 0002. The v0.11.2 Auth0 BFF secrets and callback configuration must also be provisioned in Cloudflare Pages.

## Not included in v0.13.0

- Native Android Authorization Code + PKCE client and Android Keystore integration.
- Windows/Linux native client adapters.
- Memory revision history and conflict resolution UI.
- Automatic transcript ingestion or memory extraction.
- Autonomous memory mutation.
- Production D1 migration execution or Cloudflare deployment.

The new browser BFF flow provides account-bound access on browsers where the same Core identity provider and session can be used. It does not by itself complete native mobile authentication.

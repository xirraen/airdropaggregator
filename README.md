# Airdrop Aggregator

A multi-vertical opportunity listing platform. This repository separates the public `web` Worker from the asynchronous `jobs` Worker and shares Zod contracts through `@pkg/shared`.

## Current route task

The web Worker includes a read-only, filtered, cached `GET /api/opportunities` route:

- Zod validation and default `limit=20` / `status=verified`.
- Atomic 30 requests per 60 seconds rate limit using Upstash Redis.
- Cache-first reads (`feed:{page}:{filters_hash}`, 300-second TTL).
- Parameterized Neon HTTP SQL with keyset pagination (`limit + 1`).
- Standard response envelope, request IDs, cache headers, and audit logger interface.

## Development

```bash
corepack enable
pnpm install
pnpm vitest run
pnpm typecheck
pnpm dev:web
```

Set local secrets for `DATABASE_URL`, `UPSTASH_REDIS_URL`, and `UPSTASH_REDIS_TOKEN` before running the Worker against real services. The route's audit path expects an injected `AUDIT_LOG_PUBLISHER` adapter; this task defines only its interface, not the QStash implementation.

## Database

Run migrations in order on a disposable Neon branch first:

1. `migrations/0001_initial_schema.sql`
2. `migrations/0002_opportunity_list_read_model.sql`

Do not run migrations against production as part of this route task.

## Contracts

- Existing root contract: `packages/shared/schemas.ts`
- Route package contract: `packages/shared/src/schemas.ts`
- OpenAPI: `docs/openapi.yaml`
- Route prompt: `docs/prompts/01-implement-opportunities-get.md`

`make-zip.sh` creates a source ZIP and excludes local secrets, `.git`, Wrangler caches, and `node_modules`.

# Airdrop Aggregator

Architecture-first repository for a multi-vertical opportunity listing platform.

## Current state

The repository currently contains an architecture baseline and implementation contracts under review. Runtime Workers, database migration execution, integrations, and production deployment are not yet implemented by this specification PR.

## System boundaries

- **web Worker** — public API, static assets, read-only Neon access, Redis cache/rate limits, QStash publishing.
- **jobs Worker** — QStash consumers, scheduled jobs, all Neon business writes, ingestion, AI extraction, and Notion synchronization.
- **Neon** — canonical transactional data.
- **Upstash Redis** — cache, atomic rate limits, short-lived leases/budgets, Notion cursor.
- **QStash** — asynchronous job delivery and retry.
- **Notion** — bounded human review surface, not public data storage.

## Architecture and contracts

- [Architecture baseline](ARCHITECTURE.md)
- [OpenAPI 3.1 contract](docs/openapi.yaml)
- [Shared Zod contracts](packages/shared/schemas.ts)
- [Initial PostgreSQL migration](migrations/0001_initial_schema.sql)
- [Agent implementation backlog](docs/agent-backlog.md)

## Implementation rules

1. Keep web and jobs Workers isolated; share contracts only through `@pkg/shared`.
2. Public reads follow rate-limit → cache → Neon → cache.
3. User-facing writes publish to QStash and return HTTP 202; the web Worker never writes business rows to Neon.
4. Jobs validate QStash signatures and idempotency before effects.
5. Never run a migration against production as part of an implementation PR.
6. Keep secrets out of git and static assets.

# Architecture baseline

**Status:** proposed baseline for implementation PRs. This document does not authorize a production migration or deployment.

## 1. Runtime and ownership

| Component | Sole responsibility | Must not do |
|---|---|---|
| apps/web Worker (web) | Public HTTP API, static delivery, read-only Neon queries, cache/rate-limit checks, publish user writes to QStash | Write business rows to Neon, run scraping/AI, call Notion |
| apps/jobs Worker (jobs) | QStash consumers, scheduled handlers, ingestion, extraction, state transitions, notifications, Notion review sync, all Neon writes | Serve public listing UI/API, import web modules |
| Neon Postgres | Canonical transactional records | Act as a cache, queue, or admin UI |
| Upstash Redis | Read cache, atomic rate limits, short-lived locks, QStash publish budget, Notion sync cursor | Become the source of truth |
| Upstash QStash | Durable asynchronous delivery and retries for user-triggered writes/jobs | Be used for one-minute cron ticks when a Cloudflare Cron Trigger can invoke jobs directly |
| Notion | Human review surface; status edits are sent back to Neon through jobs | Serve public feed data or become the canonical opportunity store |
| R2 | Immutable raw HTML objects | Hold canonical opportunity records |
| Workers AI | Structured extraction using @cf/cloudflare/clairic | Make final trust/safety decisions without deterministic validation |

Cross-worker imports are limited to @pkg/shared. No Prisma, node-postgres, axios, long-lived database connections, or direct service-to-service database sharing.

## 2. Request invariants

### Public GET

Execution order is mandatory:

1. Generate request_id = crypto.randomUUID().
2. Resolve client IP from Cloudflare's CF-Connecting-IP header; do not trust arbitrary X-Forwarded-For.
3. Apply an atomic Redis rate limit: ratelimit:{ip}:{route}, 30 requests per 60 seconds.
4. Try Redis cache.
5. On cache miss, execute parameterized, read-only Neon SQL using the HTTP driver.
6. Populate Redis cache and return the standard envelope.

Cache policy:

- Feed: feed:{page}:{filters_hash}, TTL 300 seconds. The page component is the canonical cursor/page token, not a client-controlled arbitrary string.
- Detail: opp:{id}, TTL 600 seconds.
- Rate limit: ratelimit:{ip}:{route}, TTL 60 seconds.

Rate-limit increments must be atomic (Redis Lua or an equivalent atomic primitive). Separate INCR and EXPIRE requests are not sufficient under concurrency. Filter hashes must be generated from normalized, sorted filter values.

The 50 ms budget is Worker CPU time, not total wall-clock time waiting for Redis or Neon. meta.took_ms is elapsed request time; CPU budget is measured separately in Worker telemetry. Do not claim the 50 ms target is met based only on took_ms.

### Public writes

Every user-facing write follows:

validate with shared Zod schema → rate limit → publish QStash message → return 202.

The response contains job_id (the QStash message ID). The web Worker does not insert or update business rows in Neon. Every job payload includes idempotency_key; use the request's Idempotency-Key when supplied and derive stable keys for scheduled/source jobs.

A required job extension is submission.create: the listed job types do not currently include a consumer for the public submission endpoint. It is added to the baseline contract so submissions can be persisted asynchronously.

### Internal jobs

The jobs Worker owns POST /internal/jobs. Verify the raw request body and signature with @upstash/qstash Receiver before parsing or dispatching. Invalid signatures are rejected. Successfully accepted or already-completed duplicate messages return 200; transient failures return 5xx so QStash can retry. Keep the handler bounded and respond within five seconds; long work is split into bounded batches.

The web Worker must not expose or proxy this consumer route.

### Admin authentication

Cloudflare Access protects /admin/* and /api/admin/*. The Worker independently verifies Cf-Access-Jwt-Assertion using jose, the Access JWKS endpoint under CF_ACCESS_TEAM_DOMAIN, the expected issuer, and a configured CF_ACCESS_AUD. The audience binding is mandatory; issuer-only verification is insufficient. Deny by default if the JWT, audience, or configuration is missing.

## 3. Data ownership and status model

Neon is authoritative for opportunity content, source metadata, eligibility, estimates, deadlines, risk score, AI confidence, and identifiers.

Allowed opportunity statuses:

- pending: ingested and awaiting extraction/validation.
- needs_review: missing, uncertain, conflicting, or low-confidence information; human review required.
- verified: passed deterministic validation and the configured confidence threshold.
- rejected: rejected by the human review process.
- expired: deadline passed.

Public listing returns only verified rows that are not soft-deleted and whose deadline is absent or in the future. risk_score is distinct from AI confidence: it is an integer from 0 to 100, while confidence is a decimal from 0 to 1. Confidence below 0.7 forces needs_review; confidence alone must never override failed source/eligibility checks.

The jobs Worker is the only Neon writer and the only component that transitions opportunity status. Notion is the authority for human status edits only; Neon remains authoritative for all other data fields.

## 4. Idempotency, transactions, and audit

Before every job write:

1. Query audit_log for the same (job_type, idempotency_key) created within the last 24 hours. If found, acknowledge as duplicate and do not repeat effects.
2. Atomically claim a job_receipts lease keyed by (job_type, idempotency_key). The unique key plus lease prevents concurrent duplicate workers. A live lease is retryable after its expiry; a completed receipt is not re-run until its 24-hour expiry.
3. Perform Neon business changes, append the audit record, and mark the receipt complete in one Neon transaction.
4. Use deterministic upserts and external idempotency controls for effects outside Neon.

A check-then-write against audit_log alone is race-prone. Redis may additionally reduce duplicate work, but it is not the correctness boundary.

All errors get a structured console log with request_id. The web Worker may not synchronously write audit_log; it emits a bounded asynchronous audit event for the jobs Worker. If delivery cannot be guaranteed, retain the structured platform log and surface the audit-delivery failure. Never block a public response on a Neon audit write.

## 5. Jobs and free-tier budget

Job contracts:

- ingest.source: fetch one bounded source batch, normalize, deduplicate, upsert pending.
- extract.ai: one bounded extraction request per opportunity; Clairic confidence below 0.7 routes to needs_review.
- submission.create: persist one validated user submission from QStash.
- review.sync: create a Notion review page on the first needs_review transition and pull administrator status changes to Neon.
- notify.fanout: process a bounded recipient batch with provider-level idempotency.
- expire.sweep: transition bounded batches in active statuses (pending, needs_review, verified) with past deadlines to expired; rejected remains rejected.
- audit.error: append a bounded group of web/API error events to audit_log.

Use Cloudflare Cron Triggers on the jobs Worker for the one-minute notification tick, ten-minute review sync, and hourly expiry sweep. Scheduled handlers call bounded local job functions; they do not publish a QStash message for every tick. This preserves the required cadence without spending 1,440 QStash messages/day for the one-minute schedule.

QStash's stated 1,000-message/day free cap is a hard budget. User writes, ingestion, extraction, retries, and audit batches must share a Redis atomic daily budget. Reserve capacity for retries and reject/defer new non-critical work before publishing when the budget is exhausted. Batch work rather than publishing one message per recipient or scraped record. Track actual message count daily. Any change to schedule or batching must include a quota calculation.

External source calls are sequential and separated by at least 100 ms per job. Notion calls are stricter: one call at a time with at least 340 ms between calls (maximum 3 requests/second), bounded batches, 429 exponential backoff (maximum five retries), 5xx retry with jitter, and permanent handling of non-retryable 4xx.

## 6. Notion boundary and capacity warning

Use a Personal Access Token only; never OAuth. Use https://api.notion.com/v1 and Notion-Version: 2022-06-28 as the initial API contract, subject to compatibility tests against the actual workspace/database.

A Notion page is created only when an opportunity first transitions to needs_review. Populate title, category, status, source URL, deadline, estimated value, and risk score on creation. On pull, read only the Status property. Store notion_page_id on the Neon opportunity row and last_synced_at in Redis. Public routes never query Notion.

The claim that a PAT bypasses Notion's Free-plan block cap is not supported. Notion's current official help page says API-created content counts toward the limit and a Free workspace is capped at 5,000 blocks for one person or 1,000 for two or more; deleting blocks does not restore quota. Treat Notion as a bounded review queue, monitor block usage, and do not assume an unbounded one-page-per-opportunity sync is viable on Free. A paid plan or another review UI is required before the queue approaches the cap.

Notion writes only on the first needs_review transition as specified. Consequently, the Notion copy of data fields is a creation-time snapshot, not a continuously mirrored record. This resolves the conflict between “write only on transition” and “Neon wins on data fields”; any requirement for ongoing field mirroring needs a separate human-approved change.

## 7. Security and ingestion controls

- Never store credentials, PATs, or API tokens in source/config JSON, logs, client bundles, or Notion properties.
- Secrets are Worker secrets/bindings; local examples use placeholders.
- Fetchers allow only configured source hosts, validate every redirect, block loopback/private/link-local destinations, enforce response-size/content-type/time limits, and never fetch arbitrary user-submitted URLs as trusted sources.
- Store scraped HTML in R2 at raw/{source}/{sha256}.html; normalize source identifiers before building paths.
- Parameterize all SQL. Never concatenate user values into SQL strings.
- Redact tokens, authorization headers, IPs where not needed, and raw personal data from logs.
- Public response payloads omit source internals, R2 paths, audit metadata, and submitter identifiers.

## 8. Capacity controls

- Cloudflare Workers request budget: alert at 70% and 85% of the stated 100,000 requests/day; apply per-route limits before the hard cap.
- Neon: keep raw HTML and large source payloads in R2, not Postgres. Monitor database size against the 1 GB/project cap; index only measured query paths.
- Redis: enforce TTLs on cache/rate-limit/budget keys, bound cached response size, and monitor the 250 MB cap. The Notion cursor and active lease keys are small, bounded keys.
- QStash: share the 1,000 messages/day budget across user writes, ingestion, extraction, retries, and batched audit events. Alert before the reserve is consumed.
- Notion: enforce the 3 requests/second ceiling and the workspace block budget described below.
- Define retention and archival policies for submissions and audit records before production; do not silently purge operational/audit data to satisfy a storage cap.

## 9. Frontend delivery

Static assets are served by the web Worker. Use semantic HTML, keyboard-operable filters, WCAG AA contrast, progressive enhancement, responsive layouts, lazy images, and prefers-color-scheme. Client requests are same-origin /api/*; never embed secrets. Keep JavaScript below 40 KB gzip and target LCP below 1.5 seconds on 3G.

The requested Tailwind CDN delivery must be measured against that LCP/bundle budget. If the CDN runtime prevents the target, the performance requirement wins and Tailwind must be compiled to static CSS; this is a release decision, not permission to add a frontend framework.

Clairic is currently marked preview in Cloudflare's model documentation. Keep model invocation behind a replaceable adapter, validate all typed outputs with shared Zod, and retain the needs_review fallback for null or uncertain values. Reference: https://developers.cloudflare.com/workers-ai/models/clairic/.

Official capacity reference for Notion: https://www.notion.com/help/understanding-block-usage.

## 10. Cross-service flows

### Public read

~~~mermaid
sequenceDiagram
  participant U as Browser
  participant W as web Worker
  participant R as Upstash Redis
  participant N as Neon
  U->>W: GET /api/opportunities
  W->>R: Atomic rate-limit check
  W->>R: GET feed cache
  alt cache hit
    R-->>W: Cached response
  else cache miss
    W->>N: Parameterized read-only SELECT
    N-->>W: Opportunity page
    W->>R: SET cache (TTL 300s)
  end
  W-->>U: Standard envelope
~~~

### Asynchronous submission

~~~mermaid
sequenceDiagram
  participant U as Browser
  participant W as web Worker
  participant Q as QStash
  participant J as jobs Worker
  participant N as Neon
  U->>W: POST /api/submissions + Idempotency-Key
  W->>W: Zod validation + rate limit
  W->>Q: Publish submission.create
  Q-->>W: message_id
  W-->>U: 202 Accepted + job_id
  Q->>J: POST /internal/jobs
  J->>J: Verify signature + audit lookup + lease claim
  J->>N: Transaction: insert submission + audit + receipt
  J-->>Q: 200 acknowledgement
~~~

### Review synchronization

~~~mermaid
sequenceDiagram
  participant C as Cloudflare Cron
  participant J as jobs Worker
  participant N as Neon
  participant R as Upstash Redis
  participant P as Notion API
  C->>J: review.sync every 10 minutes
  J->>N: Read bounded needs_review rows without notion_page_id
  J->>P: Create page (>=340ms spacing)
  P-->>J: notion_page_id
  J->>N: Persist page mapping
  J->>R: Read last_synced_at cursor
  J->>P: Query pages edited since cursor
  P-->>J: Page status changes
  J->>N: Apply only status changes + audit
  J->>R: Advance last_synced_at
~~~

## 11. Open architecture decisions

1. Admin bulk approve/reject: the requested /admin bulk actions conflict with the rule that human status edits occur in Notion and Notion wins status. Baseline admin API is read-only. Human decision required before adding a status-write endpoint.
2. Notion data-field mirroring: one-time page creation is compatible with the “write only on needs_review transition” rule; continuous mirroring is not. Baseline uses a creation-time snapshot.
3. Free Notion plan: API-created blocks count toward the 5,000/1,000 Free-plan cap. Confirm a paid plan or cap the review queue before implementation.
4. QStash cap: all message-producing flows must share a daily budget; no per-minute QStash cron fanout.
5. Audit delivery under QStash exhaustion: structured Cloudflare logs are the fallback; durable Neon audit cannot be promised when both QStash delivery and Neon are unavailable.

## 12. Release gates

- [ ] Both Workers have separate entrypoints, configs, bindings, and deploy targets.
- [ ] No cross-worker imports outside @pkg/shared.
- [ ] No Neon business writes from apps/web.
- [ ] All public GETs use rate-limit → cache → Neon → cache.
- [ ] All user-facing write routes return 202 after QStash publish.
- [ ] All jobs validate QStash signatures and idempotency before effects.
- [ ] All SQL is parameterized; all new files have >=80% test coverage.
- [ ] QStash budget, retry reserve, and Notion capacity are monitored.
- [ ] WCAG AA, LCP, JS bundle, and CPU budgets are measured.
- [ ] Migration reviewed and tested on disposable Neon branch before any production execution.

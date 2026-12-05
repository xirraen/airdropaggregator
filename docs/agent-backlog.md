# Implementation backlog — architecture foundation

This is an implementation-ready breakdown, not a claim that any route, job, migration, or deployment already exists. Each task should be delivered as a focused PR and reviewed against ARCHITECTURE.md and docs/openapi.yaml.

## PR 0 — repository and shared contract

### [infra] Establish workspace and Worker boundaries
**Scope:** workspace/package manager, TypeScript ESM, separate apps/web and apps/jobs entrypoints, shared package aliases, Wrangler configs, environment bindings.

**Acceptance**
- web and jobs have separate Worker entrypoints/configs and deploy targets.
- Cross-worker imports are forbidden; only @pkg/shared is shared.
- No Prisma, node-postgres, axios, long-lived database connections, or client-side secrets.
- Bindings are validated at startup; missing secrets fail closed.
- Tests verify Worker route ownership and prevent secret values in built static assets.

**Test hints:** Vitest; inspect build output for secret sentinel strings; static dependency-boundary test.

### [db] Add initial schema migration
**Scope:** migrations/0001_initial_schema.sql.

**Acceptance**
- Tables and indexes match the migration contract.
- Apply/rollback strategy is documented; no destructive down migration is required for this first schema.
- Run on a disposable Neon branch and compare schema catalog against expected constraints/indexes.
- Verify updated_at triggers and append-only audit behavior.
- Never run against production as part of this PR.

**Test hints:** disposable Neon branch; SQL assertions for constraints, unique keys, soft-delete filtering, and trigger updates.

### [infra] Configure service bindings and quota guard
**Scope:** Wrangler bindings for Neon HTTP, Redis, QStash, R2, Workers AI, Cloudflare Access; secrets supplied outside git.

**Acceptance**
- Separate web/jobs bindings prevent accidental coupling.
- QStash daily budget is atomic, shared across publishing paths, and reserves retry capacity.
- Cloudflare Cron Triggers schedule notification (1m), review sync (10m), and expiry (1h) without publishing a QStash message for each tick.
- R2 bucket path format is raw/{source}/{sha256}.html.
- No credentials appear in repository files or static bundles.

**Test hints:** mocked binding tests; atomic Redis quota race test; configuration contract test.

## PR 1 — public API and asynchronous submissions

### [web] Implement GET /api/opportunities
**Scope:** shared Zod query schema, handler, atomic rate limit, cache-first feed query, parameterized Neon SELECT, cache population.

**Acceptance**
- Follows rate-limit → cache → Neon → cache order.
- Cache key is normalized and uses feed:{page}:{filters_hash}, TTL 300 seconds.
- Only verified and non-deleted records with non-past deadlines are returned.
- Cursor is opaque, bounded, and stable; limit is 1–50.
- Standard envelope includes request_id/cached/took_ms.
- CPU stays within 50 ms under the agreed fixture and route test excludes network wait from CPU measurement.

**Test hints:** Vitest + MSW for fetch mocking; cache hit/miss; rate-limit boundary; filter normalization; SQL parameter binding; malformed cursor.

### [web] Implement GET /api/opportunities/{id}
**Scope:** shared Zod UUID validation, rate limit, opp:{id} cache TTL 600 seconds, parameterized read-only query.

**Acceptance**
- Cache-first and standard envelope.
- Soft-deleted, non-verified, or missing rows return 404.
- No write query is issued by web Worker.

**Test hints:** hit/miss, 404, invalid UUID, cache TTL, query parameter assertions.

### [web] Implement POST /api/submissions
**Scope:** validate SubmissionInputSchema, validate Idempotency-Key, apply rate limit, publish submission.create to QStash.

**Acceptance**
- Returns 202 with job_id only after successful publish.
- No Neon business write is made by web Worker.
- Reusing a key with a different request fingerprint returns 409.
- QStash failure or exhausted daily budget returns 503 with Retry-After where applicable.
- The message includes idempotency_key, request_id, issued_at, submission body, and request_fingerprint.

**Test hints:** MSW mock for QStash; 202, publish failure, reused key, Zod rejection, queue-budget exhausted.

### [jobs] Implement submission.create
**Scope:** QStash signature, shared discriminated-union validation, idempotency lookup/lease, insert submission, append audit.

**Acceptance**
- Duplicate completed event is acknowledged without re-inserting.
- Concurrent duplicate event cannot create two rows.
- Business row, audit event, and completed receipt commit atomically.
- Failure leaves a retryable lease after expiry and returns 5xx while transient.
- Handler stays under five seconds.

**Test hints:** success, duplicate, concurrent duplicate, transaction rollback, expired lease takeover, invalid signature.

## PR 2 — ingestion and AI extraction

### [jobs] Implement ingest.source
**Scope:** configured API/RSS/scrape adapters, source allow-list, 100 ms upstream spacing, bounded response size/time, SHA-256, R2 raw HTML, normalization and dedupe.

**Acceptance**
- No arbitrary URL fetching; redirects are revalidated and private/loopback targets are blocked.
- Raw HTML stored under raw/{source}/{sha256}.html.
- Neon writes only occur after idempotency claim and are parameterized.
- Upsert is stable by source external ID/dedupe key.
- The job records source and audit outcomes.

**Test hints:** MSW upstream fixtures, duplicate source items, redirects to private IP, non-HTML content, timeout, oversized response, R2 failure.

### [jobs] Implement extract.ai
**Scope:** Clairic extraction, typed field schema, confidence and deterministic source validation.

**Acceptance**
- Calls @cf/cloudflare/clairic only for eligible pending rows.
- Confidence below 0.7 routes to needs_review.
- Model output is validated against shared Zod before any write.
- Model failure does not erase existing validated fields.
- No AI-derived field is trusted as an executable URL or instruction.

**Test hints:** confidence 0.69/0.70, null output, malformed shape, model timeout, existing data preservation.

### [jobs] Implement expire.sweep
**Scope:** scheduled bounded batches; transition pending, needs_review, and verified opportunities whose deadline is past to expired; rejected remains rejected.

**Acceptance**
- Hourly Cloudflare Cron Trigger, not hourly QStash publish.
- Idempotent and uses indexed deadline/status predicate.
- Does not soft-delete records.
- Each transition is audited.

**Test hints:** boundary at now, already-expired row, null deadline, repeated sweep.

## PR 3 — Notion review and administration

### [admin] Create Notion review database contract
**Scope:** database property validation and operator runbook; PAT-only integration, no OAuth.

**Acceptance**
- Properties: Title, Category, Status, SourceURL, Deadline, EstValue, RiskScore.
- Only first transition to needs_review creates a page.
- Notion page mapping persists in Neon; cursor last_synced_at persists in Redis.
- Reads pull only Status; Neon data fields are never overwritten from Notion.
- API pacing is at least 340 ms between calls; 429/5xx/permanent 4xx follow documented retry policy.
- Operator checks block quota and has an explicit stop threshold; no PAT cap-bypass assumption.

**Test hints:** mocked Notion API; create page, status-only pull, 429 with five retries, 400 no retry, 5xx jitter, missing property, missing PAT.

### [jobs] Implement review.sync
**Scope:** scheduled every 10 minutes; query only pages changed since Redis cursor; update Neon status only.

**Acceptance**
- No public route polls Notion.
- Database query for changed Neon rows is batched; no per-row read API calls to Notion.
- Only Status is consumed from Notion.
- Cursor advances only after all pages in the batch are processed successfully.
- Page creation only occurs on first needs_review transition.

**Test hints:** unchanged page, changed Status, changed title only, retry, pagination, cursor rollback on failure.

### [web] Implement Access-protected admin read route
**Scope:** GET /api/admin/opportunities and static /admin shell.

**Acceptance**
- Access JWT is verified with jose, JWKS, issuer, team domain, and expected audience.
- Backend independently denies invalid/missing token.
- Route is read-only in this baseline.
- Admin data is not exposed through public feed cache keys.

**Test hints:** valid token, wrong audience, expired token, wrong issuer, missing binding, no cache leakage.

### [human decision] Resolve admin status actions
Bulk approve/reject in the web admin UI conflicts with the rule that status edits occur in Notion and Notion wins the status field. Do not implement a bulk status write route until this decision is resolved. Baseline /admin is read-only and links operators to the Notion review database.

## PR 4 — notifications and frontend

### [db] Define subscriber consent and delivery storage
**Scope:** notification subscriptions, verification state, category/region preferences, consent timestamp, unsubscribe token hash, and delivery idempotency records. No raw webhook/email secret is stored in plain text.

**Acceptance**
- Explicit opt-in and unsubscribe are represented in the data model.
- Subscriber contact data has a documented retention and deletion policy.
- Delivery idempotency prevents duplicate messages across retries.
- Preferences can be queried in bounded indexed batches.
- PII access is restricted to the jobs Worker.

**Test hints:** consent required, unsubscribe, revoked destination, duplicate delivery, token-hash verification, soft-delete behavior.

### [jobs] Implement notify.fanout
**Scope:** one-minute Cloudflare Cron Trigger, bounded batch processing, email/webhook adapter contract.

**Acceptance**
- Cron invocation does not publish one QStash message per minute.
- Batch size and per-provider send rate are bounded.
- Subscriber delivery is idempotent; failed recipients do not block successful recipients.
- Daily provider/QStash budgets and backpressure are documented.

**Test hints:** MSW provider mocks, duplicate recipient, partial provider failure, empty batch, retry-safe send key.

### [web] Build progressive-enhancement frontend
**Scope:** /, /opportunity/:id, /submit, /admin; vanilla TypeScript and semantic HTML.

**Acceptance**
- Core listing works without JavaScript.
- Search and filters are keyboard navigable; visible focus; WCAG AA contrast.
- Tracks are localStorage-only and do not imply server-side account state.
- Submission validation errors map to shared Zod/API error codes.
- JS bundle <40 KB gzip and LCP <1.5 s on 3G are measured, not assumed.
- Images use lazy loading; dark mode uses prefers-color-scheme.

**Test hints:** Playwright keyboard-only flow, no-JS listing, screen-reader labels, Lighthouse/WebPageTest 3G profile, bundle-size assertion.

## PR review gates — [qa]

For every PR, report PASS/FAIL with file:line evidence:

1. No imports from apps/web to apps/jobs or vice versa.
2. Public POST returns 202 unless OpenAPI marks it synchronous.
3. GET lists are cache-first after rate limiting.
4. Every route input uses shared Zod; no any in shared contracts.
5. QStash signature is verified on every internal jobs route.
6. Audit lookup and atomic receipt lease precede job writes.
7. Neon SQL is parameterized; no string-concatenated user input.
8. New scheduled tasks have daily quota calculations and are batched.
9. New files have at least 80% test coverage; network fetches are mocked with MSW.
10. No production migration, deployment, or secret change is bundled into a feature PR.

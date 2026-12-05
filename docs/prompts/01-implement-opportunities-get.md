# Agent Task — Implement `GET /api/opportunities`

## Scope
Implement the read-only public list route in `apps/web/`. Use the frozen OpenAPI and shared Zod contract. Do not modify `packages/shared/schemas.ts` or `docs/openapi.yaml`.

## Required route

- `apps/web/src/routes/public/opportunities-list.ts` exports `handleListOpportunities(req, env)`.
- `apps/web/src/index.ts` registers `router.get('/api/opportunities', handleListOpportunities)`.
- Validate all query input with `OpportunityFilterSchema` from `@pkg/shared/schemas`.
- Omitted `limit` defaults to 20; `limit=0` and `min_value > max_value` return 400.
- Omitted `status` defaults to `verified`; the parameterized Neon query must use the `verification_status` column.
- Read path order: validate, rate limit, cache, Neon on cache miss, then populate cache.
- Cache key shape: `feed:{page}:{filters_hash}`; TTL 300 seconds.
- Rate limit key: `ratelimit:{ip}:/api/opportunities`; 30 requests per 60 seconds, atomic counter.
- Pagination fetches `limit + 1`, returns at most `limit`, and creates an opaque keyset cursor for the next request.
- 200 responses include `Cache-Control: public, max-age=60, stale-while-revalidate=300`, `X-Cache`, and `X-Request-Id`.
- Response envelope is `{ data, meta: { request_id, cached, took_ms }, error? }`.

## Hard rules

- Raw SQL only through `@neondatabase/serverless` HTTP driver; no ORM.
- Use parameterized tagged-template SQL. Never concatenate request values into SQL text.
- No write statements in the route.
- No `any` in shared types; types must be inferred from Zod.
- No `console.log`; use `logger.ts` and the fire-and-forget `AuditLogPublisher` interface.
- Every error response sends an audit event carrying the same `request_id` as the response.
- Cache errors may bypass caching and serve from Neon; rate-limit failure fails closed.
- Worker CPU target is at most 50 ms on cache miss for a page of up to 20 rows. `meta.took_ms` is elapsed time and is not a CPU metric.

## Tests

Use Vitest and MSW. The route has no direct outbound fetch; start MSW with no handlers and `onUnhandledRequest: 'error'`. Mock `db.ts` and `cache.ts` with `vi.mock`.

1. **Validation:** missing `limit` passes 20 to DB; `limit=0` returns 400; `min_value > max_value` returns 400.
2. **Cache hit:** second identical request returns `meta.cached=true` and `X-Cache: HIT`; DB called only once.
3. **Cache miss + pagination:** DB returns `limit+1`; response has exactly `limit` items and non-null cursor; decode cursor and submit it to fetch the next page.
4. **Rate limit:** request 31 within a 60-second window returns 429 with `Retry-After`.
5. **Default status filter:** omitted status passes `verified` to the SQL query layer, whose SQL predicate is `verification_status = $n` with `verified` as the bound parameter.
6. Verify every error response and its audit event share the same request ID.

## Definition of done

- [ ] Required route export and router registration exist.
- [ ] All route tests pass with `pnpm vitest run`.
- [ ] `wrangler dev` can serve a configured local Worker; two `curl -i` requests show MISS then HIT.
- [ ] Strict TypeScript typecheck passes.
- [ ] Existing `packages/shared/schemas.ts` and `docs/openapi.yaml` are unchanged in this route diff.
- [ ] No production migration or deployment is performed by this task.

## Required completion report

1. File tree diff (only added/changed files).
2. Full contents of changed files.
3. Actual `pnpm vitest run` output.
4. Actual cold and warm `curl -i` transcripts.
5. One paragraph identifying any invariant that could not be verified or had to be bent.

-- 0001_initial_schema.sql
-- Fresh-project baseline only. Review and test on a disposable Neon branch first.
-- No production data is touched by this file; do not execute it against production
-- until an explicit deployment approval and schema-drift check are complete.

BEGIN;

CREATE TABLE opportunity_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_key text NOT NULL UNIQUE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  source_type text NOT NULL CHECK (source_type IN ('api', 'rss', 'scrape', 'manual')),
  source_url text NOT NULL,
  is_enabled boolean NOT NULL DEFAULT true,
  min_request_interval_ms integer NOT NULL DEFAULT 100 CHECK (min_request_interval_ms >= 100),
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_ingested_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE opportunities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id uuid REFERENCES opportunity_sources(id) ON DELETE RESTRICT,
  source_external_id text,
  dedupe_key char(64) NOT NULL UNIQUE,
  title varchar(240) NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 240),
  category varchar(64) NOT NULL CHECK (length(trim(category)) BETWEEN 1 AND 64),
  description text,
  source_url text NOT NULL,
  value_type text NOT NULL CHECK (value_type IN ('token', 'cash', 'points', 'nft', 'other', 'unknown')),
  estimated_value numeric(20, 6) CHECK (estimated_value IS NULL OR estimated_value >= 0),
  value_currency varchar(12),
  effort_score smallint CHECK (effort_score IS NULL OR effort_score BETWEEN 1 AND 5),
  risk_score smallint CHECK (risk_score IS NULL OR risk_score BETWEEN 0 AND 100),
  ai_confidence numeric(4, 3) CHECK (ai_confidence IS NULL OR ai_confidence BETWEEN 0 AND 1),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'needs_review', 'verified', 'rejected', 'expired')),
  deadline timestamptz,
  region_codes text[] NOT NULL DEFAULT ARRAY[]::text[],
  eligibility jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(eligibility) = 'array'),
  raw_r2_path text,
  content_hash char(64),
  notion_page_id text,
  source_fetched_at timestamptz,
  verified_at timestamptz,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT opportunities_source_external_id_unique UNIQUE (source_id, source_external_id)
);

CREATE TABLE submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id text NOT NULL UNIQUE,
  idempotency_key varchar(128) NOT NULL UNIQUE,
  request_id uuid NOT NULL,
  title varchar(240) NOT NULL,
  category varchar(64) NOT NULL,
  description text,
  source_url text NOT NULL,
  value_type text NOT NULL CHECK (value_type IN ('token', 'cash', 'points', 'nft', 'other', 'unknown')),
  estimated_value numeric(20, 6) CHECK (estimated_value IS NULL OR estimated_value >= 0),
  value_currency varchar(12),
  deadline timestamptz,
  region_codes text[] NOT NULL DEFAULT ARRAY[]::text[],
  eligibility jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(eligibility) = 'array'),
  submitter_ref_hash char(64),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'accepted', 'rejected', 'failed')),
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE job_receipts (
  job_type varchar(64) NOT NULL,
  idempotency_key varchar(128) NOT NULL,
  qstash_message_id text,
  state text NOT NULL CHECK (state IN ('processing', 'completed')),
  lease_expires_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_type, idempotency_key)
);

CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id uuid,
  service varchar(32) NOT NULL,
  severity text NOT NULL CHECK (severity IN ('debug', 'info', 'warn', 'error', 'critical')),
  event_name varchar(100) NOT NULL,
  job_type varchar(64),
  idempotency_key varchar(128),
  entity_type varchar(64),
  entity_id text,
  error_code varchar(80),
  message text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX opportunities_public_feed_idx
  ON opportunities (status, deadline, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX opportunities_category_idx
  ON opportunities (category, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX opportunities_value_type_idx
  ON opportunities (value_type, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX opportunities_region_codes_gin_idx
  ON opportunities USING gin (region_codes)
  WHERE deleted_at IS NULL;

CREATE INDEX opportunities_needs_review_idx
  ON opportunities (created_at ASC)
  WHERE status = 'needs_review' AND deleted_at IS NULL;

CREATE INDEX opportunities_expiry_sweep_idx
  ON opportunities (deadline ASC)
  WHERE status IN ('pending', 'needs_review', 'verified') AND deleted_at IS NULL AND deadline IS NOT NULL;

CREATE UNIQUE INDEX opportunities_notion_page_id_unique
  ON opportunities (notion_page_id)
  WHERE notion_page_id IS NOT NULL;

CREATE INDEX submissions_review_queue_idx
  ON submissions (status, created_at ASC)
  WHERE deleted_at IS NULL;

CREATE INDEX job_receipts_expiry_idx
  ON job_receipts (expires_at);

CREATE INDEX audit_log_idempotency_recent_idx
  ON audit_log (job_type, idempotency_key, created_at DESC)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX audit_log_request_id_idx
  ON audit_log (request_id, created_at DESC)
  WHERE request_id IS NOT NULL;

CREATE FUNCTION set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER opportunity_sources_set_updated_at
  BEFORE UPDATE ON opportunity_sources
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER opportunities_set_updated_at
  BEFORE UPDATE ON opportunities
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER submissions_set_updated_at
  BEFORE UPDATE ON submissions
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER job_receipts_set_updated_at
  BEFORE UPDATE ON job_receipts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- audit_log is append-only. updated_at is populated on insert and is never changed.
COMMENT ON TABLE audit_log IS 'Append-only audit events; do not update or delete rows in normal operation.';
COMMENT ON TABLE job_receipts IS 'Atomic job idempotency leases; audit_log remains the 24-hour completed-job lookup.';
COMMENT ON COLUMN opportunities.ai_confidence IS 'Workers AI extraction confidence in [0,1]; not the risk_score.';
COMMENT ON COLUMN opportunities.notion_page_id IS 'Optional Notion review page mapping; Neon remains canonical.';

COMMIT;

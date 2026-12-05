-- Adds the fields and indexes consumed by GET /api/opportunities.
-- Additive migration: existing opportunity rows and identifiers are preserved.

BEGIN;

ALTER TABLE opportunities
  ADD COLUMN IF NOT EXISTS claim_method text NOT NULL
    DEFAULT 'Visit the official source for claim instructions.',
  ADD COLUMN IF NOT EXISTS source_reputation smallint NOT NULL DEFAULT 50,
  ADD COLUMN IF NOT EXISTS value_currency varchar(12);

ALTER TABLE opportunities
  ADD COLUMN IF NOT EXISTS verification_status text
    GENERATED ALWAYS AS (status) STORED;

ALTER TABLE opportunities
  ADD COLUMN IF NOT EXISTS search_tsv tsvector
    GENERATED ALWAYS AS (
      setweight(to_tsvector('simple', coalesce(title, '')), 'A') ||
      setweight(to_tsvector('simple', coalesce(description, '')), 'B')
    ) STORED;

ALTER TABLE opportunities
  ADD CONSTRAINT opportunities_source_reputation_range
  CHECK (source_reputation BETWEEN 0 AND 100);

CREATE INDEX IF NOT EXISTS opportunities_verification_feed_idx
  ON opportunities (verification_status, created_at DESC, id DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS opportunities_estimated_value_idx
  ON opportunities (estimated_value DESC, id ASC)
  WHERE deleted_at IS NULL AND estimated_value IS NOT NULL;

CREATE INDEX IF NOT EXISTS opportunities_deadline_sort_idx
  ON opportunities (deadline ASC, id ASC)
  WHERE deleted_at IS NULL AND deadline IS NOT NULL;

CREATE INDEX IF NOT EXISTS opportunities_search_tsv_idx
  ON opportunities USING GIN (search_tsv);

COMMIT;

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE soa_exports
  ADD COLUMN IF NOT EXISTS rate_ip_hash CHAR(64),
  ADD COLUMN IF NOT EXISTS rate_event_at TIMESTAMPTZ;

ALTER TABLE soa_exports DROP CONSTRAINT IF EXISTS soa_exports_rate_event_check;
ALTER TABLE soa_exports ADD CONSTRAINT soa_exports_rate_event_check
  CHECK ((rate_ip_hash IS NULL) = (rate_event_at IS NULL));

CREATE INDEX IF NOT EXISTS soa_exports_rate_resident_idx
  ON soa_exports (resident_id, rate_event_at) WHERE rate_event_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS soa_exports_rate_ip_idx
  ON soa_exports (rate_ip_hash, rate_event_at) WHERE rate_event_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS soa_exports_rate_cleanup_idx
  ON soa_exports (rate_event_at) WHERE rate_event_at IS NOT NULL;

DO $$
DECLARE
  cutoff TIMESTAMPTZ := NOW() - INTERVAL '1 hour';
BEGIN
  IF to_regclass('soa_export_rate_events') IS NULL THEN
    RETURN;
  END IF;

  LOCK TABLE soa_export_rate_events IN ACCESS EXCLUSIVE MODE;

  -- Old events outside the quota window are due for deletion.
  IF EXISTS (
    SELECT 1
    FROM soa_export_rate_events event
    LEFT JOIN soa_exports export ON export.id = event.export_id
    WHERE event.created_at > cutoff
      AND (export.id IS NULL OR export.resident_id IS DISTINCT FROM event.resident_id OR
        (export.rate_event_at IS NOT NULL AND
         (export.rate_ip_hash, export.rate_event_at) IS DISTINCT FROM (event.ip_hash, event.created_at)))
  ) THEN
    RAISE EXCEPTION 'An active SOA export rate event does not match its export. Resolve it or wait for the quota window to expire.';
  END IF;

  UPDATE soa_exports export
  SET rate_ip_hash = event.ip_hash, rate_event_at = event.created_at
  FROM soa_export_rate_events event
  WHERE export.id = event.export_id AND event.created_at > cutoff AND export.rate_event_at IS NULL;

  IF EXISTS (
    SELECT 1
    FROM soa_export_rate_events event
    LEFT JOIN soa_exports export ON export.id = event.export_id
    WHERE event.created_at > cutoff
      AND (export.resident_id, export.rate_ip_hash, export.rate_event_at)
          IS DISTINCT FROM (event.resident_id, event.ip_hash, event.created_at)
  ) THEN
    RAISE EXCEPTION 'SOA export rate event merge validation failed';
  END IF;

  DROP TABLE soa_export_rate_events;
END $$;

COMMIT;

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE soa_email_deliveries
  ADD COLUMN IF NOT EXISTS email_type VARCHAR(20) NOT NULL DEFAULT 'PUBLICATION',
  ADD COLUMN IF NOT EXISTS due_date DATE,
  ADD COLUMN IF NOT EXISTS legacy_reminder_id BIGINT;

ALTER TABLE soa_email_deliveries
  DROP CONSTRAINT IF EXISTS soa_email_deliveries_bill_email_unique,
  DROP CONSTRAINT IF EXISTS soa_email_deliveries_status_check,
  DROP CONSTRAINT IF EXISTS soa_email_deliveries_event_check;

ALTER TABLE soa_email_deliveries
  ADD CONSTRAINT soa_email_deliveries_event_check CHECK (
    (email_type = 'PUBLICATION' AND due_date IS NULL AND legacy_reminder_id IS NULL
      AND status IN ('PENDING', 'SENT', 'FAILED'))
    OR
    (email_type IN ('DUE_SOON', 'DUE_TODAY', 'OVERDUE') AND due_date IS NOT NULL
      AND status IN ('PENDING', 'PROCESSING', 'SENT', 'FAILED', 'SKIPPED'))
  );

CREATE UNIQUE INDEX IF NOT EXISTS soa_email_deliveries_publication_unique
  ON soa_email_deliveries (unit_bill_id, recipient_email)
  WHERE email_type = 'PUBLICATION';

CREATE UNIQUE INDEX IF NOT EXISTS soa_email_deliveries_reminder_unique
  ON soa_email_deliveries (unit_bill_id, recipient_email, due_date, email_type);

CREATE UNIQUE INDEX IF NOT EXISTS soa_email_deliveries_legacy_reminder_unique
  ON soa_email_deliveries (legacy_reminder_id)
  WHERE legacy_reminder_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS soa_email_deliveries_processing_reminder_idx
  ON soa_email_deliveries (last_attempted_at)
  WHERE email_type <> 'PUBLICATION' AND status = 'PROCESSING';

DO $$
DECLARE
  delivery_sequence REGCLASS;
  reminder_sequence REGCLASS;
BEGIN
  IF to_regclass('soa_reminder_deliveries') IS NULL THEN
    RETURN;
  END IF;

  LOCK TABLE soa_reminder_deliveries IN ACCESS EXCLUSIVE MODE;

  IF NOT EXISTS (SELECT 1 FROM soa_reminder_deliveries) THEN
    DROP TABLE soa_reminder_deliveries;
    RETURN;
  END IF;

  -- Keep publication IDs and preserve the original IDs used in reminder audit records.
  -- New reminder IDs start above both previously allocated ID ranges.
  delivery_sequence := pg_get_serial_sequence('soa_email_deliveries', 'id');
  reminder_sequence := pg_get_serial_sequence('soa_reminder_deliveries', 'id');
  PERFORM setval(delivery_sequence, GREATEST(
    nextval(delivery_sequence), nextval(reminder_sequence),
    (SELECT MAX(id) FROM soa_email_deliveries),
    (SELECT MAX(id) FROM soa_reminder_deliveries)
  ));

  INSERT INTO soa_email_deliveries (
    unit_bill_id, recipient_user_id, recipient_name, recipient_email,
    email_type, due_date, legacy_reminder_id, status, attempt_count,
    last_error, last_attempted_at, sent_at, created_at, updated_at
  )
  SELECT unit_bill_id, recipient_user_id, recipient_name, recipient_email,
    reminder_type, due_date, id, status, attempt_count,
    last_error, last_attempted_at, sent_at, created_at, updated_at
  FROM soa_reminder_deliveries;

  IF EXISTS (
    SELECT 1
    FROM soa_reminder_deliveries old
    LEFT JOIN soa_email_deliveries merged ON merged.legacy_reminder_id = old.id
    WHERE merged.email_type IS DISTINCT FROM old.reminder_type
       OR (merged.unit_bill_id, merged.recipient_user_id, merged.recipient_name, merged.recipient_email,
           merged.due_date, merged.status, merged.attempt_count, merged.last_error,
           merged.last_attempted_at, merged.sent_at, merged.created_at, merged.updated_at)
          IS DISTINCT FROM
          (old.unit_bill_id, old.recipient_user_id, old.recipient_name, old.recipient_email,
           old.due_date, old.status, old.attempt_count, old.last_error,
           old.last_attempted_at, old.sent_at, old.created_at, old.updated_at)
  ) THEN
    RAISE EXCEPTION 'SOA email merge validation failed';
  END IF;

  DROP TABLE soa_reminder_deliveries;
END $$;

COMMIT;

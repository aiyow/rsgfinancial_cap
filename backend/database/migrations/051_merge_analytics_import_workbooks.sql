BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE billing_periods
  ADD COLUMN IF NOT EXISTS import_workbook_name VARCHAR(255),
  ADD COLUMN IF NOT EXISTS import_workbook_data BYTEA,
  ADD COLUMN IF NOT EXISTS import_workbook_uploaded_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS import_workbook_uploaded_at TIMESTAMPTZ;

ALTER TABLE billing_periods DROP CONSTRAINT IF EXISTS billing_periods_import_workbook_check;
ALTER TABLE billing_periods ADD CONSTRAINT billing_periods_import_workbook_check CHECK (
  (import_workbook_data IS NULL AND import_workbook_name IS NULL
    AND import_workbook_uploaded_by IS NULL AND import_workbook_uploaded_at IS NULL)
  OR
  (import_workbook_data IS NOT NULL AND import_workbook_name IS NOT NULL
    AND import_workbook_uploaded_at IS NOT NULL AND octet_length(import_workbook_data) BETWEEN 1 AND 5242880)
);

DO $$
DECLARE
  timestamp_trigger_mode CHAR;
BEGIN
  IF to_regclass('analytics_import_workbooks') IS NULL THEN
    RETURN;
  END IF;

  LOCK TABLE analytics_import_workbooks IN ACCESS EXCLUSIVE MODE;

  IF EXISTS (
    SELECT 1
    FROM analytics_import_workbooks workbook
    JOIN billing_periods period ON period.id = workbook.billing_period_id
    WHERE period.import_workbook_data IS NOT NULL
      AND (period.import_workbook_name, period.import_workbook_data,
           period.import_workbook_uploaded_by, period.import_workbook_uploaded_at)
          IS DISTINCT FROM
          (workbook.original_name, workbook.workbook_data, workbook.uploaded_by, workbook.uploaded_at)
  ) THEN
    RAISE EXCEPTION 'A billing period already contains a different original workbook';
  END IF;

  IF EXISTS (SELECT 1 FROM analytics_import_workbooks) THEN
    -- Copy historical file bytes without changing the period's modification timestamp.
    SELECT tgenabled INTO timestamp_trigger_mode
    FROM pg_trigger WHERE tgrelid = 'billing_periods'::regclass AND tgname = 'billing_periods_set_updated_at';
    IF timestamp_trigger_mode IN ('O', 'A') THEN
      ALTER TABLE billing_periods DISABLE TRIGGER billing_periods_set_updated_at;
    END IF;

    UPDATE billing_periods period
    SET import_workbook_name = workbook.original_name,
        import_workbook_data = workbook.workbook_data,
        import_workbook_uploaded_by = workbook.uploaded_by,
        import_workbook_uploaded_at = workbook.uploaded_at
    FROM analytics_import_workbooks workbook
    WHERE period.id = workbook.billing_period_id AND period.import_workbook_data IS NULL;

    IF timestamp_trigger_mode = 'O' THEN
      ALTER TABLE billing_periods ENABLE TRIGGER billing_periods_set_updated_at;
    ELSIF timestamp_trigger_mode = 'A' THEN
      ALTER TABLE billing_periods ENABLE ALWAYS TRIGGER billing_periods_set_updated_at;
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM analytics_import_workbooks workbook
    LEFT JOIN billing_periods period ON period.id = workbook.billing_period_id
    WHERE (period.import_workbook_name, period.import_workbook_data,
           period.import_workbook_uploaded_by, period.import_workbook_uploaded_at)
          IS DISTINCT FROM
          (workbook.original_name, workbook.workbook_data, workbook.uploaded_by, workbook.uploaded_at)
  ) THEN
    RAISE EXCEPTION 'Analytics workbook merge validation failed';
  END IF;

  DROP TABLE analytics_import_workbooks;
END $$;

COMMIT;

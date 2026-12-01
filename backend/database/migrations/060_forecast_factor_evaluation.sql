DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['forecast_factor_runs','billing_forecast_details'] LOOP
    IF to_regclass(relation) IS NULL AND to_regclass(relation || '_rollback') IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I RENAME TO %I', relation || '_rollback', relation);
    END IF;
  END LOOP;
END $$;

CREATE TABLE IF NOT EXISTS forecast_factor_runs (
  source_period_id BIGINT PRIMARY KEY REFERENCES billing_periods(id) ON DELETE CASCADE,
  source_month DATE NOT NULL,
  evaluated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  report JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS forecast_factor_runs_month_idx ON forecast_factor_runs(source_month DESC);
CREATE TABLE IF NOT EXISTS billing_forecast_details (
  forecast_id BIGINT PRIMARY KEY REFERENCES billing_forecasts(id) ON DELETE CASCADE,
  details JSONB NOT NULL
);


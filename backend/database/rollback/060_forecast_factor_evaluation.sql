DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['forecast_factor_runs','billing_forecast_details'] LOOP
    IF to_regclass(relation) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I RENAME TO %I', relation, relation || '_rollback');
    END IF;
  END LOOP;
END $$;


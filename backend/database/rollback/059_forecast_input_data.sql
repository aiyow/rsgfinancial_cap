DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['weather_daily','weather_sync_state','holiday_calendar','holiday_calendar_year'] LOOP
    IF to_regclass(relation) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I RENAME TO %I', relation, relation || '_rollback');
    END IF;
  END LOOP;
END $$;


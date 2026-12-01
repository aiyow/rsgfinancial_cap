DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['weather_daily','weather_sync_state','holiday_calendar','holiday_calendar_year'] LOOP
    IF to_regclass(relation) IS NULL AND to_regclass(relation || '_rollback') IS NOT NULL THEN
      EXECUTE format('ALTER TABLE %I RENAME TO %I', relation || '_rollback', relation);
    END IF;
  END LOOP;
END $$;

CREATE TABLE IF NOT EXISTS weather_daily (
  date DATE PRIMARY KEY,
  temp_mean_c DOUBLE PRECISION NOT NULL,
  rain_mm DOUBLE PRECISION NOT NULL CHECK (rain_mm >= 0),
  source TEXT NOT NULL,
  latitude DOUBLE PRECISION NOT NULL,
  longitude DOUBLE PRECISION NOT NULL,
  is_provisional BOOLEAN NOT NULL,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS weather_sync_state (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  succeeded_at TIMESTAMPTZ,
  error TEXT
);
CREATE TABLE IF NOT EXISTS holiday_calendar (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  calendar_key TEXT NOT NULL,
  date DATE NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('holiday', 'long_weekend', 'school_break')),
  source TEXT NOT NULL,
  known_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS holiday_calendar_key_version ON holiday_calendar(calendar_key, known_at);
CREATE TABLE IF NOT EXISTS holiday_calendar_year (
  year INTEGER PRIMARY KEY,
  source TEXT NOT NULL,
  known_at TIMESTAMPTZ NOT NULL
);


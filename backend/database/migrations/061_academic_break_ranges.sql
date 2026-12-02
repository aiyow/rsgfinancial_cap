ALTER TABLE holiday_calendar
  ADD COLUMN IF NOT EXISTS end_date DATE CHECK (end_date >= date),
  ADD COLUMN IF NOT EXISTS source_url TEXT;

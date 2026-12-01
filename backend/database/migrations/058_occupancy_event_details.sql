-- The existing revision rows remain the source of effective dates and historical state.
DO $$
BEGIN
  IF to_regclass('unit_occupancy_events') IS NULL
    AND to_regclass('unit_occupancy_events_rollback') IS NOT NULL THEN
    ALTER TABLE unit_occupancy_events_rollback RENAME TO unit_occupancy_events;
  END IF;
END $$;

ALTER TABLE unit_occupancy_history DROP CONSTRAINT IF EXISTS unit_occupancy_history_check;
ALTER TABLE unit_occupancy_history ADD CONSTRAINT unit_occupancy_history_check CHECK (
  resident_count IS NULL OR (occupancy_status = 'OCCUPIED' AND resident_count > 0)
  OR (occupancy_status = 'VACANT' AND resident_count = 0)
);

CREATE TABLE IF NOT EXISTS unit_occupancy_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  revision_id BIGINT NOT NULL REFERENCES unit_occupancy_history(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN ('CHANGE', 'VOID', 'CONFIRM')),
  occupancy_type TEXT CHECK (occupancy_type IN ('OWNER_OCCUPIED', 'LONG_TERM_TENANT', 'SHORT_TERM_RENTAL', 'UNDER_RENOVATION')),
  note TEXT,
  is_move_in BOOLEAN NOT NULL DEFAULT FALSE,
  void_reason TEXT,
  created_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_by_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CHECK (event_type <> 'VOID' OR NULLIF(BTRIM(void_reason), '') IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS unit_occupancy_event_revision_idx
  ON unit_occupancy_events (revision_id) WHERE event_type IN ('CHANGE', 'VOID');
CREATE INDEX IF NOT EXISTS unit_occupancy_confirmation_idx
  ON unit_occupancy_events (revision_id, created_at DESC) WHERE event_type = 'CONFIRM';


CREATE TABLE IF NOT EXISTS unit_occupancy_history (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    unit_id BIGINT NOT NULL REFERENCES units(id) ON DELETE CASCADE,
    effective_date DATE NOT NULL,
    occupancy_status TEXT NOT NULL CHECK (occupancy_status IN ('OCCUPIED', 'VACANT', 'UNKNOWN', 'REMOVED')),
    resident_count INTEGER,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    CHECK (resident_count IS NULL OR (occupancy_status = 'OCCUPIED' AND resident_count > 0))
);

CREATE INDEX IF NOT EXISTS unit_occupancy_history_unit_date_idx
    ON unit_occupancy_history (unit_id, effective_date, id DESC);

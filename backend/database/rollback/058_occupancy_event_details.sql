-- Preserve the event metadata for a future re-upgrade. Older code reads the
-- original revision table and represents confirmed vacancy with a null count.
ALTER TABLE IF EXISTS unit_occupancy_events RENAME TO unit_occupancy_events_rollback;
ALTER TABLE unit_occupancy_history DROP CONSTRAINT IF EXISTS unit_occupancy_history_check;
UPDATE unit_occupancy_history SET resident_count = NULL
WHERE occupancy_status = 'VACANT' AND resident_count = 0;
ALTER TABLE unit_occupancy_history ADD CONSTRAINT unit_occupancy_history_check
  CHECK (resident_count IS NULL OR (occupancy_status = 'OCCUPIED' AND resident_count > 0));


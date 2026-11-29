BEGIN;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_approval_status_check;
ALTER TABLE users ADD CONSTRAINT users_approval_status_check
  CHECK (approval_status IN ('PENDING', 'APPROVED', 'REJECTED'));

CREATE TABLE IF NOT EXISTS resident_registration_requests (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  requested_unit_id BIGINT REFERENCES units(id) ON DELETE SET NULL,
  requested_unit_number VARCHAR(30),
  status VARCHAR(20) NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS resident_registration_one_pending
  ON resident_registration_requests(user_id) WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS resident_registration_pending_queue
  ON resident_registration_requests(submitted_at, id) WHERE status = 'PENDING';

INSERT INTO resident_registration_requests(user_id, submitted_at)
SELECT id, created_at FROM users
WHERE role = 'RESIDENT' AND approval_status = 'PENDING'
ON CONFLICT (user_id) WHERE status = 'PENDING' DO NOTHING;

COMMIT;

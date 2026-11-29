BEGIN;

CREATE TABLE IF NOT EXISTS resident_registration_invitations (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  unit_id BIGINT REFERENCES units(id) ON DELETE SET NULL,
  unit_number VARCHAR(30) NOT NULL,
  relationship_type VARCHAR(20) NOT NULL CHECK (relationship_type IN ('OWNER', 'TENANT')),
  effective_date DATE NOT NULL,
  issued_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
  revoked_at TIMESTAMPTZ,
  redeemed_at TIMESTAMPTZ,
  redeemed_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  assignment_id BIGINT REFERENCES unit_assignments(id) ON DELETE SET NULL,
  CHECK (revoked_at IS NULL OR redeemed_at IS NULL)
);

CREATE INDEX IF NOT EXISTS resident_registration_invitations_unit_history
  ON resident_registration_invitations(unit_id, issued_at DESC, id DESC);

COMMIT;

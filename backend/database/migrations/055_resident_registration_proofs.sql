BEGIN;

ALTER TABLE resident_registration_requests
  ADD COLUMN IF NOT EXISTS privacy_notice_version TEXT,
  ADD COLUMN IF NOT EXISTS privacy_acknowledged_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS proof_reviewed_at TIMESTAMPTZ;

ALTER TABLE resident_registration_invitations
  ADD COLUMN IF NOT EXISTS privacy_notice_version TEXT,
  ADD COLUMN IF NOT EXISTS privacy_acknowledged_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS resident_registration_proofs (
  request_id BIGINT PRIMARY KEY REFERENCES resident_registration_requests(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  proof_type TEXT NOT NULL CHECK (proof_type IN ('ID', 'DOCUMENT')),
  mime_type TEXT NOT NULL CHECK (mime_type IN (
    'image/jpeg', 'image/png', 'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  )),
  iv BYTEA NOT NULL CHECK (octet_length(iv) = 12),
  auth_tag BYTEA NOT NULL CHECK (octet_length(auth_tag) = 16),
  ciphertext BYTEA NOT NULL CHECK (octet_length(ciphertext) BETWEEN 1 AND 5242880)
);

CREATE INDEX IF NOT EXISTS resident_registration_proofs_user ON resident_registration_proofs(user_id);
CREATE INDEX IF NOT EXISTS resident_registration_latest_approval ON resident_registration_requests(user_id, reviewed_at DESC, id DESC)
  WHERE status = 'APPROVED';

COMMIT;

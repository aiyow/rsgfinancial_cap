BEGIN;
ALTER TABLE resident_registration_requests
  ADD COLUMN IF NOT EXISTS proof_scan_status TEXT CHECK (proof_scan_status IN ('PENDING', 'CLEAN', 'FAILED')),
  ADD COLUMN IF NOT EXISTS proof_scan_after TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS proof_scan_lease UUID,
  ADD COLUMN IF NOT EXISTS proof_scan_attempts INTEGER NOT NULL DEFAULT 0;

-- All files collected before this migration were scanned synchronously.
UPDATE resident_registration_requests r SET proof_scan_status='CLEAN'
WHERE r.proof_scan_status IS NULL AND EXISTS (SELECT 1 FROM resident_registration_proofs p WHERE p.request_id=r.id);

CREATE INDEX IF NOT EXISTS resident_registration_proof_scan_queue
  ON resident_registration_requests (proof_scan_after, id)
  WHERE status='PENDING' AND proof_scan_status='PENDING';
COMMIT;

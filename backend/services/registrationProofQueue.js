import { randomUUID } from 'node:crypto';
import pool from '../config/db.js';
import { decryptRegistrationProof, prepareRegistrationProof, PROOF_EXTENSIONS, saveRegistrationProof } from './registrationProofs.js';
import { warmRegistrationProofOcr } from './registrationProofOcr.js';

export async function processRegistrationProof(database = pool) {
  const lease = randomUUID();
  const { rows: [proof] } = await database.query(`WITH candidate AS (
    SELECT r.id FROM resident_registration_requests r
    JOIN resident_registration_proofs p ON p.request_id=r.id AND p.user_id=r.user_id
    WHERE r.status='PENDING' AND r.proof_scan_status='PENDING' AND r.proof_scan_after<=NOW()
    ORDER BY r.proof_scan_after,r.id LIMIT 1 FOR UPDATE OF r SKIP LOCKED
  ), claimed AS (
    UPDATE resident_registration_requests r SET proof_scan_lease=$1, proof_scan_after=NOW()+INTERVAL '5 minutes',
      proof_scan_attempts=LEAST(r.proof_scan_attempts+1,10)
    FROM candidate WHERE r.id=candidate.id RETURNING r.id,r.proof_scan_attempts
  ) SELECT p.*,claimed.proof_scan_attempts FROM claimed
    JOIN resident_registration_proofs p ON p.request_id=claimed.id`, [lease]);
  if (!proof) return false;

  let raw;
  let clean;
  let status;
  try {
    raw = decryptRegistrationProof(proof);
    clean = await prepareRegistrationProof({ originalname: `proof.${PROOF_EXTENSIONS[proof.mime_type]}`, buffer: raw }, proof.proof_type);
    status = 'CLEAN';
  } catch (error) {
    if (error.status !== 400) {
      const retrySeconds = Math.min(300, 15 * 2 ** (proof.proof_scan_attempts - 1));
      await database.query(`UPDATE resident_registration_requests SET proof_scan_lease=NULL,
        proof_scan_after=NOW()+make_interval(secs=>$3)
        WHERE id=$1 AND proof_scan_lease=$2 AND status='PENDING' AND proof_scan_status='PENDING'`,
      [proof.request_id, lease, retrySeconds]);
      console.warn('Registration proof scan deferred', {
        requestId: proof.request_id,
        attempt: proof.proof_scan_attempts,
        retrySeconds,
        code: error.code || error.name,
      });
      return true;
    }
    status = 'FAILED';
  } finally {
    if (raw !== clean?.bytes) raw?.fill(0);
  }

  let client;
  try {
    client = await database.connect();
    await client.query('BEGIN');
    const result = await client.query(`UPDATE resident_registration_requests SET proof_scan_status=$3,
      proof_scan_after=NULL,proof_scan_lease=NULL WHERE id=$1 AND proof_scan_lease=$2
      AND status='PENDING' AND proof_scan_status='PENDING'`, [proof.request_id, lease, status]);
    if (result.rowCount) {
      if (clean) await saveRegistrationProof(client, proof.request_id, proof.user_id, clean);
      else await client.query('DELETE FROM resident_registration_proofs WHERE request_id=$1', [proof.request_id]);
    }
    await client.query('COMMIT');
    if (result.rowCount && clean) warmRegistrationProofOcr(proof.request_id, clean.mime);
    return true;
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    clean?.bytes.fill(0);
    client?.release();
  }
}

export function startRegistrationProofQueue() {
  async function run() {
    try {
      const processed = await processRegistrationProof();
      setTimeout(run, processed ? 250 : 2500).unref();
    } catch (error) {
      console.error('Registration proof queue could not run:', error.code || error.name);
      setTimeout(run, 15000).unref();
    }
  }
  void run();
}

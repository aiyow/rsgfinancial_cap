import sharp from 'sharp';
import pool from '../config/db.js';
import { prepareRegistrationProof } from '../services/registrationProofs.js';

const hints = {
  '42P01': 'The registration proof table is missing. Run npm run accounts:migrate-registration-proofs against this database.',
  '42703': 'The proof scan queue is missing. Run npm run accounts:migrate-registration-proofs against this database.',
  REGISTRATION_PROOF_KEY_INVALID: 'Set REGISTRATION_PROOF_KEY in backend/.env to a 32-byte secret encoded as 64 hexadecimal characters. Reuse the original key if proofs already exist.',
  REGISTRATION_CLAMD_PORT_INVALID: 'Set REGISTRATION_CLAMD_PORT to a port between 1 and 65535.',
  REGISTRATION_CLAMD_UNAVAILABLE: 'ClamAV did not complete the test scan. Start clamd and check REGISTRATION_CLAMD_HOST and REGISTRATION_CLAMD_PORT (defaults are 127.0.0.1 and 3310).',
};

try {
  await pool.query('SELECT ciphertext FROM resident_registration_proofs LIMIT 0');
  await pool.query('SELECT proof_scan_status FROM resident_registration_requests LIMIT 0');
  const sample = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'white' } }).png().toBuffer();
  await prepareRegistrationProof({ originalname: 'sample.png', buffer: sample }, 'ID');
  console.log('Registration proof table, encryption key configuration, and scanner are available.');
} catch (error) {
  console.error('Registration proof preflight failed:', hints[error.code] ?? error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}

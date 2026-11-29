import multer from 'multer';
import pool from '../config/db.js';
import { registrationQuota } from '../services/accounts.js';
import { MAX_PROOF_BYTES } from '../services/registrationProofs.js';

const receiveProof = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PROOF_BYTES + 1, files: 1, fields: 10, fieldSize: 1024, parts: 12, fieldNameSize: 40 },
}).single('proof');

export async function registrationProofUpload(req, res, next) {
  res.set('Cache-Control', 'private, no-store');
  // JSON still goes through body validation, but cannot supply a proof file.
  if (!req.is('multipart/form-data')) return next();
  try {
    await registrationQuota(pool, 'proof-upload-ip', req.ip, 20, 3600);
  } catch (error) {
    if (error.retryAfterSeconds) res.set('Retry-After', String(error.retryAfterSeconds));
    return next(error);
  }
  receiveProof(req, res, error => {
    if (error) {
      const message = error.code === 'LIMIT_FILE_SIZE' ? 'The proof file must be 5 MiB or smaller.' : 'Upload exactly one proof file with your registration details.';
      return next(Object.assign(new Error(message), { status: error.code === 'LIMIT_FILE_SIZE' ? 413 : 400 }));
    }
    req.body.privacyAcknowledged = req.body.privacyAcknowledged === 'true';
    return next();
  });
}

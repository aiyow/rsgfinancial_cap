import pool from '../config/db.js';
import { extractRegistrationProofFields } from './registrationProofFields.js';
import { decryptRegistrationProof } from './registrationProofs.js';

const RESULT_TTL_MS = 5 * 60_000;
const MAX_RESULTS = 32;
const OCR_TIMEOUT_MS = 30_000;

export const registrationProofOcrEnabled = () => process.env.REGISTRATION_PROOF_OCR_ENABLED === 'true';
export const isRegistrationProofOcrImage = mimeType => mimeType === 'image/jpeg' || mimeType === 'image/png';
const failure = (status, code, message) => Object.assign(new Error(message), { status, code });
const unavailableProof = () => failure(404, 'PROOF_UNAVAILABLE', 'This registration proof is no longer available for review.');
const busy = () => failure(429, 'PROOF_OCR_BUSY', 'The OCR reader is busy. Try again in a moment or view the original proof.');

async function findPendingProof(requestId, includeBytes = false) {
  const content = includeBytes ? ',p.iv,p.auth_tag,p.ciphertext' : '';
  const { rows } = await pool.query(
    "SELECT p.request_id,p.user_id,p.proof_type,p.mime_type,encode(p.iv,'hex') AS revision" + content
    + " FROM resident_registration_proofs p"
    + " JOIN resident_registration_requests r ON r.id=p.request_id AND r.user_id=p.user_id"
    + " JOIN users u ON u.id=p.user_id"
    + " WHERE p.request_id=$1 AND r.status='PENDING' AND u.approval_status='PENDING'"
    + " AND u.role='RESIDENT' AND r.proof_scan_status='CLEAN'", [requestId],
  );
  return rows[0];
}

export function createRegistrationProofOcr({
  findProof = findPendingProof, decrypt = decryptRegistrationProof, extract = extractRegistrationProofFields,
  ttlMs = RESULT_TTL_MS, maxResults = MAX_RESULTS,
} = {}) {
  const results = new Map();
  const warming = new Set();
  let active;
  let draining = false;

  function remove(id) {
    clearTimeout(results.get(id)?.timer);
    results.delete(id);
  }

  function forget(requestId) {
    const id = String(requestId);
    warming.delete(id);
    remove(id);
    if (active?.id === id) active.discard = true;
  }

  async function requireImage(requestId) {
    const proof = await findProof(requestId);
    if (!proof) throw unavailableProof();
    if (!isRegistrationProofOcrImage(proof.mime_type)) {
      throw failure(415, 'PROOF_OCR_UNSUPPORTED', 'OCR is available for proof images. Download this document to review it.');
    }
    return proof;
  }

  async function scan(job) {
    let bytes;
    let fields;
    try {
      const proof = await findProof(job.id, true);
      if (job.discard || proof?.revision !== job.revision) throw unavailableProof();
      bytes = decrypt(proof);
      fields = await extract(bytes, proof.proof_type, { timeoutMs: OCR_TIMEOUT_MS });
    } catch (error) {
      if (error.code === 'PROOF_UNAVAILABLE') throw error;
      if (error.code === 'OCR_BUSY') throw busy();
      throw failure(503, 'PROOF_OCR_UNAVAILABLE', 'OCR could not read this image right now. Try again or view the original proof.');
    } finally {
      bytes?.fill(0);
    }

    const current = await requireImage(job.id);
    if (job.discard || current.revision !== job.revision) throw unavailableProof();
    const result = { proofType: current.proof_type, fields };
    if (results.size >= maxResults) remove(results.keys().next().value);
    const entry = { revision: job.revision, result, expires: Date.now() + ttlMs };
    entry.timer = setTimeout(() => remove(job.id), ttlMs).unref();
    results.set(job.id, entry);
    return result;
  }

  async function read(requestId) {
    const id = String(requestId);
    const proof = await requireImage(id);
    const cached = results.get(id);
    if (cached?.revision === proof.revision && cached.expires > Date.now()) return cached.result;
    if (cached) remove(id);
    if (active) {
      if (active.id === id && active.revision === proof.revision && !active.discard) return active.promise;
      throw busy();
    }
    const job = { id, revision: proof.revision, discard: false };
    active = job;
    job.promise = scan(job).finally(() => { active = undefined; });
    return job.promise;
  }

  async function drainWarmQueue() {
    draining = true;
    try {
      while (warming.size) {
        if (active) await active.promise.catch(() => {});
        const id = warming.values().next().value;
        if (id === undefined) break;
        warming.delete(id);
        try {
          await read(id);
        } catch (error) {
          // A foreground request can claim the worker while proof metadata is loading.
          if (error.code === 'PROOF_OCR_BUSY' && active) warming.add(id);
        }
      }
    } finally {
      draining = false;
    }
  }

  function warm(requestId) {
    const id = String(requestId);
    if (active?.id === id || results.get(id)?.expires > Date.now() || warming.size >= maxResults) return;
    warming.add(id);
    if (!draining) void drainWarmQueue();
  }

  return { read, forget, requireImage, warm };
}

export const registrationProofOcr = createRegistrationProofOcr();

export function warmRegistrationProofOcr(requestId, mimeType) {
  if (!registrationProofOcrEnabled() || !isRegistrationProofOcrImage(mimeType)) return;
  registrationProofOcr.warm(requestId);
}

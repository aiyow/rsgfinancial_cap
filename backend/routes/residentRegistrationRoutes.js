import express from 'express';
import { z } from 'zod';
import pool from '../config/db.js';
import { allowRoles, requireAuth } from '../middleware/authMiddleware.js';
import { requireId, validateBody } from '../middleware/validate.js';
import { lockRegistrationEmail, normalizeEmailIdentity } from '../services/accounts.js';
import { writeAuditLog } from '../services/audit.js';
import { assignRegistrationUnit, registrationConflict as conflict, residentAssignmentFields } from '../services/residentRegistration.js';
import { decryptRegistrationProof, PROOF_EXTENSIONS } from '../services/registrationProofs.js';
import { isRegistrationProofOcrImage, registrationProofOcr, registrationProofOcrEnabled, warmRegistrationProofOcr } from '../services/registrationProofOcr.js';
import { manilaTodaySql } from '../services/residentAccess.js';

const router = express.Router();
const approveSchema = z.object({
  unitId: z.number().int().positive().safe(),
  proofReviewed: z.boolean().optional(),
  relationshipType: residentAssignmentFields.relationshipType,
  effectiveDate: residentAssignmentFields.effectiveDate.optional(),
}).strict();
const rejectSchema = z.object({ reason: z.string().trim().min(1).max(500) }).strict();
const requestFields = `r.id, r.status, r.user_id AS "userId", r.submitted_at AS "submittedAt",
  r.requested_unit_id AS "requestedUnitId", r.requested_unit_number AS "requestedUnitNumber",
  u.full_name AS "fullName", u.email, u.email_verified AS "emailVerified",
  u.is_active AS "isActive", u.approval_status AS "approvalStatus", u.role`;

router.use(requireAuth, allowRoles('ADMIN'), (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

router.get('/', async (req, res, next) => {
  try {
    const { rows } = await pool.query(`SELECT ${requestFields},
      r.proof_scan_status AS "proofScanStatus", p.proof_type AS "proofType", p.mime_type AS "proofMimeType"
      FROM resident_registration_requests r JOIN users u ON u.id=r.user_id
      LEFT JOIN resident_registration_proofs p ON p.request_id=r.id AND p.user_id=u.id
      WHERE r.status='PENDING' AND u.role='RESIDENT' AND u.approval_status='PENDING'
      ORDER BY r.submitted_at, r.id`);
    const ocrEnabled = registrationProofOcrEnabled();
    const requests = rows.map(row => ({
      ...row,
      proofOcrAvailable: ocrEnabled && row.proofScanStatus === 'CLEAN' && isRegistrationProofOcrImage(row.proofMimeType),
    }));
    for (const request of requests) {
      if (request.proofOcrAvailable) warmRegistrationProofOcr(request.id, request.proofMimeType);
    }
    return res.json({ requests });
  } catch (error) {
    return next(error);
  }
});

router.get('/:id/proof', requireId, async (req, res, next) => {
  let client;
  let bytes;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const { rows: [proof] } = await client.query(`SELECT p.*, u.full_name, r.requested_unit_number
      FROM resident_registration_proofs p
      JOIN resident_registration_requests r ON r.id=p.request_id AND r.user_id=p.user_id
      JOIN users u ON u.id=p.user_id
      WHERE p.request_id=$1 AND u.role='RESIDENT'
        AND r.status=u.approval_status AND r.status IN ('PENDING','APPROVED') AND r.proof_scan_status='CLEAN'
      FOR SHARE OF p`, [req.resourceId]);
    if (!proof) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Proof is no longer available.' });
    }
    bytes = decryptRegistrationProof(proof);
    await writeAuditLog({ client, actorUserId: req.user.id, entityName: 'RESIDENT_REGISTRATION',
      entityId: req.resourceId, action: 'VIEW_PROOF',
      context: { target: { fullName: proof.full_name, unitNumber: proof.requested_unit_number } } });
    await client.query('COMMIT');
    const disposition = proof.mime_type.startsWith('image/') ? 'inline' : 'attachment';
    res.set({
      'Content-Type': proof.mime_type,
      'Content-Disposition': `${disposition}; filename="registration-proof.${PROOF_EXTENSIONS[proof.mime_type]}"`,
      'Content-Length': String(bytes.length),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    const sentBytes = bytes;
    res.once('close', () => sentBytes.fill(0));
    res.end(bytes, () => sentBytes.fill(0));
  } catch (error) {
    bytes?.fill(0);
    if (client) await client.query('ROLLBACK').catch(() => {});
    next(error);
  } finally {
    client?.release();
  }
});

router.post('/:id/proof/ocr', requireId, async (req, res, next) => {
  if (!registrationProofOcrEnabled()) return res.status(404).json({ message: 'Proof OCR is unavailable.' });
  try {
    const result = await registrationProofOcr.read(req.resourceId);
    if (res.destroyed) return;
    await writeAuditLog({ client: pool, actorUserId: req.user.id, entityName: 'RESIDENT_REGISTRATION',
      entityId: req.resourceId, action: 'VIEW_PROOF_OCR' });
    await registrationProofOcr.requireImage(req.resourceId);
    if (!res.destroyed) return res.json(result);
  } catch (error) {
    if (res.destroyed) return;
    if (error.code === 'PROOF_OCR_BUSY') res.set('Retry-After', '5');
    return next(error);
  }
});

function decide(status) {
  const approved = status === 'APPROVED';
  return async (req, res, next) => {
    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const target = (await client.query(
        'SELECT r.user_id, u.email FROM resident_registration_requests r LEFT JOIN users u ON u.id=r.user_id WHERE r.id=$1',
        [req.resourceId],
      )).rows[0];
      if (!target) {
        await client.query('ROLLBACK');
        return res.status(404).json({ message: 'Registration request not found.' });
      }
      if (!target.user_id) throw conflict('This registration request is no longer pending.');
      const email = normalizeEmailIdentity(target.email);
      if (!approved) await lockRegistrationEmail(client, email);
      await client.query('SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE', [target.user_id]);
      const request = (await client.query(`SELECT ${requestFields}, r.privacy_notice_version AS "privacyNoticeVersion",
        r.proof_scan_status AS "proofScanStatus"
        FROM resident_registration_requests r
        JOIN users u ON u.id=r.user_id WHERE r.id=$1 FOR UPDATE OF r`, [req.resourceId])).rows[0];
      if (request?.status !== 'PENDING' || request.role !== 'RESIDENT' || request.approvalStatus !== 'PENDING') {
        throw conflict('This registration request is no longer pending.');
      }
      const needsProofReview = Boolean(request.privacyNoticeVersion);
      if (approved && needsProofReview) {
        if (request.proofScanStatus === 'PENDING') throw conflict('Wait for the file scan before approving this application.');
        if (request.proofScanStatus === 'FAILED') throw conflict('The file failed verification. Reject the request so the resident can reapply.');
        if (request.proofScanStatus !== 'CLEAN') throw conflict('Proof is no longer available for this application.');
        const proof = await client.query('SELECT 1 FROM resident_registration_proofs WHERE request_id=$1 AND user_id=$2', [request.id, request.userId]);
        if (!proof.rowCount) throw conflict('Proof is no longer available for this application.');
        if (!req.validatedBody.proofReviewed) {
          throw Object.assign(new Error('Confirm that you reviewed the proof and checked condo records.'), { status: 400 });
        }
      }
      let assignment = {};
      if (approved) {
        const decision = req.validatedBody;
        const effectiveDate = decision.effectiveDate ??
          (await client.query(`SELECT to_char(${manilaTodaySql},'YYYY-MM-DD') AS date`)).rows[0].date;
        assignment = await assignRegistrationUnit(client, request, { ...decision, effectiveDate });
        await client.query("UPDATE users SET approval_status='APPROVED', is_active=TRUE, auth_version=auth_version+1 WHERE id=$1",
          [request.userId]);
      }
      await client.query(`UPDATE resident_registration_requests SET status=$2, reviewed_at=NOW(),
        proof_scan_after=NULL,proof_scan_lease=NULL,
        proof_reviewed_at=CASE WHEN $3 THEN clock_timestamp() END WHERE id=$1`, [request.id, status, approved && needsProofReview]);
      if (!approved) {
        await client.query('DELETE FROM registration_challenges WHERE email=$1', [email]);
        // The request keeps its decision with a null user reference. The proof cascades with the account.
        try {
          await client.query('DELETE FROM users WHERE id=$1', [request.userId]);
        } catch (error) {
          if (error.code === '23503') throw conflict('Linked records prevent this account from being deleted. Ask Super Admin to review it.');
          throw error;
        }
      }
      await writeAuditLog({
        client, actorUserId: req.user.id, entityName: 'RESIDENT_REGISTRATION', entityId: request.id,
        action: approved ? 'APPROVE' : 'REJECT', oldValues: request,
        newValues: approved
          ? { ...request, status, approvalStatus: status, isActive: true, proofReviewed: needsProofReview, ...assignment }
          : { ...request, status, approvalStatus: null, isActive: false, proofReviewed: false, accountDeleted: true },
        remarks: approved ? null : req.validatedBody.reason,
        accessAlert: approved ? 'Resident registration approved' : 'Resident registration rejected',
      });
      await client.query('COMMIT');
      registrationProofOcr.forget(request.id);
      return res.json({ message: approved ? 'Registration approved and unit assigned.' : 'Registration rejected and account deleted.' });
    } catch (error) {
      if (client) await client.query('ROLLBACK').catch(() => {});
      return next(error.code === '23505' ? conflict('This assignment conflicts with unit history. Review it in Unit Management.') : error);
    } finally {
      client?.release();
    }
  };
}

router.post('/:id/approve', requireId, validateBody(approveSchema), decide('APPROVED'));
router.post('/:id/reject', requireId, validateBody(rejectSchema), decide('REJECTED'));

export default router;

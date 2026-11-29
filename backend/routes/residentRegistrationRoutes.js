import express from 'express';
import { z } from 'zod';
import pool from '../config/db.js';
import { allowRoles, requireAuth } from '../middleware/authMiddleware.js';
import { requireId, validateBody } from '../middleware/validate.js';
import { writeAuditLog } from '../services/audit.js';
import { isBillingDate } from '../services/billing.js';

const router = express.Router();
const approveSchema = z.object({
  unitId: z.number().int().positive().safe(),
  relationshipType: z.enum(['OWNER', 'TENANT']),
  effectiveDate: z.string().refine(isBillingDate, 'Enter a valid effective date.'),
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
    const { rows } = await pool.query(`SELECT ${requestFields}
      FROM resident_registration_requests r JOIN users u ON u.id=r.user_id
      WHERE r.status='PENDING' AND u.role='RESIDENT' AND u.approval_status='PENDING'
      ORDER BY r.submitted_at, r.id`);
    return res.json({ requests: rows });
  } catch (error) {
    return next(error);
  }
});

function conflict(message) {
  return Object.assign(new Error(message), { status: 409 });
}

async function approve(client, request, decision) {
  if (!request.emailVerified || !request.isActive) {
    throw conflict('The resident must have a verified email and an active account before approval.');
  }
  const { unitId, relationshipType, effectiveDate } = decision;
  const unit = (await client.query('SELECT unit_number FROM units WHERE id=$1 FOR KEY SHARE', [unitId])).rows[0];
  if (!unit) throw conflict('That unit is no longer available. Choose another unit.');
  const { rows: assignments } = await client.query(`SELECT id, unit_id, relationship_type,
    to_char(start_date,'YYYY-MM-DD') AS start_date FROM unit_assignments
    WHERE user_id=$1 AND end_date IS NULL FOR UPDATE`, [request.userId]);
  if (assignments.length) {
    const [current] = assignments;
    if (assignments.length !== 1 || String(current.unit_id) !== String(unitId)
        || current.relationship_type !== relationshipType || current.start_date !== effectiveDate) {
      throw conflict('This resident already has a different assignment. Have it corrected in Unit Management before approving.');
    }
    return { approvedUnitId: unitId, approvedUnitNumber: unit.unit_number, assignmentId: current.id, relationshipType, effectiveDate };
  }
  const { rows: [assignment] } = await client.query(`INSERT INTO unit_assignments
    (unit_id,user_id,relationship_type,start_date,is_primary_payer)
    VALUES ($1,$2,$3,$4,FALSE) RETURNING id`, [unitId, request.userId, relationshipType, effectiveDate]);
  return { approvedUnitId: unitId, approvedUnitNumber: unit.unit_number, assignmentId: assignment.id, relationshipType, effectiveDate };
}

function decide(status) {
  return async (req, res, next) => {
    let client;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      const target = (await client.query('SELECT user_id FROM resident_registration_requests WHERE id=$1', [req.resourceId])).rows[0];
      if (!target?.user_id) {
        await client.query('ROLLBACK');
        return res.status(404).json({ message: 'Registration request not found.' });
      }
      await client.query('SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE', [target.user_id]);
      const request = (await client.query(`SELECT ${requestFields} FROM resident_registration_requests r
        JOIN users u ON u.id=r.user_id WHERE r.id=$1 FOR UPDATE OF r`, [req.resourceId])).rows[0];
      if (request?.status !== 'PENDING' || request.role !== 'RESIDENT' || request.approvalStatus !== 'PENDING') {
        throw conflict('This registration request is no longer pending.');
      }
      const approved = status === 'APPROVED';
      const assignment = approved ? await approve(client, request, req.validatedBody) : {};
      await client.query(`UPDATE users SET approval_status=$2, is_active=$3, auth_version=auth_version+1
        WHERE id=$1`, [request.userId, status, approved]);
      await client.query('UPDATE resident_registration_requests SET status=$2, reviewed_at=NOW() WHERE id=$1', [request.id, status]);
      await writeAuditLog({
        client, actorUserId: req.user.id, entityName: 'RESIDENT_REGISTRATION', entityId: request.id,
        action: approved ? 'APPROVE' : 'REJECT', oldValues: request,
        newValues: { ...request, status, approvalStatus: status, isActive: approved, ...assignment },
        remarks: approved ? null : req.validatedBody.reason,
        accessAlert: approved ? 'Resident registration approved' : 'Resident registration rejected',
      });
      await client.query('COMMIT');
      return res.json({ message: approved ? 'Registration approved and unit assigned.' : 'Registration rejected.' });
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

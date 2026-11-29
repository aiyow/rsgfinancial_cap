import { createHash, randomBytes } from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import pool from '../config/db.js';
import { allowRoles, requireAuth } from '../middleware/authMiddleware.js';
import { requireId, validateBody } from '../middleware/validate.js';
import { consumeRegistrationGrant, lockRegistrationEmail, registrationQuota } from '../services/accounts.js';
import { writeAuditLog } from '../services/audit.js';
import { hashPassword } from '../services/passwords.js';
import { registrationPrivacyFields } from '../services/registrationPrivacy.js';
import {
  assignRegistrationUnit, registrationConflict, registrationSchema, residentAssignmentFields,
} from '../services/residentRegistration.js';

const router = express.Router();
const invitationToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'Open a valid registration link.');
const issueSchema = z.object(residentAssignmentFields).strict();
const previewSchema = z.object({ invitationToken }).strict();
const redeemSchema = registrationSchema({ invitationToken, ...registrationPrivacyFields });
const invitationTable = 'resident_registration_invitations';
const invitationFields = `id, unit_id AS "unitId", unit_number AS "unitNumber",
  relationship_type AS "relationshipType", to_char(effective_date,'YYYY-MM-DD') AS "effectiveDate",
  issued_by AS "issuedBy", issued_at AS "issuedAt", expires_at AS "expiresAt",
  redeemed_by AS "redeemedBy", assignment_id AS "assignmentId",
  CASE WHEN redeemed_at IS NOT NULL THEN 'USED'
    WHEN revoked_at IS NOT NULL THEN 'REVOKED'
    WHEN expires_at <= clock_timestamp() THEN 'EXPIRED'
    ELSE 'AVAILABLE' END AS status`;
const claimable = 'redeemed_at IS NULL AND revoked_at IS NULL AND expires_at > clock_timestamp()';
const tokenHash = token => createHash('sha256').update(token).digest('hex');

router.use((req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

function unavailable() {
  return Object.assign(new Error('This registration link is unavailable. Ask the condo office for a new link.'), { status: 410 });
}

function report(error, res, next) {
  if (error.retryAfterSeconds) res.set('Retry-After', String(error.retryAfterSeconds));
  return next(error);
}

async function transaction(work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

router.post('/preview', validateBody(previewSchema), async (req, res, next) => {
  try {
    await registrationQuota(pool, 'invite-preview-ip', req.ip, 120, 900);
    const { rows } = await pool.query(`SELECT u.unit_number AS "unitNumber", i.relationship_type AS "relationshipType",
      to_char(i.effective_date,'YYYY-MM-DD') AS "effectiveDate"
      FROM ${invitationTable} i JOIN units u ON i.unit_id=u.id
      WHERE i.token_hash=$1 AND ${claimable}`, [tokenHash(req.validatedBody.invitationToken)]);
    if (!rows[0]) throw unavailable();
    return res.json({ invitation: rows[0] });
  } catch (error) {
    return report(error, res, next);
  }
});

router.post('/redeem', validateBody(redeemSchema), async (req, res, next) => {
  try {
    await registrationQuota(pool, 'complete-ip', req.ip, 10, 3600);
    const { email, fullName, password, registrationToken, invitationToken: token, privacyNoticeVersion } = req.validatedBody;
    const digest = tokenHash(token);
    await transaction(async client => {
      await lockRegistrationEmail(client, email);
      const { rows: [candidate] } = await client.query(`SELECT unit_id FROM ${invitationTable} WHERE token_hash=$1`, [digest]);
      if (!candidate?.unit_id) throw unavailable();
      // Lock the unit before the invitation so deleting a unit follows the same lock order.
      const unit = await client.query('SELECT id FROM units WHERE id=$1 FOR KEY SHARE', [candidate.unit_id]);
      if (!unit.rowCount) throw unavailable();
      const { rows: [invitation] } = await client.query(`SELECT ${invitationFields} FROM ${invitationTable}
        WHERE token_hash=$1 AND unit_id=$2 AND ${claimable} FOR UPDATE`, [digest, candidate.unit_id]);
      if (!invitation) throw unavailable();
      await consumeRegistrationGrant(client, email, registrationToken);
      const existing = await client.query('SELECT 1 FROM users WHERE LOWER(BTRIM(email))=$1 LIMIT 1', [email]);
      if (existing.rowCount) {
        throw registrationConflict('This email already has an account. Sign in or contact the condo office about your registration.');
      }
      const passwordHash = await hashPassword(password);
      const { rows: [resident] } = await client.query(`INSERT INTO users
        (full_name,email,password_hash,role,approval_status,is_active,email_verified)
        VALUES ($1,$2,$3,'RESIDENT','APPROVED',TRUE,TRUE)
        RETURNING id AS "userId", is_active AS "isActive", email_verified AS "emailVerified"`,
      [fullName, email, passwordHash]);
      const assignment = await assignRegistrationUnit(client, resident, invitation);
      const { rows: [redeemed] } = await client.query(`UPDATE ${invitationTable}
        SET redeemed_at=clock_timestamp(), redeemed_by=$2, assignment_id=$3,
          privacy_notice_version=$4, privacy_acknowledged_at=clock_timestamp()
        WHERE id=$1 AND ${claimable} RETURNING ${invitationFields}`,
      [invitation.id, resident.userId, assignment.assignmentId, privacyNoticeVersion]);
      if (!redeemed) throw unavailable();
      await writeAuditLog({ client, actorUserId: resident.userId, entityName: 'RESIDENT_INVITATION',
        entityId: invitation.id, action: 'CLAIM', oldValues: invitation,
        newValues: { ...redeemed, fullName } });
    });
    return res.status(201).json({ message: 'Account created and unit assigned. You can sign in now.' });
  } catch (error) {
    return report(error, res, next);
  }
});

router.use(requireAuth, allowRoles('ADMIN'));

router.get('/units/:id', requireId, async (req, res, next) => {
  try {
    const { rows } = await pool.query(`SELECT ${invitationFields} FROM ${invitationTable}
      WHERE unit_id=$1 ORDER BY issued_at DESC, id DESC`, [req.resourceId]);
    return res.json({ invitations: rows });
  } catch (error) {
    return next(error);
  }
});

router.post('/units/:id', requireId, validateBody(issueSchema), async (req, res, next) => {
  try {
    const token = randomBytes(32).toString('base64url');
    const link = new URL('/register/invite', process.env.CLIENT_URL || 'http://localhost:5173');
    if (!['http:', 'https:'].includes(link.protocol)) {
      throw Object.assign(new Error('The registration link address is unavailable. Contact the system administrator.'), { status: 503 });
    }
    link.hash = `token=${token}`;
    const invitation = await transaction(async client => {
      const { rows: [unit] } = await client.query('SELECT unit_number FROM units WHERE id=$1 FOR KEY SHARE', [req.resourceId]);
      if (!unit) throw Object.assign(new Error('Unit not found.'), { status: 404 });
      const { relationshipType, effectiveDate } = req.validatedBody;
      const { rows: [record] } = await client.query(`INSERT INTO ${invitationTable}
        (unit_id,unit_number,relationship_type,effective_date,issued_by,token_hash)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING ${invitationFields}`,
      [req.resourceId, unit.unit_number, relationshipType, effectiveDate, req.user.id, tokenHash(token)]);
      await writeAuditLog({ client, actorUserId: req.user.id, entityName: 'RESIDENT_INVITATION',
        entityId: record.id, action: 'CREATE', newValues: record });
      return record;
    });
    return res.status(201).json({ invitation, link: link.href });
  } catch (error) {
    return next(error);
  }
});

router.post('/:id/revoke', requireId, async (req, res, next) => {
  try {
    const invitation = await transaction(async client => {
      const { rows: [record] } = await client.query(`UPDATE ${invitationTable} SET revoked_at=clock_timestamp()
        WHERE id=$1 AND ${claimable} RETURNING ${invitationFields}`, [req.resourceId]);
      if (!record) throw registrationConflict('This registration link is no longer available to revoke.');
      await writeAuditLog({ client, actorUserId: req.user.id, entityName: 'RESIDENT_INVITATION',
        entityId: record.id, action: 'REVOKE', newValues: record });
      return record;
    });
    return res.json({ invitation });
  } catch (error) {
    return next(error);
  }
});

export default router;

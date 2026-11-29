import express from 'express';
import { z } from 'zod';
import pool from '../config/db.js';
import { allowRoles, requireAuth } from '../middleware/authMiddleware.js';

const router = express.Router();
const filters = z.object({
  search: z.string().trim().max(120).optional().default(''),
  page: z.coerce.number().int().min(1).max(100000).optional().default(1),
}).strict();
const pageSize = 25;

router.use(requireAuth, allowRoles('ADMIN'));
router.get('/', async (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const { search, page } = filters.parse(req.query);
    const where = `u.role='RESIDENT' AND u.approval_status='APPROVED' AND (
      $1='' OR strpos(lower(u.full_name), lower($1))>0 OR strpos(lower(u.email), lower($1))>0
      OR EXISTS (
        SELECT 1 FROM unit_assignments a JOIN units unit ON unit.id=a.unit_id
        WHERE a.user_id=u.id AND a.end_date IS NULL AND
          strpos(lower('Unit ' || unit.unit_number), lower($1))>0
      )
    )`;
    const { rows: [result] } = await pool.query(`WITH matching AS (
      SELECT u.id,u.full_name,u.email,u.is_active,u.email_verified FROM users u WHERE ${where}
    ), page AS (
      SELECT * FROM matching ORDER BY lower(full_name), id LIMIT $2 OFFSET $3
    ), records AS (
      SELECT page.id::text AS id, page.full_name AS "fullName",page.email,
        page.is_active AS "isActive",page.email_verified AS "emailVerified",
        CASE WHEN signup.proof_reviewed_at IS NOT NULL THEN 'PROOF_REVIEWED'
          WHEN EXISTS (SELECT 1 FROM resident_registration_invitations WHERE redeemed_by=page.id) THEN 'INVITED'
          ELSE 'APPROVED' END AS verification,
        CASE WHEN proof.request_id IS NOT NULL THEN signup.id::text END AS "proofRequestId",
        proof.proof_type AS "proofType",proof.mime_type AS "proofMimeType",
        COALESCE(assignments.units, '[]'::jsonb) AS assignments
      FROM page
      LEFT JOIN LATERAL (
        SELECT id,proof_reviewed_at,proof_scan_status FROM resident_registration_requests
        WHERE user_id=page.id AND status='APPROVED' ORDER BY reviewed_at DESC NULLS LAST,id DESC LIMIT 1
      ) signup ON TRUE
      LEFT JOIN resident_registration_proofs proof ON proof.request_id=signup.id AND proof.user_id=page.id AND signup.proof_scan_status='CLEAN'
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object(
          'id',a.id::text,'unitNumber',unit.unit_number,'relationship',a.relationship_type,
          'startDate',to_char(a.start_date,'YYYY-MM-DD')
        ) ORDER BY a.start_date,a.id) AS units
        FROM unit_assignments a JOIN units unit ON unit.id=a.unit_id
        WHERE a.user_id=page.id AND a.end_date IS NULL
      ) assignments ON TRUE
    )
    SELECT COALESCE((SELECT jsonb_agg(records ORDER BY lower("fullName"), id::bigint) FROM records),'[]'::jsonb) AS records,
      (SELECT COUNT(*)::int FROM matching) AS total`, [search, pageSize, (page - 1) * pageSize]);
    return res.json({ ...result, page, pageSize });
  } catch (error) {
    return next(error);
  }
});

export default router;

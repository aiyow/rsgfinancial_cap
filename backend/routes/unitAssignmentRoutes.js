import express from "express";
import { z } from "zod";
import pool from "../config/db.js";
import { allowRoles, requireAuth } from "../middleware/authMiddleware.js";
import { requireId, validateBody } from "../middleware/validate.js";
import { writeAuditLog } from "../services/audit.js";
import { lockAccountRows } from "../services/accounts.js";
import { isBillingDate } from "../services/billing.js";
import { manilaTodaySql } from "../services/residentAccess.js";

const router = express.Router();
const dateSchema = z.string().refine(isBillingDate, "Use a valid YYYY-MM-DD date.");
const assignmentSelect = `
  SELECT a.id, a.unit_id AS "unitId", a.user_id AS "userId",
    a.relationship_type AS "relationshipType",
    a.is_primary_payer AS "isPrimaryPayer",
    a.start_date AS "startDate", a.end_date AS "endDate",
    a.created_at AS "createdAt", a.updated_at AS "updatedAt",
    u.unit_number AS "unitNumber",
    usr.full_name AS "residentName", usr.email AS "residentEmail"
  FROM unit_assignments a
  JOIN units u ON u.id = a.unit_id
  JOIN users usr ON usr.id = a.user_id`;

const createAssignmentSchema = z.object({
  unitId: z.coerce.number().int().positive(),
  userId: z.coerce.number().int().positive(),
  relationshipType: z.enum(["OWNER", "TENANT"]),
  isPrimaryPayer: z.boolean().optional().default(false),
  startDate: dateSchema.optional(),
  endDate: z.union([dateSchema, z.null()]).optional().default(null),
}).strict();

const updateAssignmentSchema = z.object({
  unitId: z.coerce.number().int().positive().optional(),
  userId: z.coerce.number().int().positive().optional(),
  relationshipType: z.enum(["OWNER", "TENANT"]).optional(),
  isPrimaryPayer: z.boolean().optional(),
  startDate: dateSchema.optional(),
  endDate: z.union([dateSchema, z.null()]).optional(),
}).strict().refine((body) => Object.keys(body).length > 0, {
  message: "At least one field must be provided.",
});

async function findAssignment(id, client = pool) {
  const result = await client.query(`${assignmentSelect} WHERE a.id = $1`, [id]);
  return result.rows[0];
}

async function ensureAssignableResident(client, userId) {
  const result = await client.query('SELECT role,is_active,approval_status FROM users WHERE id=$1 FOR NO KEY UPDATE', [userId]);
  const user = result.rows[0];
  if (!user) throw Object.assign(new Error('Resident user not found.'), { status: 404 });
  if (user.role !== 'RESIDENT' || !user.is_active || user.approval_status !== 'APPROVED') {
    throw Object.assign(new Error('Only active, approved Resident accounts can be assigned to units.'), { status: 409 });
  }
}

async function lockAssignmentChange(client, id, newUserId) {
  const candidate = await findAssignment(id, client);
  if (!candidate) throw Object.assign(new Error('Unit assignment not found.'), { status: 404 });
  await lockAccountRows(client, [candidate.userId, newUserId ?? candidate.userId]);
  await client.query('SELECT id FROM unit_assignments WHERE id=$1 FOR UPDATE', [id]);
  const before = await findAssignment(id, client);
  if (!before) throw Object.assign(new Error('Unit assignment not found.'), { status: 404 });
  if (String(before.userId) !== String(candidate.userId)) {
    throw Object.assign(new Error('The assignment changed. Refresh and try again.'), { status: 409 });
  }
  return before;
}

router.use(requireAuth);

router.get("/", allowRoles("SUPER_ADMIN", "ADMIN", "COLLECTOR", "RESIDENT"), async (req, res, next) => {
  try {
    const params = [];
    let where = "";
    if (req.user.role === "RESIDENT") {
      params.push(req.user.id);
      where = "WHERE a.user_id = $1";
    }
    const result = await pool.query(
      `${assignmentSelect} ${where} ORDER BY a.id`,
      params
    );
    return res.json({ assignments: result.rows });
  } catch (error) {
    return next(error);
  }
});

router.get("/:id", allowRoles("SUPER_ADMIN", "ADMIN", "COLLECTOR", "RESIDENT"), requireId, async (req, res, next) => {
  try {
    const params = [req.resourceId];
    const scope = req.user.role === "RESIDENT" ? "AND a.user_id = $2" : "";
    if (req.user.role === "RESIDENT") params.push(req.user.id);
    const result = await pool.query(
      `${assignmentSelect} WHERE a.id = $1 ${scope}`,
      params
    );
    if (!result.rows[0]) return res.status(404).json({ message: "Unit assignment not found." });
    return res.json({ assignment: result.rows[0] });
  } catch (error) {
    return next(error);
  }
});

router.post("/", allowRoles("SUPER_ADMIN"), validateBody(createAssignmentSchema), async (req, res, next) => {
  let client;
  try {
    const { unitId, userId, relationshipType, isPrimaryPayer, startDate, endDate } = req.validatedBody;
    client = await pool.connect();
    await client.query("BEGIN");
    await ensureAssignableResident(client, userId);
    const result = await client.query(
      `INSERT INTO unit_assignments
        (unit_id, user_id, relationship_type, is_primary_payer, start_date, end_date)
       VALUES ($1, $2, $3, $4, COALESCE($5::date, ${manilaTodaySql}), $6)
       RETURNING id`,
      [unitId, userId, relationshipType, isPrimaryPayer, startDate || null, endDate]
    );
    const assignment = await findAssignment(result.rows[0].id, client);
    await writeAuditLog({
      client,
      actorUserId: req.user.id,
      entityName: "UNIT_ASSIGNMENT",
      entityId: assignment.id,
      action: "CREATE",
      newValues: assignment,
      accessAlert: 'Unit assignment created',
    });
    await client.query("COMMIT");
    return res.status(201).json({ message: "Unit assignment created.", assignment });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    return next(error);
  } finally {
    client?.release();
  }
});

router.patch("/:id", allowRoles("SUPER_ADMIN"), requireId, validateBody(updateAssignmentSchema), async (req, res, next) => {
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const before = await lockAssignmentChange(client, req.resourceId, req.validatedBody.userId);
    const endDate = req.validatedBody.endDate === undefined ? before.endDate : req.validatedBody.endDate;
    if (endDate === null || req.validatedBody.userId !== undefined) {
      await ensureAssignableResident(client, req.validatedBody.userId ?? before.userId);
    }

    const values = [];
    const updates = [];
    const columnMap = {
      unitId: "unit_id",
      userId: "user_id",
      relationshipType: "relationship_type",
      isPrimaryPayer: "is_primary_payer",
      startDate: "start_date",
      endDate: "end_date",
    };

    for (const [field, column] of Object.entries(columnMap)) {
      if (req.validatedBody[field] !== undefined) {
        values.push(req.validatedBody[field]);
        updates.push(`${column} = $${values.length}`);
      }
    }

    values.push(req.resourceId);
    const result = await client.query(
      `UPDATE unit_assignments SET ${updates.join(", ")}
       WHERE id = $${values.length} RETURNING id`,
      values
    );
    const assignment = await findAssignment(result.rows[0].id, client);
    await writeAuditLog({
      client,
      actorUserId: req.user.id,
      entityName: "UNIT_ASSIGNMENT",
      entityId: assignment.id,
      action: "UPDATE",
      oldValues: before,
      newValues: assignment,
      accessAlert: 'Unit assignment changed',
    });
    await client.query("COMMIT");
    return res.json({ message: "Unit assignment updated.", assignment });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    return next(error);
  } finally {
    client?.release();
  }
});

router.delete("/:id", allowRoles("SUPER_ADMIN"), requireId, async (req, res, next) => {
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const before = await lockAssignmentChange(client, req.resourceId);
    // Ending an assignment remains permitted regardless of unpaid balances.
    const result = await client.query(
      `UPDATE unit_assignments
       SET end_date = COALESCE(end_date, GREATEST(${manilaTodaySql}, start_date))
       WHERE id = $1 RETURNING id`,
      [req.resourceId]
    );
    const assignment = await findAssignment(result.rows[0].id, client);
    await writeAuditLog({ client, actorUserId: req.user.id, entityName: 'UNIT_ASSIGNMENT',
      entityId: assignment.id, action: 'END', oldValues: before, newValues: assignment, accessAlert: 'Unit assignment ended' });
    await client.query('COMMIT');
    return res.json({ message: 'Unit assignment ended.', assignment });
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    return next(error);
  } finally { client?.release(); }
});

export default router;

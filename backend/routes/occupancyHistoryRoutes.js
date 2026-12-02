import express from 'express';
import { z } from 'zod';
import pool from '../config/db.js';
import { allowRoles, requireAuth } from '../middleware/authMiddleware.js';
import { requireId, validateBody } from '../middleware/validate.js';
import { writeAuditLog } from '../services/audit.js';
import { elapsedOccupancyMonths, effectiveOccupancyEntries, manilaOccupancyDate, occupancyAtDate } from '../services/occupancyHistory.js';
import { assessOccupancyChange, occupancyInput, parseOccupancyCsv, revisionIdSchema } from '../services/occupancyEntries.js';
import { meterCycleBounds, ridgeCycleMonthLabel } from '../services/ridgeForecast.js';
import { loadWaterActivityEstimates, waterHeadcountReference } from '../services/analytics.js';

const router = express.Router();
const csvSchema = z.object({ csv: z.string().min(1).max(80_000) }).strict();
const confirmSchema = z.object({ revisionId: revisionIdSchema }).strict();
const voidSchema = confirmSchema.extend({ reason: z.string().trim().min(1, 'Enter a reason for voiding this entry.').max(500) });
const entryColumns = `id AS "revisionId", effective_date AS "effectiveDate", occupancy_status AS status,
  resident_count AS "residentCount", recorded_at AS "recordedAt"`;

const clientError = (status, message) => Object.assign(new Error(message), { status });
const unitNumberKey = value => String(value).trim().toLowerCase();

async function withTransaction(work) {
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

async function lockUnit(database, unitId) {
  const { rows: [unit] } = await database.query(`SELECT id, unit_number AS "unitNumber" FROM units WHERE id = $1 FOR UPDATE`, [unitId]);
  if (!unit) throw clientError(404, 'Unit not found.');
  return unit;
}

async function actorSnapshot(database, userId) {
  const { rows: [actor] } = await database.query('SELECT id, full_name AS name FROM users WHERE id = $1', [userId]);
  if (!actor) throw clientError(401, 'Your Super Admin account is unavailable.');
  return actor;
}

async function importBoundary(database) {
  const { rows: [result] } = await database.query(`SELECT MIN(period_start)::date AS "earliestImportedMonth"
    FROM billing_periods WHERE period_type = 'HISTORICAL_ANALYTICS' AND readings_visible_at IS NOT NULL`);
  const earliest = result?.earliestImportedMonth ?? null;
  if (!earliest) return { earliestImportedMonth: null, baselineDate: null };
  const firstMonth = earliest.slice(0, 7) + '-01';
  const [year, month] = firstMonth.split('-').map(Number);
  const cycle = meterCycleBounds(year * 12 + month - 1, ridgeCycleMonthLabel());
  return { earliestImportedMonth: firstMonth, baselineDate: cycle ? new Date(cycle.opening).toISOString().slice(0, 10) : firstMonth };
}

async function revisionRows(database, unitId = null) {
  const { rows } = await database.query(`SELECT r.id AS "revisionId", r.unit_id AS "unitId", u.unit_number AS "unitNumber",
    r.effective_date AS "effectiveDate", r.occupancy_status AS status,
    CASE WHEN r.occupancy_status = 'VACANT' THEN 0 ELSE r.resident_count END AS "residentCount",
    r.recorded_at AS "recordedAt", e.created_by AS "createdBy", e.created_by_name AS "createdByName",
    e.occupancy_type AS "occupancyType", e.note, COALESCE(e.is_move_in, FALSE) AS "isMoveIn", e.void_reason AS "voidReason",
    (SELECT MAX(confirmation.created_at) FROM unit_occupancy_events confirmation
      WHERE confirmation.revision_id = r.id AND confirmation.event_type = 'CONFIRM') AS "confirmedAt"
    FROM unit_occupancy_history r JOIN units u ON u.id = r.unit_id
    LEFT JOIN unit_occupancy_events e ON e.revision_id = r.id AND e.event_type IN ('CHANGE', 'VOID')
    WHERE ($1::bigint IS NULL OR r.unit_id = $1)
    ORDER BY r.unit_id, r.effective_date, r.id`, [unitId]);
  return rows;
}

function occupancyState(rows, today, staleMonths) {
  const histories = new Map();
  const latestByDate = new Map();
  const previousByRevision = new Map();
  for (const entry of rows) {
    const unitId = String(entry.unitId);
    if (!histories.has(unitId)) histories.set(unitId, []);
    histories.get(unitId).push(entry);
    const key = unitId + ':' + entry.effectiveDate;
    const previous = latestByDate.get(key);
    if (previous && previous.status !== 'REMOVED') previousByRevision.set(String(entry.revisionId), previous);
    latestByDate.set(key, entry);
  }
  const current = {};
  const history = [];
  for (const [unitId, revisions] of histories) {
    const effective = effectiveOccupancyEntries(revisions);
    history.push(...effective);
    const entry = effective.findLast(row => row.effectiveDate <= today);
    if (!entry) continue;
    const state = occupancyAtDate(effective, today);
    const evidenceDate = manilaOccupancyDate(new Date(entry.confirmedAt || entry.recordedAt));
    current[unitId] = { ...entry, monthsSinceMoveIn: elapsedOccupancyMonths(state.moveIn, today),
      stale: elapsedOccupancyMonths(evidenceDate, today) >= staleMonths };
  }
  history.sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate) || new Date(b.recordedAt) - new Date(a.recordedAt));
  return { current, history, latestByDate, previousByRevision };
}

async function listOccupancy(database) {
  const today = manilaOccupancyDate();
  const setting = Number(process.env.OCCUPANCY_STALE_MONTHS);
  const staleMonths = Number.isInteger(setting) && setting >= 1 && setting <= 120 ? setting : 6;
  const revisions = await revisionRows(database);
  const { current, history, latestByDate, previousByRevision } = occupancyState(revisions, today, staleMonths);
  const { rows: confirmations } = await database.query(`SELECT confirmation.id AS "eventId", confirmation.revision_id AS "revisionId",
    confirmation.created_at AS "recordedAt", confirmation.created_by AS "createdBy",
    confirmation.created_by_name AS "createdByName"
    FROM unit_occupancy_events confirmation WHERE confirmation.event_type = 'CONFIRM'`);
  const revisionsById = new Map(revisions.map(entry => [String(entry.revisionId), entry]));
  const activity = revisions.map(entry => {
    const previous = previousByRevision.get(String(entry.revisionId));
    const event = entry.status === 'REMOVED' ? 'VOID' : previous ? 'CORRECTION' : 'CHANGE';
    const latest = latestByDate.get(String(entry.unitId) + ':' + entry.effectiveDate);
    return { ...entry, event, superseded: latest !== entry,
      previous: previous ? { status: previous.status, residentCount: previous.residentCount, occupancyType: previous.occupancyType,
        note: previous.note, isMoveIn: previous.isMoveIn } : null };
  });
  for (const confirmation of confirmations) {
    const source = revisionsById.get(String(confirmation.revisionId));
    if (source) activity.push({ ...source, ...confirmation, event: 'CONFIRM' });
  }
  activity.sort((a, b) => new Date(b.recordedAt) - new Date(a.recordedAt));
  return { ...(await importBoundary(database)), today, staleMonths, history, current, activity };
}

async function insertRevision(database, unit, entry, actor, voidReason = null) {
  const { rows: [saved] } = await database.query(`INSERT INTO unit_occupancy_history
    (unit_id, effective_date, occupancy_status, resident_count) VALUES ($1, $2, $3, $4)
    RETURNING ${entryColumns}`, [unit.id, entry.effectiveDate, entry.status, entry.residentCount]);
  await database.query(`INSERT INTO unit_occupancy_events
    (revision_id, event_type, occupancy_type, note, is_move_in, void_reason, created_by, created_by_name)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
  [saved.revisionId, voidReason ? 'VOID' : 'CHANGE', entry.occupancyType ?? null, entry.note || null,
    entry.isMoveIn ?? false, voidReason, actor.id, actor.name]);
  return { ...saved, occupancyType: entry.occupancyType ?? null, note: entry.note ?? null,
    isMoveIn: entry.isMoveIn ?? false, voidReason, createdBy: actor.id, createdByName: actor.name };
}

async function validateCsv(database, rows, lock = false) {
  const { rows: units } = await database.query(`SELECT id, unit_number AS "unitNumber" FROM units ORDER BY id ${lock ? 'FOR UPDATE' : ''}`);
  const unitByNumber = new Map(units.map(unit => [unitNumberKey(unit.unitNumber), unit]));
  const existing = await revisionRows(database);
  const { earliestImportedMonth } = await importBoundary(database);
  const historyByUnit = new Map();
  for (const entry of existing) {
    const id = String(entry.unitId);
    if (!historyByUnit.has(id)) historyByUnit.set(id, []);
    historyByUnit.get(id).push(entry);
  }
  const batchKeys = new Set();
  const accepted = [];
  for (const row of [...rows].sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate))) {
    const unit = unitByNumber.get(unitNumberKey(row.unitNumber));
    if (!unit && row.unitNumber) row.errors.push('Unit number was not found.');
    if (row.errors.length) continue;
    const id = String(unit.id);
    const key = id + ':' + row.effectiveDate;
    if (batchKeys.has(key)) row.errors.push('Duplicate unit and effective date in this file.');
    batchKeys.add(key);
    const prior = historyByUnit.get(id) ?? [];
    if (!row.errors.length) {
      const error = assessOccupancyChange(prior, row.entry);
      if (error) row.errors.push(error);
    }
    if (earliestImportedMonth && row.effectiveDate < earliestImportedMonth) {
      row.warnings.push('This date is before the first imported month label. Verify the effective date before importing.');
    }
    if (!row.errors.length) {
      historyByUnit.set(id, [...prior, { ...row.entry, recordedAt: new Date() }]);
      accepted.push({ ...row.entry, unitId: id });
    }
  }
  return { rows, accepted, valid: accepted.length === rows.length };
}

router.use(requireAuth, allowRoles('SUPER_ADMIN'));

router.get('/', async (_req, res, next) => {
  try {
    return res.json(await listOccupancy(pool));
  } catch (error) {
    return next(error);
  }
});

router.get('/water-estimates', async (_req, res, next) => {
  try {
    return res.json({ months: await loadWaterActivityEstimates(pool), reference: waterHeadcountReference });
  } catch (error) {
    return next(error);
  }
});

router.get('/:id', requireId, async (req, res, next) => {
  try {
    const { rows: [unit] } = await pool.query('SELECT id FROM units WHERE id = $1', [req.resourceId]);
    if (!unit) throw clientError(404, 'Unit not found.');
    const rows = await revisionRows(pool, req.resourceId);
    return res.json({ history: effectiveOccupancyEntries(rows).reverse() });
  } catch (error) {
    return next(error);
  }
});

router.post('/bulk/preview', validateBody(csvSchema), async (req, res, next) => {
  try {
    const { rows, valid } = await validateCsv(pool, await parseOccupancyCsv(req.validatedBody.csv));
    return res.json({ rows, valid });
  } catch (error) {
    return next(error);
  }
});

router.post('/bulk', validateBody(csvSchema), async (req, res, next) => {
  try {
    const parsed = await parseOccupancyCsv(req.validatedBody.csv);
    const result = await withTransaction(async client => {
      const { rows, valid, accepted } = await validateCsv(client, parsed, true);
      if (!valid) return { rows, valid };
      const actor = await actorSnapshot(client, req.user.id);
      await client.query(`WITH input AS (
        SELECT * FROM jsonb_to_recordset($1::jsonb)
          AS i("unitId" bigint, "effectiveDate" date, status text, "residentCount" integer, "occupancyType" text)
      ), saved AS (
        INSERT INTO unit_occupancy_history (unit_id, effective_date, occupancy_status, resident_count)
        SELECT "unitId", "effectiveDate", status, "residentCount" FROM input RETURNING id, unit_id, effective_date
      )
      INSERT INTO unit_occupancy_events (revision_id, event_type, occupancy_type, created_by, created_by_name)
      SELECT saved.id, 'CHANGE', input."occupancyType", $2, $3 FROM saved
      JOIN input ON input."unitId" = saved.unit_id AND input."effectiveDate" = saved.effective_date`,
      [JSON.stringify(accepted), actor.id, actor.name]);
      await writeAuditLog({ client, actorUserId: actor.id, entityName: 'OCCUPANCY_HISTORY', action: 'IMPORT_BASELINES',
        newValues: { rowCount: accepted.length, unitCount: new Set(accepted.map(entry => entry.unitId)).size } });
      return { valid: true, importedCount: accepted.length };
    });
    return res.status(result.valid ? 201 : 422).json(result.valid ? result : { ...result, message: 'Review the CSV errors before importing.' });
  } catch (error) {
    return next(error);
  }
});

router.post('/:id', requireId, validateBody(occupancyInput), async (req, res, next) => {
  try {
    const entry = await withTransaction(async client => {
      const unit = await lockUnit(client, req.resourceId);
      const history = await revisionRows(client, unit.id);
      const change = req.validatedBody;
      const conflict = assessOccupancyChange(history, change);
      if (conflict) throw clientError(409, conflict);
      const actor = await actorSnapshot(client, req.user.id);
      const saved = await insertRevision(client, unit, change, actor);
      const previous = history.find(row => String(row.revisionId) === change.revisionId);
      await writeAuditLog({ client, actorUserId: actor.id, entityName: 'UNIT', entityId: unit.id,
        action: 'SAVE_OCCUPANCY_HISTORY', oldValues: previous ?? null, newValues: saved,
        context: { target: { unitNumber: unit.unitNumber } } });
      return saved;
    });
    return res.json({ entry });
  } catch (error) {
    return next(error);
  }
});

router.post('/:id/void', requireId, validateBody(voidSchema), async (req, res, next) => {
  try {
    const entry = await withTransaction(async client => {
      const unit = await lockUnit(client, req.resourceId);
      const history = effectiveOccupancyEntries(await revisionRows(client, unit.id));
      const previous = history.find(row => String(row.revisionId) === req.validatedBody.revisionId);
      if (!previous) throw clientError(409, 'This entry has changed or is already void. Reload the history.');
      const actor = await actorSnapshot(client, req.user.id);
      const saved = await insertRevision(client, unit, { effectiveDate: previous.effectiveDate, status: 'REMOVED', residentCount: null },
        actor, req.validatedBody.reason);
      await writeAuditLog({ client, actorUserId: actor.id, entityName: 'UNIT', entityId: unit.id,
        action: 'VOID_OCCUPANCY_HISTORY', oldValues: previous, newValues: saved, context: { target: { unitNumber: unit.unitNumber } } });
      return saved;
    });
    return res.json({ entry });
  } catch (error) {
    return next(error);
  }
});

router.post('/:id/confirm', requireId, validateBody(confirmSchema), async (req, res, next) => {
  try {
    const confirmation = await withTransaction(async client => {
      const unit = await lockUnit(client, req.resourceId);
      const today = manilaOccupancyDate();
      const history = effectiveOccupancyEntries(await revisionRows(client, unit.id));
      const entry = history.findLast(row => row.effectiveDate <= today);
      if (!entry || String(entry.revisionId) !== req.validatedBody.revisionId) {
        throw clientError(409, 'Confirm the latest occupancy entry for this unit.');
      }
      if (entry.confirmedAt && manilaOccupancyDate(new Date(entry.confirmedAt)) === today) return { recordedAt: entry.confirmedAt };
      const actor = await actorSnapshot(client, req.user.id);
      const { rows: [saved] } = await client.query(`INSERT INTO unit_occupancy_events
        (revision_id, event_type, created_by, created_by_name) VALUES ($1, 'CONFIRM', $2, $3)
        RETURNING created_at AS "recordedAt"`, [entry.revisionId, actor.id, actor.name]);
      await writeAuditLog({ client, actorUserId: actor.id, entityName: 'UNIT', entityId: unit.id,
        action: 'CONFIRM_OCCUPANCY_HISTORY', newValues: { ...saved, revisionId: entry.revisionId },
        context: { target: { unitNumber: unit.unitNumber } } });
      return saved;
    });
    return res.json({ confirmation });
  } catch (error) {
    return next(error);
  }
});

export default router;


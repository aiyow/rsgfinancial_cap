import express from 'express';
import pool from '../config/db.js';
import { allowRoles, requireAuth } from '../middleware/authMiddleware.js';
import { requireId } from '../middleware/validate.js';
import { presentAudit, recoverAuditIdentities } from '../services/audit.js';
import { isBillingDate } from "../services/billing.js";

const router = express.Router();
router.use(requireAuth, allowRoles('SUPER_ADMIN'));
const actorRole = "COALESCE(a.actor_role_snapshot, usr.role, CASE WHEN a.context->>'origin'='SYSTEM' OR (a.actor_user_id IS NULL AND a.action='ASSOCIATION_PENALTY_RECALCULATED') THEN 'SYSTEM' ELSE 'UNKNOWN' END)";
const actorName = "COALESCE(a.actor_name_snapshot, usr.full_name, CASE WHEN " + actorRole + "='SYSTEM' THEN 'System' ELSE 'Unknown actor' END)";
const userActivity = "COALESCE(a.context->>'origin','USER')<>'SYSTEM' AND " + actorRole + " IN ('SUPER_ADMIN','ADMIN','COLLECTOR','RESIDENT')";
const select = 'SELECT \'AUDIT_LOG\' AS source, a.id, a.created_at AS "createdAt", a.entity_name AS "entityName", a.entity_id AS "entityId", a.action, a.remarks, a.old_values AS "oldValues", a.new_values AS "newValues", a.context, a.actor_user_id AS "actorUserId", ' + actorName + ' AS "actorName", ' + actorRole + ' AS "actorRole" FROM audit_logs a LEFT JOIN users usr ON usr.id=a.actor_user_id';
const identitySearch = alias => "concat_ws(' '," + [
  ...['label', 'unitNumber', 'paymentReference', 'fullName', 'periodStart', 'periodEnd', 'periodMonth', 'email', 'category'].map(key => `${alias}.context->'target'->>'${key}'`),
  ...['old_values', 'new_values'].flatMap(column => ['periodStart', 'periodEnd', 'period_start_snapshot', 'period_end_snapshot', 'unitNumber', 'unit_number_snapshot', 'fullName', 'payer_name_snapshot', 'email', 'officialReceiptNo', 'official_receipt_no', 'ocrReferenceNo', 'verifiedReferenceNo'].map(key => `${alias}.${column}->>'${key}'`)),
].join(',') + ')';

router.get('/', async (req, res, next) => {
  try {
    const page = Number(req.query.page || 1), pageSize = Number(req.query.pageSize || 10);
    if (!Number.isSafeInteger(page) || page < 1 || ![10, 25, 50].includes(pageSize)) return res.status(400).json({ message: 'Use a positive page and a page size of 10, 25 or 50.' });
    const { from, to } = req.query;
    if ((from && !isBillingDate(from)) || (to && !isBillingDate(to)) || (from && to && from > to)) return res.status(400).json({ message: 'Choose a valid date range.' });
    const values = [], conditions = [userActivity];
    const bind = value => { values.push(value); return '$' + values.length; };
    if (req.query.entry) {
      const entry = String(req.query.entry);
      if (!/^[1-9]\d{0,17}$/.test(entry)) return res.status(400).json({ message: 'Choose a valid activity entry.' });
      conditions.push('a.id=' + bind(entry));
    }
    if (req.query.entity) conditions.push('a.entity_name=' + bind(String(req.query.entity).trim().toUpperCase()));
    if (req.query.action) {
      const action = String(req.query.action).trim().toUpperCase();
      if (['DELETE', 'DELETED'].includes(action)) conditions.push("a.action IN ('DELETE','DELETED')");
      else {
        const param = bind(action);
        conditions.push(action === 'SUBMIT' ? "(a.action=" + param + " OR (a.entity_name='BILLING_ERROR_REPORT' AND a.action='CREATE'))" : 'a.action=' + param);
      }
    }
    if (req.query.actorRole) {
      const role = String(req.query.actorRole).toUpperCase();
      if (!['SUPER_ADMIN', 'ADMIN', 'COLLECTOR', 'RESIDENT'].includes(role)) return res.status(400).json({ message: 'Choose a valid user role.' });
      conditions.push(actorRole + '=' + bind(role));
    }
    if (req.query.actorId) {
      if (!/^\d+$/.test(String(req.query.actorId))) return res.status(400).json({ message: 'Choose a valid actor.' });
      conditions.push('a.actor_user_id=' + bind(req.query.actorId));
    }
    if (from) conditions.push("a.created_at >= (" + bind(from) + "::date::timestamp AT TIME ZONE 'Asia/Manila')");
    if (to) conditions.push("a.created_at < ((" + bind(to) + "::date + 1)::timestamp AT TIME ZONE 'Asia/Manila')");
    const search = String(req.query.q || '').trim().slice(0, 200);
    if (search) {
      const param = bind('%' + search.replace(/[\\%_]/g, '\\$&') + '%');
      conditions.push(`(concat_ws(' ',${actorName},a.entity_name,a.entity_id::text,a.action,a.remarks,${identitySearch('a')}) ILIKE ${param}
        OR EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(a.context->'affectedRecords')='array' THEN a.context->'affectedRecords' ELSE '[]'::jsonb END) r WHERE concat_ws(' ',r->>'unitNumber',r->>'fullName',r->>'entityId') ILIKE ${param})
        OR EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(a.new_values->'invoices')='array' THEN a.new_values->'invoices' ELSE '[]'::jsonb END) invoice WHERE invoice->>'invoiceNumber' ILIKE ${param})
        OR EXISTS(SELECT 1 FROM audit_logs h
          LEFT JOIN unit_bills b ON b.id::text=COALESCE(h.context->'target'->>'billId',h.new_values->>'targetBillId',h.old_values->>'targetBillId',h.new_values->>'unit_bill_id',h.old_values->>'unit_bill_id',CASE WHEN h.entity_name IN ('UNIT_BILL','SOA_EMAIL_DELIVERY') THEN h.entity_id::text END)
          WHERE h.entity_name=a.entity_name AND h.entity_id=a.entity_id AND (h.created_at,h.id)<=(a.created_at,a.id)
            AND (concat_ws(' ',${identitySearch('h')},CASE WHEN h.entity_name='PAYMENT_SUBMISSION' AND h.action='SUBMIT' AND h.actor_role_snapshot='RESIDENT' THEN h.actor_name_snapshot END,b.unit_number_snapshot,b.payer_name_snapshot,b.period_start_snapshot,b.period_end_snapshot) ILIKE ${param}))
        )`);
    }
    const where = conditions.length ? ' WHERE ' + conditions.join(' AND ') : '';
    const source = ' FROM audit_logs a LEFT JOIN users usr ON usr.id=a.actor_user_id';
    const summary = (await pool.query('SELECT COUNT(*)::int AS total,' +
      "COUNT(*) FILTER(WHERE " + actorRole + "='SUPER_ADMIN')::int AS super_admin," +
      "COUNT(*) FILTER(WHERE " + actorRole + "='ADMIN')::int AS admin," +
      "COUNT(*) FILTER(WHERE " + actorRole + "='COLLECTOR')::int AS collector," +
      "COUNT(*) FILTER(WHERE " + actorRole + "='RESIDENT')::int AS resident" + source + where, values)).rows[0];
    const pageCount = Math.max(1, Math.ceil(summary.total / pageSize)), safePage = Math.min(page, pageCount);
    const result = await pool.query(select + where + ' ORDER BY a.created_at DESC,a.id DESC LIMIT $' + (values.length + 1) + ' OFFSET $' + (values.length + 2), [...values, pageSize, (safePage - 1) * pageSize]);
    const facets = (await pool.query('SELECT ARRAY_AGG(DISTINCT a.entity_name ORDER BY a.entity_name) AS entities, ARRAY_AGG(DISTINCT a.action ORDER BY a.action) AS actions' + source + ' WHERE ' + userActivity)).rows[0];
    res.set('Cache-Control', 'no-store');
    const logs = await recoverAuditIdentities(pool, result.rows);
    return res.json({ logs: logs.map(log => presentAudit(log)), pagination: { page: safePage, pageSize, pageCount, total: summary.total }, summary, filters: { entities: facets.entities || [], actions: facets.actions || [] } });
  } catch (error) { return next(error); }
});

router.get('/:id', requireId, async (req, res, next) => {
  try {
    const result = await pool.query(select + ' WHERE a.id=$1 AND ' + userActivity, [req.resourceId]);
    if (!result.rows[0]) return res.status(404).json({ message: 'Activity entry not found.' });
    res.set('Cache-Control', 'no-store');
    const [log] = await recoverAuditIdentities(pool, result.rows);
    return res.json({ log: presentAudit(log, { detail: true }) });
  } catch (error) { return next(error); }
});
export default router;

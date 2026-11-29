import express from "express";
import pool from "../config/db.js";
import { allowRoles, requireAuth } from "../middleware/authMiddleware.js";
import { applyDueLatePenalties, billAppliedSql, billTotalSql } from "../services/payments.js";

const router = express.Router();

router.use(requireAuth, allowRoles("SUPER_ADMIN", "ADMIN", "COLLECTOR"));

router.get("/overview", async (req, res, next) => {
  try {
    await applyDueLatePenalties(pool);
    const [summaryResult, trendResult, statusResult] = await Promise.all([
      pool.query(
        `WITH latest_period AS (
           SELECT id, period_start, status FROM billing_periods
           WHERE period_type = 'LIVE_BILLING' AND status IN ('FORWARDED', 'CLOSED')
           ORDER BY period_start DESC LIMIT 1
         ), bill_balances AS (
           SELECT b.id, b.billing_period_id, b.due_date_snapshot AS due_date,
             ${billTotalSql} AS total, ${billAppliedSql} AS applied
           FROM unit_bills b
           JOIN billing_periods p ON p.id = b.billing_period_id
           WHERE p.period_type = 'LIVE_BILLING' AND p.status IN ('FORWARDED', 'CLOSED')
         )
         SELECT
           (SELECT period_start FROM latest_period) AS "latestPeriodStart",
           (SELECT status FROM latest_period) AS "latestPeriodStatus",
           COALESCE((SELECT SUM(total) FROM bill_balances WHERE billing_period_id = (SELECT id FROM latest_period)), 0) AS "currentBilled",
           COALESCE((SELECT SUM(applied) FROM bill_balances WHERE billing_period_id = (SELECT id FROM latest_period)), 0) AS "currentCollected",
           (SELECT COUNT(*)::int FROM bill_balances WHERE billing_period_id = (SELECT id FROM latest_period)) AS "currentBills",
           (SELECT COUNT(*)::int FROM bill_balances WHERE billing_period_id = (SELECT id FROM latest_period) AND total > 0 AND applied >= total) AS "currentPaidBills",
           (SELECT COUNT(*)::int FROM bill_balances WHERE billing_period_id = (SELECT id FROM latest_period) AND applied > 0 AND applied < total) AS "currentPartialBills",
           (SELECT COUNT(*)::int FROM bill_balances WHERE billing_period_id = (SELECT id FROM latest_period) AND applied <= 0) AS "currentUnpaidBills",
           COALESCE((SELECT SUM(GREATEST(total - applied, 0)) FROM bill_balances), 0) AS "outstandingBalance",
           (SELECT COUNT(*)::int FROM bill_balances WHERE due_date < CURRENT_DATE AND total > applied) AS "overdueBills",
           COALESCE((SELECT SUM(GREATEST(total - applied, 0)) FROM bill_balances WHERE due_date < CURRENT_DATE AND total > applied), 0) AS "overdueAmount",
           (SELECT COUNT(*)::int FROM units) AS "totalUnits",
           (SELECT COUNT(*)::int FROM units WHERE occupancy_status = 'OCCUPIED') AS "occupiedUnits",
           (SELECT COUNT(*)::int FROM units WHERE occupancy_status = 'VACANT') AS "vacantUnits",
           (SELECT COUNT(*)::int FROM users WHERE role = 'RESIDENT' AND is_active = true AND approval_status='APPROVED') AS "activeResidentAccounts",
           (SELECT COUNT(*)::int FROM payment_submissions WHERE review_status = 'PENDING') AS "pendingPayments",
           (SELECT COUNT(*)::int FROM payment_submissions WHERE review_status = 'APPROVED') AS "approvedPayments",
           (SELECT COUNT(*)::int FROM resident_registration_requests WHERE status='PENDING' AND user_id IS NOT NULL) AS "pendingAccountVerifications",
           (SELECT COUNT(*)::int FROM prescriptive_recommendations
            WHERE based_on_period_id = (SELECT id FROM latest_period)
              AND status IN ('OPEN', 'VIEWED')) AS "openRecommendations",
           (SELECT COUNT(*)::int FROM prescriptive_recommendations
            WHERE based_on_period_id = (SELECT id FROM latest_period)
              AND status IN ('OPEN', 'VIEWED') AND priority = 'HIGH') AS "highPriorityRecommendations"`,
      ),
      pool.query(
        `WITH recent_periods AS (
           SELECT id, period_start FROM billing_periods
           WHERE period_type = 'LIVE_BILLING' AND status IN ('FORWARDED', 'CLOSED')
           ORDER BY period_start DESC LIMIT 6
         ), bill_balances AS (
           SELECT b.id, b.billing_period_id,
             ${billTotalSql} AS billed, ${billAppliedSql} AS collected
           FROM unit_bills b
           JOIN billing_periods p ON p.id = b.billing_period_id
           WHERE p.period_type = 'LIVE_BILLING' AND p.status IN ('FORWARDED', 'CLOSED')
             AND b.billing_period_id IN (SELECT id FROM recent_periods)
         ), bill_totals AS (
           SELECT billing_period_id, SUM(billed) AS billed, SUM(collected) AS collected
           FROM bill_balances
           GROUP BY billing_period_id
         ), consumption AS (
           SELECT m.billing_period_id,
             COALESCE(SUM(m.current_reading - m.previous_reading) FILTER (WHERE m.validation_status = 'VALID'), 0) AS consumption
           FROM meter_readings m WHERE m.billing_period_id IN (SELECT id FROM recent_periods)
           GROUP BY m.billing_period_id
         )
         SELECT p.period_start AS month, COALESCE(b.billed, 0) AS billed,
           COALESCE(b.collected, 0) AS collected, COALESCE(c.consumption, 0) AS consumption
         FROM recent_periods p LEFT JOIN bill_totals b ON b.billing_period_id = p.id
         LEFT JOIN consumption c ON c.billing_period_id = p.id
         ORDER BY p.period_start`,
      ),
      pool.query(
        `WITH bill_balances AS (
           SELECT b.id, b.due_date_snapshot AS due_date,
             ${billTotalSql} AS total, ${billAppliedSql} AS applied
           FROM unit_bills b
           JOIN billing_periods p ON p.id = b.billing_period_id
           WHERE p.period_type = 'LIVE_BILLING' AND p.status IN ('FORWARDED', 'CLOSED')
         )
         SELECT CASE
           WHEN total > 0 AND applied >= total THEN 'Paid'
           WHEN applied > 0 THEN 'Partially paid'
           WHEN due_date < CURRENT_DATE THEN 'Overdue'
           ELSE 'Unpaid'
         END AS name, COUNT(*)::int AS value
         FROM bill_balances GROUP BY 1 ORDER BY 1`,
      ),
    ]);

    return res.json({ metrics: summaryResult.rows[0], monthly: trendResult.rows, billStatus: statusResult.rows });
  } catch (error) { return next(error); }
});

export default router;

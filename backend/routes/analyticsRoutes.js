import express from "express";
import pool from "../config/db.js";
import { allowRoles, requireAuth } from "../middleware/authMiddleware.js";
import { currentAssignmentSql, manilaTodaySql, ownerUnitAccessSql } from "../services/residentAccess.js";
import { requireId } from "../middleware/validate.js";
import {
  calculateAccuracy,
  analyticsPeriodCondition,
  summarizeEvaluationHistory,
  validEvaluationPair,
  refreshAnalyticsForecasts,
  forecastOccupancyBaseline,
  reevaluateLatestForecast,
  loadAdminWaterGuidance,
} from "../services/analytics.js";
import { getRidgeRelease, RIDGE_MODEL_NAME } from "../services/ridgeForecast.js";
import { readForecastDetails, readForecastMonitoring } from '../services/forecastMonitoring.js';

const router = express.Router();

const historySelect = `SELECT m.unit_id AS "unitId", u.unit_number AS "unitNumber",
  p.id AS "billingPeriodId", p.period_start AS "periodStart", p.period_end AS "periodEnd",
  m.previous_reading AS "previousReading", m.current_reading AS "currentReading",
  m.current_reading - m.previous_reading AS consumption,
  ROUND((m.current_reading - m.previous_reading) * p.water_rate_per_cubic_m, 2) AS "waterCharge",
  p.water_rate_per_cubic_m AS "waterRate", m.validation_status AS "validationStatus",
  m.validation_notes AS "validationNotes"
  FROM meter_readings m
  JOIN units u ON u.id = m.unit_id
  JOIN billing_periods p ON p.id = m.billing_period_id`;

const forecastSelect = `SELECT f.id, f.unit_id AS "unitId", u.unit_number AS "unitNumber",
  f.based_on_period_id AS "basedOnPeriodId", p.period_start AS "basedOnPeriodStart",
  f.forecast_for_month AS "forecastForMonth", f.predicted_consumption AS "predictedConsumption",
  f.estimated_water_charge AS "estimatedWaterCharge", f.model_name AS "modelName",
  f.sample_count AS "sampleCount", f.slope, f.intercept,
  f.forecast_status AS status, f.status_reason AS reason, f.generated_at AS "generatedAt"
  FROM billing_forecasts f
  JOIN units u ON u.id = f.unit_id
  JOIN billing_periods p ON p.id = f.based_on_period_id`;

router.use(requireAuth);

// Forecasts are persisted so a dashboard load is fast. Staff can explicitly
// rebuild them after a forecasting-model or historical-reading update.
router.post("/refresh-forecasts", allowRoles("SUPER_ADMIN", "ADMIN", "COLLECTOR"), async (req, res, next) => {
  try {
    const result = await refreshAnalyticsForecasts(pool, { actorUserId: req.user.id });
    if (!result.periodCount) return res.status(400).json({ message: "There are no visible historical imports or forwarded/closed billing periods to refresh." });
    return res.json({ message: "Forecasts and recommendations were refreshed. Historical results are retrospective evaluations.", ...result });
  } catch (error) { return next(error); }
});

router.post('/factor-comparison/evaluate', allowRoles('SUPER_ADMIN'), async (req, res, next) => {
  try {
    const result = await reevaluateLatestForecast(pool, req.user.id);
    if (!result) return res.status(400).json({ message: 'There is no eligible source month to evaluate.' });
    return res.json({ report: result.report, message: result.preserved
      ? 'Evaluation complete. The saved forecast is retained.'
      : 'Evaluation complete. The latest forecast was generated.' });
  } catch (error) {
    return next(error);
  }
});

router.get("/resident", allowRoles("RESIDENT"), async (req, res, next) => {
  try {
    const unitsResult = await pool.query(
      `SELECT u.id, u.unit_number AS "unitNumber", a.relationship_type AS "relationshipType"
       FROM unit_assignments a JOIN units u ON u.id = a.unit_id
       WHERE a.user_id = $1 AND ${currentAssignmentSql('a')} ORDER BY u.unit_number`,
      [req.user.id],
    );
    const unitIds = unitsResult.rows.map((unit) => Number(unit.id));
    if (unitIds.length === 0) return res.json({ units: [] });

    const [historyResult, forecastsResult] = await Promise.all([
      pool.query(
        `${historySelect}
         WHERE m.unit_id = ANY($1::bigint[])
           AND ${analyticsPeriodCondition('p')}
           AND EXISTS (SELECT 1 FROM unit_assignments history_access
             WHERE history_access.unit_id=m.unit_id AND history_access.user_id=$2
               AND ${currentAssignmentSql('history_access')}
               AND (history_access.relationship_type='OWNER' OR (
                 history_access.relationship_type='TENANT'
                 AND (p.period_start-INTERVAL '1 month')::date >= history_access.start_date
                 AND (p.period_end-INTERVAL '1 month')::date <= ${manilaTodaySql}
               )))
         ORDER BY m.unit_id, p.period_start`,
        [unitIds, req.user.id],
      ),
      pool.query(
        `SELECT DISTINCT ON (f.unit_id) f.id, f.unit_id AS "unitId",
          f.based_on_period_id AS "basedOnPeriodId", f.forecast_for_month AS "forecastForMonth",
          f.predicted_consumption AS "predictedConsumption", f.estimated_water_charge AS "estimatedWaterCharge",
          f.model_name AS "modelName", f.sample_count AS "sampleCount", f.forecast_status AS status,
          f.status_reason AS reason, f.generated_at AS "generatedAt"
         FROM billing_forecasts f
         JOIN billing_periods source ON source.id = f.based_on_period_id
         WHERE f.unit_id = ANY($1::bigint[])
           AND ${analyticsPeriodCondition('source')}
           AND ${ownerUnitAccessSql('$2', 'f.unit_id')}
         ORDER BY f.unit_id, f.forecast_for_month DESC, f.generated_at DESC`,
        [unitIds, req.user.id],
      ),
    ]);
    const historyByUnit = new Map();
    for (const row of historyResult.rows) {
      const id = Number(row.unitId);
      if (!historyByUnit.has(id)) historyByUnit.set(id, []);
      historyByUnit.get(id).push(row);
    }
    const forecastByUnit = new Map(forecastsResult.rows.map((row) => [Number(row.unitId), row]));
    return res.json({
      units: unitsResult.rows.map((unit) => ({
        ...unit,
        history: historyByUnit.get(Number(unit.id)) || [],
        forecast: forecastByUnit.get(Number(unit.id)) || null,
      })),
    });
  } catch (error) { return next(error); }
});

router.get("/overview", allowRoles("SUPER_ADMIN", "ADMIN", "COLLECTOR"), async (req, res, next) => {
  try {
    const canViewForecastQuality = req.user.role === 'SUPER_ADMIN';
    const evaluationMonthResult = await pool.query(
      `SELECT MAX(f.forecast_for_month) AS "evaluationMonth"
       FROM billing_forecasts f
       JOIN billing_periods source ON source.id = f.based_on_period_id
       WHERE ${analyticsPeriodCondition('source')}
         AND EXISTS (
           SELECT 1 FROM meter_readings actual
           JOIN billing_periods ap ON ap.id = actual.billing_period_id
           WHERE actual.unit_id = f.unit_id
             AND ${analyticsPeriodCondition('ap')}
             AND DATE_TRUNC('month', ap.period_start) = DATE_TRUNC('month', f.forecast_for_month))`,
    );
    const evaluationMonth = evaluationMonthResult.rows[0]?.evaluationMonth || null;
    let allDiagnostics = [];
    if (evaluationMonth) {
      const result = await pool.query(
        `SELECT f.id AS "forecastId", f.unit_id AS "unitId", u.unit_number AS "unitNumber", f.forecast_for_month AS "forecastForMonth",
          f.predicted_consumption AS "predictedConsumption",
          actual.current_reading - actual.previous_reading AS "actualConsumption",
          f.model_name AS "modelName", f.forecast_status AS status, f.status_reason AS reason,
          source.period_start AS "basedOnPeriodStart", f.sample_count AS "sampleCount",
          actual.validation_status AS "actualValidationStatus", actual.validation_notes AS "actualValidationNotes"
         FROM billing_forecasts f
         JOIN billing_periods source ON source.id = f.based_on_period_id
         JOIN units u ON u.id = f.unit_id
         LEFT JOIN billing_periods ap ON DATE_TRUNC('month', ap.period_start) = DATE_TRUNC('month', f.forecast_for_month)
          AND ${analyticsPeriodCondition('ap')}
         LEFT JOIN meter_readings actual ON actual.billing_period_id = ap.id AND actual.unit_id = f.unit_id
         WHERE f.forecast_for_month <= $1::date
           AND ${analyticsPeriodCondition('source')}
         ORDER BY f.forecast_for_month, u.unit_number`,
        [evaluationMonth],
      );
      allDiagnostics = result.rows.map((row) => ({
        ...row,
        absoluteError: validEvaluationPair(row)
          ? Number(Math.abs(Number(row.predictedConsumption) - Number(row.actualConsumption)).toFixed(3))
          : null,
      }));
    }
    const evaluationReadings = await pool.query(`${historySelect} WHERE ${analyticsPeriodCondition('p')} ORDER BY m.unit_id, p.period_start`);
    const evaluationHistory = summarizeEvaluationHistory(allDiagnostics, evaluationReadings.rows);
    const latestEvaluation = evaluationHistory.find((row) => row.forecastForMonth === evaluationMonth);
    const zeroConsumptionExcludedIds = new Set(latestEvaluation?.zeroConsumptionExcludedUnits.map((unit) => String(unit.unitId)));
    let diagnostics = allDiagnostics.filter((row) => String(row.forecastForMonth).slice(0, 10) === evaluationMonth)
      .map((row) => ({ ...row, excludedForZeroConsumption: zeroConsumptionExcludedIds.has(String(row.unitId)) }));
    let monitoring = null;
    if (canViewForecastQuality) {
      const firstReading = evaluationReadings.rows.reduce((first, row) =>
        !first || row.periodStart < first ? row.periodStart : first, null);
      monitoring = await readForecastMonitoring(pool, forecastOccupancyBaseline(firstReading));
    }
    if (canViewForecastQuality || req.user.role === 'ADMIN') {
      const details = await readForecastDetails(pool, diagnostics.map(row => row.forecastId).filter(Boolean));
      diagnostics = diagnostics.map(row => ({ ...row, details: details.get(String(row.forecastId)) ?? null }));
    }
    const ridgePreview = getRidgeRelease()?.localPreview === true;
    const latestForecastResult = await pool.query(
      `SELECT f.forecast_for_month AS "forecastForMonth",
        source.id AS "basedOnPeriodId", source.period_start AS "basedOnPeriodStart", source.period_type AS "sourceType",
        CASE WHEN COUNT(DISTINCT f.model_name) = 1 THEN MIN(f.model_name) END AS "modelName",
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE f.forecast_status = 'READY')::int AS ready,
        COUNT(*) FILTER (WHERE f.forecast_status <> 'READY')::int AS excluded
       FROM billing_forecasts f
       JOIN billing_periods source ON source.id = f.based_on_period_id
       WHERE f.based_on_period_id = (
         SELECT f2.based_on_period_id
         FROM billing_forecasts f2
         JOIN billing_periods source2 ON source2.id = f2.based_on_period_id
         WHERE ${analyticsPeriodCondition('source2')}
         ORDER BY CASE WHEN $1::boolean AND source2.period_type = 'HISTORICAL_ANALYTICS'
           AND f2.model_name = $2 THEN 0 ELSE 1 END,
           source2.period_start DESC, f2.generated_at DESC LIMIT 1
       )
       AND ${analyticsPeriodCondition('source')}
       GROUP BY f.forecast_for_month, source.id, source.period_start, source.period_type`,
      [ridgePreview, RIDGE_MODEL_NAME],
    );
    const latestForecast = latestForecastResult.rows[0] || { total: 0, ready: 0, excluded: 0, forecastForMonth: null };
    const localPreview = latestForecast.modelName === RIDGE_MODEL_NAME && ridgePreview;
    const historicalPreview = localPreview && latestForecast.sourceType === 'HISTORICAL_ANALYTICS';
    const flaggedResult = await pool.query(
      `SELECT m.id, m.unit_id AS "unitId", u.unit_number AS "unitNumber", p.period_start AS "periodStart",
        m.previous_reading AS "previousReading", m.current_reading AS "currentReading",
        m.validation_notes AS reason
       FROM meter_readings m JOIN units u ON u.id = m.unit_id
       JOIN billing_periods p ON p.id = m.billing_period_id
       WHERE ${analyticsPeriodCondition('p')}
         AND m.validation_status = 'FLAGGED'
       ORDER BY p.period_start DESC, u.unit_number LIMIT 100`,
    );
    const actualChartResult = await pool.query(
      `SELECT DATE_TRUNC('month', p.period_start)::date AS month,
        ROUND(SUM(m.current_reading - m.previous_reading), 3) AS "actualConsumption",
        ROUND(SUM((m.current_reading - m.previous_reading) * p.water_rate_per_cubic_m), 2) AS "actualWaterBill"
       FROM meter_readings m
       JOIN billing_periods p ON p.id = m.billing_period_id
       WHERE ${analyticsPeriodCondition('p')}
         AND m.validation_status = 'VALID'
         AND ($1::date IS NULL OR p.period_start <= $1::date)
       GROUP BY DATE_TRUNC('month', p.period_start)
       ORDER BY month`,
      [historicalPreview ? latestForecast.basedOnPeriodStart : null],
    );
    const forecastChartResult = await pool.query(
      `SELECT DATE_TRUNC('month', f.forecast_for_month)::date AS month,
        ROUND(SUM(f.predicted_consumption), 3) AS "projectedConsumption",
        ROUND(SUM(f.estimated_water_charge), 2) AS "projectedWaterBill"
       FROM billing_forecasts f
       JOIN billing_periods source ON source.id = f.based_on_period_id
       WHERE ${analyticsPeriodCondition('source')}
         AND f.forecast_status = 'READY'
         AND ($1::bigint IS NULL OR source.id = $1::bigint)
       GROUP BY DATE_TRUNC('month', f.forecast_for_month)
       ORDER BY month`,
      [historicalPreview ? latestForecast.basedOnPeriodId : null],
    );
    const chartRows = new Map();
    for (const row of actualChartResult.rows) {
      const key = String(row.month).slice(0, 10);
      chartRows.set(key, {
        month: key,
        actualConsumption: row.actualConsumption === null ? null : Number(row.actualConsumption),
        projectedConsumption: null,
        actualWaterBill: row.actualWaterBill === null ? null : Number(row.actualWaterBill),
        projectedWaterBill: null,
      });
    }
    for (const row of forecastChartResult.rows) {
      const key = String(row.month).slice(0, 10);
      const existing = chartRows.get(key) || {
        month: key,
        actualConsumption: null,
        projectedConsumption: null,
        actualWaterBill: null,
        projectedWaterBill: null,
      };
      chartRows.set(key, {
        ...existing,
        projectedConsumption: row.projectedConsumption === null ? null : Number(row.projectedConsumption),
        projectedWaterBill: row.projectedWaterBill === null ? null : Number(row.projectedWaterBill),
      });
    }
    return res.json({
      evaluationMonth,
      ...(canViewForecastQuality ? {
        metrics: latestEvaluation?.metrics || { ...calculateAccuracy([]), excludedCount: 0 },
        evaluationHistory,
        evaluationType: "RETROSPECTIVE",
        ...(monitoring ? { factorMonitoring: monitoring } : {}),
      } : {}),
      latestForecast: {
        ...latestForecast,
        localPreview,
        historicalPreview,
      },
      chartSeries: [...chartRows.values()].sort((a, b) => a.month.localeCompare(b.month)),
      diagnostics,
      flaggedReadings: flaggedResult.rows,
      ...(['SUPER_ADMIN', 'ADMIN'].includes(req.user.role) ? { adminWaterGuidance: await loadAdminWaterGuidance(pool, evaluationReadings.rows) } : {}),
    });
  } catch (error) { return next(error); }
});

router.get("/units/:id", allowRoles("SUPER_ADMIN", "ADMIN", "COLLECTOR"), requireId, async (req, res, next) => {
  try {
    const unitResult = await pool.query("SELECT id, unit_number AS \"unitNumber\" FROM units WHERE id = $1", [req.resourceId]);
    if (!unitResult.rows[0]) return res.status(404).json({ message: "Unit not found." });
    const [historyResult, forecastsResult] = await Promise.all([
      pool.query(`${historySelect} WHERE m.unit_id = $1 AND ${analyticsPeriodCondition('p')} ORDER BY p.period_start`, [req.resourceId]),
      pool.query(`${forecastSelect} WHERE f.unit_id = $1 AND ${analyticsPeriodCondition('p')} ORDER BY f.forecast_for_month`, [req.resourceId]),
    ]);
    let forecasts = forecastsResult.rows;
    if (['SUPER_ADMIN', 'ADMIN'].includes(req.user.role)) {
      const details = await readForecastDetails(pool, forecasts.map(row => row.id).filter(Boolean));
      forecasts = forecasts.map(row => ({ ...row, details: details.get(String(row.id)) ?? null }));
    }
    return res.json({ unit: unitResult.rows[0], history: historyResult.rows, forecasts });
  } catch (error) { return next(error); }
});

export default router;

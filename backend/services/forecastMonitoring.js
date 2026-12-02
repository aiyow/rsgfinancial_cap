import { manilaOccupancyDate, elapsedOccupancyMonths } from './occupancyHistory.js';
import { loadWeatherStatus } from './forecastWeather.js';

export async function supportsFactorEvaluation(db) {
  const { rows: [schema] } = await db.query(`SELECT EXISTS (
    SELECT 1 FROM pg_class report JOIN pg_class period ON period.relnamespace=report.relnamespace
    WHERE report.oid=to_regclass('forecast_factor_runs') AND period.oid=to_regclass('billing_periods')
  ) AS available`);
  return Boolean(schema?.available);
}

export async function readFactorPolicy(db, sourceMonth) {
  const { rows: [row] } = await db.query(`SELECT report->'active' AS active FROM forecast_factor_runs
    WHERE source_month <= $1 AND report->'active'->>'id' NOT IN ('existing','approved_artifact')
    ORDER BY source_month DESC,evaluated_at DESC LIMIT 1`, [sourceMonth]);
  return row?.active ?? null;
}

export async function writeFactorReport(db, periodId, sourceMonth, report) {
  await db.query(`INSERT INTO forecast_factor_runs (source_period_id,source_month,report)
    VALUES ($1,$2,$3) ON CONFLICT (source_period_id)
    DO UPDATE SET report=EXCLUDED.report,evaluated_at=NOW()`,
  [periodId, sourceMonth, JSON.stringify(report)]);
}

export async function saveForecastDetails(db, periodId, details) {
  if (!details.length) return;
  await db.query(`INSERT INTO billing_forecast_details (forecast_id,details)
    SELECT f.id, row.details FROM billing_forecasts f JOIN jsonb_to_recordset($2::jsonb)
      AS row("unitId" bigint, details jsonb) ON row."unitId"=f.unit_id
    WHERE f.based_on_period_id=$1
    ON CONFLICT (forecast_id) DO UPDATE SET details=EXCLUDED.details`, [periodId, JSON.stringify(details)]);
}

export async function readForecastDetails(db, forecastIds) {
  if (!forecastIds.length || !await supportsFactorEvaluation(db)) return new Map();
  const { rows } = await db.query(`SELECT forecast_id AS "forecastId", details
    FROM billing_forecast_details WHERE forecast_id=ANY($1::bigint[])`, [forecastIds]);
  return new Map(rows.map(row => [String(row.forecastId), row.details]));
}

async function occupancyQuality(db, today, baseline) {
  const { rows: [schema] } = await db.query("SELECT to_regclass('unit_occupancy_events') AS present");
  if (!schema?.present) return { missingBaseline: null, stale: null };
  const { rows } = await db.query(`WITH latest AS (
    SELECT DISTINCT ON (unit_id,effective_date) id,unit_id,effective_date,occupancy_status,recorded_at
    FROM unit_occupancy_history ORDER BY unit_id,effective_date,id DESC
  )
  SELECT u.id, baseline.occupancy_status AS baseline, current.occupancy_status AS status,
    COALESCE((SELECT MAX(c.created_at) FROM unit_occupancy_events c
      WHERE c.revision_id=current.id AND c.event_type='CONFIRM'),current.recorded_at) AS evidence
  FROM units u
  LEFT JOIN LATERAL (SELECT * FROM latest WHERE unit_id=u.id AND effective_date<=$1
    AND occupancy_status<>'REMOVED' ORDER BY effective_date DESC LIMIT 1) baseline ON TRUE
  LEFT JOIN LATERAL (SELECT * FROM latest WHERE unit_id=u.id AND effective_date<=$2
    AND occupancy_status<>'REMOVED' ORDER BY effective_date DESC LIMIT 1) current ON TRUE`, [baseline, today]);
  const months = Number(process.env.OCCUPANCY_STALE_MONTHS || 6);
  const staleAfter = Number.isInteger(months) && months >= 1 && months <= 120 ? months : 6;
  return {
    missingBaseline: baseline ? rows.filter(row => !row.baseline || row.baseline === 'UNKNOWN').length : null,
    stale: rows.filter(row => row.evidence && elapsedOccupancyMonths(manilaOccupancyDate(new Date(row.evidence)), today) >= staleAfter).length,
  };
}

export async function readForecastMonitoring(db, effectiveBaseline) {
  if (!await supportsFactorEvaluation(db)) return null;
  const { rows: [latest] } = await db.query(`SELECT source_month AS "sourceMonth", evaluated_at AS "evaluatedAt", report
    FROM forecast_factor_runs ORDER BY source_month DESC,evaluated_at DESC LIMIT 1`);
  const today = manilaOccupancyDate();
  const year = Number(today.slice(0, 4)) + 1;
  const { rows: [calendar] } = await db.query(`SELECT EXISTS(SELECT 1 FROM holiday_calendar_year WHERE year=$1) AS verified,
    COUNT(*)::int AS "entryCount",
    COUNT(DISTINCT CASE WHEN lower(name) LIKE '%eid%' AND lower(name) LIKE '%fitr%' THEN 'fitr'
      WHEN lower(name) LIKE '%eid%' AND lower(name) LIKE '%adha%' THEN 'adha' END)::int AS "eidDates"
    FROM (SELECT DISTINCT ON (calendar_key) date,name,COALESCE((to_jsonb(event)->>'is_deleted')::boolean,FALSE) AS deleted
    FROM holiday_calendar event ORDER BY calendar_key,known_at DESC,id DESC) latest WHERE EXTRACT(YEAR FROM date)=$1 AND NOT deleted`, [year]);
  const weather = await loadWeatherStatus(db);
  const occupancy = await occupancyQuality(db, today, effectiveBaseline);
  return { latest: latest ?? null, quality: { ...occupancy, weather,
    calendar: { year, ...calendar, pendingEidDates: Math.max(0, 2 - calendar.eidDates) } } };
}


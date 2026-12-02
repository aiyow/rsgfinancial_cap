import pool from '../config/db.js';
import { analyticsPeriodCondition, nextMonthStart } from '../services/analytics.js';
import { RIDGE_HISTORY_START, ridgeObservedPeriodCondition } from '../services/ridgeForecast.js';
import { writeFileSync } from 'node:fs';

// Private, local input for the offline accuracy experiment. Do not export resident details.
const host = process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL).hostname : process.env.DB_HOST;
if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) throw new Error('Use a local database snapshot.');
const client = await pool.connect();
try {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const { rows } = await client.query(`
    SELECT u.unit_number AS unit, p.period_start AS month, u.billable_area_sqm::float8 AS area,
      m.validation_status AS status, (m.current_reading - m.previous_reading)::float8 AS usage,
      f.predicted_consumption::float8 AS saved, f.forecast_for_month AS target
    FROM meter_readings m JOIN billing_periods p ON p.id = m.billing_period_id
    JOIN units u ON u.id = m.unit_id
    LEFT JOIN billing_forecasts f ON f.based_on_period_id = p.id AND f.unit_id = m.unit_id
      AND f.forecast_status = 'READY'
    WHERE ${analyticsPeriodCondition('p')} AND ${ridgeObservedPeriodCondition('p')}
      AND p.period_start >= $1 ORDER BY m.unit_id, p.period_start`, [RIDGE_HISTORY_START]);
  if (rows.some(row => row.target && row.target !== nextMonthStart(row.month))) {
    throw new Error('Saved forecast has an unexpected target month.');
  }
  writeFileSync(process.argv[2], JSON.stringify(rows), { flag: 'wx', mode: 0o600 });
} finally {
  await client.query('ROLLBACK');
  client.release();
  await pool.end();
}

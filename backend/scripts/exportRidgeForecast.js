import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import pool from '../config/db.js';
import { analyticsPeriodCondition, buildRidgeFeatures, buildRidgeForecast, fitMeterRidgeArtifact,
  monthIndex, nextMonthStart } from '../services/analytics.js';
import { loadRidgeArtifact, ridgeCycleMonthLabel, ridgeObservedPeriodCondition,
  RIDGE_HISTORY_START } from '../services/ridgeForecast.js';
import { loadOccupancyHistory } from '../services/occupancyHistory.js';
import { loadCycleInputContext } from '../services/forecastCalendar.js';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  out: { type: 'string' },
  through: { type: 'string' },
  exclude: { type: 'string', multiple: true },
  areas: { type: 'string' },
} });

function buildRows(readings, areas, cycleMonthLabel, occupancyByUnit, cycleInputs) {
  const byUnit = new Map();
  for (const row of readings) {
    const id = String(row.unitId);
    if (!byUnit.has(id)) byUnit.set(id, []);
    const history = byUnit.get(id);
    if (history.length && monthIndex(history.at(-1).periodStart) === monthIndex(row.periodStart)) {
      throw new Error('Duplicate unit and calendar month in the forecast export.');
    }
    history.push(row);
  }
  const artifacts = new Map();
  return [...byUnit].flatMap(([unitId, history]) => history.flatMap((actual, i) => {
    const source = history[i - 1];
    const sourceMonth = source?.periodStart;
    const targetMonth = String(actual.periodStart).slice(0, 7) + '-01';
    if (targetMonth < RIDGE_HISTORY_START || !sourceMonth || nextMonthStart(sourceMonth) !== targetMonth ||
        actual.validationStatus !== 'VALID') return [];
    const consumption = Number(actual.consumption);
    if (!Number.isFinite(consumption) || consumption < 0) return [];
    const previous = history.slice(0, i);
    const occupancyHistory = occupancyByUnit.get(unitId);
    const ridge = buildRidgeFeatures(previous, { unitId, sourceMonth, area: areas[unitId], minWindow: 3,
      cycleMonthLabel, occupancyHistory, cycleInputs });
    const options = { unitId, sourceMonth, waterRate: source.waterRate, occupancyHistory };
    if (!artifacts.has(sourceMonth)) {
      artifacts.set(sourceMonth, fitMeterRidgeArtifact(byUnit, { sourceMonth, areas, cycleMonthLabel, occupancyByUnit }));
    }
    const historyRidge = buildRidgeForecast(previous, { ...options, artifact: artifacts.get(sourceMonth) });
    return [{
      targetMonth, features: ridge.features ?? {}, sampleCount: ridge.sampleCount, actual: consumption,
      score: consumption > 0 || previous.some(row => row.validationStatus === 'VALID' && Number(row.consumption) > 0),
      historyRidge: historyRidge.predictedConsumption ?? null,
    }];
  }));
}

async function main() {
  if (positionals[0] === 'preflight') {
    const release = loadRidgeArtifact(process.env.RIDGE_FORECAST_MODEL_PATH, process.env.RIDGE_FORECAST_CUTOVER_MONTH);
    console.log(`Ridge model ${release.modelVersion} validated for source months from ${release.firstSourceMonth}.`);
    return;
  }
  if (!values.out || !/^\d{4}-(0[1-9]|1[0-2])$/.test(values.through ?? '') ||
    (values.exclude ?? []).some(month => !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))) {
    throw new Error('Specify --out FILE and --through YYYY-MM for the last verified month. Use --exclude YYYY-MM for any suspect imports.');
  }
  const areas = values.areas ? JSON.parse(readFileSync(values.areas, 'utf8')) : Object.fromEntries(
    (await pool.query('SELECT id, billable_area_sqm::float8 AS area FROM units WHERE billable_area_sqm > 0')).rows
      .map(row => [row.id, row.area]),
  );
  if (!areas || typeof areas !== 'object' || Array.isArray(areas) ||
    Object.values(areas).some(area => !Number.isFinite(area) || area <= 0)) {
    throw new Error('Verified areas must map unit IDs to positive numeric areas.');
  }
  const { rows } = await pool.query(`
    SELECT m.unit_id AS "unitId", p.period_start AS "periodStart", p.water_rate_per_cubic_m AS "waterRate",
      m.current_reading - m.previous_reading AS consumption, m.validation_status AS "validationStatus"
    FROM meter_readings m JOIN billing_periods p ON p.id = m.billing_period_id
    WHERE ${analyticsPeriodCondition('p')} AND ${ridgeObservedPeriodCondition('p')}
      AND p.period_start < ($1::date + INTERVAL '1 month')
      AND NOT (TO_CHAR(p.period_start, 'YYYY-MM') = ANY($2::text[]))
    ORDER BY m.unit_id, p.period_start`, [values.through + '-01', values.exclude ?? []]);
  const observedMonths = [...new Set(rows.filter(row => row.validationStatus === 'VALID')
    .map(row => String(row.periodStart).slice(0, 7) + '-01'))]
    .filter(month => month >= RIDGE_HISTORY_START).sort();
  const cycleMonthLabel = ridgeCycleMonthLabel();
  const [occupancyByUnit, cycleInputs] = await Promise.all([
    cycleMonthLabel ? loadOccupancyHistory(pool) : new Map(),
    loadCycleInputContext(pool, cycleMonthLabel),
  ]);
  const usableRows = buildRows(rows, areas, cycleMonthLabel, occupancyByUnit, cycleInputs);
  const excludedMonths = (values.exclude ?? []).map(month => month + '-01');
  writeFileSync(values.out, JSON.stringify({
    schemaVersion: 2, observedMonths, verifiedAreas: areas, excludedMonths, cycleMonthLabel, rows: usableRows,
  }),
    { flag: 'wx', mode: 0o600 });
  console.log(`Exported ${usableRows.length} unit-month examples from ${observedMonths.length} observed months.`);
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}

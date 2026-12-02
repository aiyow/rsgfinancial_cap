import { billAppliedSql, billTotalSql, chargePaymentsSql } from './payments.js';
import { writeAuditLog } from './audit.js';
import { selectMeterRidgeModels, forecastRebuildCutover, getRidgeRelease, meterCycleBounds, meterCycleDays, explainRidge,
  ridgeCycleMonthLabel, ridgeObservedPeriodCondition,
  RIDGE_HISTORY_START, RIDGE_MODEL_NAME } from './ridgeForecast.js';
import { loadOccupancyHistory, occupancyCycleFeatures } from './occupancyHistory.js';
import { loadCycleInputContext } from './forecastCalendar.js';
import { buildRegisteredFeatures } from './forecastFeatureRegistry.js';
import { evaluateForecastPolicy } from './forecastPolicy.js';
import { readFactorPolicy, saveForecastDetails, supportsFactorEvaluation, writeFactorReport } from './forecastMonitoring.js';

// Analytics service.
// 1. Eligible analytics periods
// 2. Usage anomaly rules
// 3. Predictive models and forecasts
// 4. Actual usage change review
// 5. Prescriptive recommendations
// 6. Forecast evaluation and baselines
// 7. Admin water guidance
// 8. Transactional forecast refresh

// #region Eligible analytics periods

// Shared visibility rule for training, evaluation, and forecast refresh.
export const analyticsPeriodCondition = (alias) => `(
  (${alias}.period_type = 'LIVE_BILLING' AND ${alias}.status IN ('FORWARDED', 'CLOSED'))
  OR (${alias}.period_type = 'HISTORICAL_ANALYTICS' AND ${alias}.readings_visible_at IS NOT NULL)
)`;

// #endregion

// #region Usage anomaly rules

// Pure anomaly calculations shared by model selection and actual-usage review.
// These calculations are pure and do not read forecast or database state.
export const usageReviewRule = {
  historyMonths: 5,
  minimumChange: 3,
  relativeChange: 0.75,
  deviationMultiplier: 3,
  zeroBaselineMinimum: 1,
  positiveMonthsBeforeZero: 3,
};

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function validNumber(value) {
  return value !== null && value !== undefined && typeof value !== 'boolean'
    && !(typeof value === 'string' && value.trim() === '') && Number.isFinite(Number(value)) && Number(value) >= 0;
}

export function classifyUsageChange(priorValues, actualConsumption) {
  if (!Array.isArray(priorValues) || priorValues.length !== usageReviewRule.historyMonths
    || priorValues.some((value) => !validNumber(value)) || !validNumber(actualConsumption)) return null;
  const values = priorValues.map(Number);
  const usualConsumption = median(values);
  const medianDeviation = median(values.map((value) => Math.abs(value - usualConsumption)));
  const changeThreshold = Math.max(usageReviewRule.minimumChange,
    usualConsumption * usageReviewRule.relativeChange, medianDeviation * usageReviewRule.deviationMultiplier);
  const actual = Number(actualConsumption);
  const change = actual - usualConsumption;
  const recent = values.slice(-usageReviewRule.positiveMonthsBeforeZero);
  // A zero already present in recent history is not a new shutdown pattern.
  if (actual === 0 && recent.some((value) => value === 0)) return null;
  const unexpectedZero = actual === 0 && usualConsumption >= usageReviewRule.zeroBaselineMinimum
    && recent.every((value) => value > 0);
  if (!unexpectedZero && Math.abs(change) <= changeThreshold) return null;
  return {
    type: unexpectedZero ? 'ZERO_AFTER_REGULAR_USE' : change > 0 ? 'USAGE_SPIKE' : 'USAGE_DROP',
    usualConsumption: Number(usualConsumption.toFixed(3)),
    actualConsumption: actual,
    change: Number(change.toFixed(3)),
    changeThreshold: Number(changeThreshold.toFixed(3)),
    priorMonthCount: values.length,
  };
}

// #endregion

// #region Predictive models and forecasts

// Keep model training bounded and preserve the five-reading eligibility rule.
const MIN_WINDOW_SIZE = 5;
const MAX_WINDOW_SIZE = 12;

function numeric(value) {
  if (value === null || value === undefined || typeof value === 'boolean'
    || (typeof value === 'string' && value.trim() === '')) return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}

export function monthIndex(value) {
  const date = new Date(value);
  return date.getUTCFullYear() * 12 + date.getUTCMonth();
}

export function nextMonthStart(value) {
  const date = new Date(value);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}

export function selectConsecutiveReadings(history, windowSize = MAX_WINDOW_SIZE) {
  if (!Array.isArray(history) || history.length === 0) return [];
  const sorted = [...history].sort((a, b) => monthIndex(a.periodStart) - monthIndex(b.periodStart));
  const segment = [];
  for (let index = sorted.length - 1; index >= 0; index -= 1) {
    const reading = sorted[index];
    const consumption = numeric(reading.consumption);
    if (reading.validationStatus !== "VALID" || consumption === null || consumption < 0) break;
    if (segment.length > 0) {
      const newer = segment[0];
      if (monthIndex(newer.periodStart) - monthIndex(reading.periodStart) !== 1) break;
    }
    segment.unshift(reading);
    if (segment.length === windowSize) break;
  }
  return segment;
}

function waterActivityShare(volumes) {
  return volumes.length > 0 ? volumes.filter(volume => volume > 0).length / volumes.length : null;
}

export const waterHeadcountReference = Object.freeze({
  low: 80,
  high: 150,
  sourceName: 'Metro Midsayap Water District guidance',
  sourceUrl: 'https://metromidsayap-water.gov.ph/wp-content/uploads/2023/03/URR-2023-March-2023.pdf#page=22',
});

function estimateWaterHeadcount(readings, cycleMonthLabel) {
  if (!readings.length) return null;
  const days = readings.reduce((total, row) => total + meterCycleDays(monthIndex(row.periodStart), cycleMonthLabel ?? 'closing'), 0);
  if (!days) return null;
  const cubicMeters = readings.reduce((total, row) => total + Number(row.consumption), 0);
  const litersPerDay = (cubicMeters * 1000) / days;
  const { low, high } = waterHeadcountReference;
  return {
    litersPerDay,
    equivalentResidents: litersPerDay / ((low + high) / 2),
    range: litersPerDay >= low ? {
      min: Math.max(1, Math.floor(litersPerDay / high)),
      max: Math.ceil(litersPerDay / low),
    } : null,
  };
}

export async function loadWaterActivityEstimates(client, cycleMonthLabel = ridgeCycleMonthLabel()) {
  const firstMonth = '2025-06-01';
  const lastMonth = '2025-12-01';
  const [units, readings] = await Promise.all([
    client.query('SELECT id, unit_number AS "unitNumber" FROM units ORDER BY unit_number'),
    client.query(`
      SELECT m.unit_id AS "unitId", p.period_start AS "periodStart",
        m.current_reading - m.previous_reading AS consumption, m.validation_status AS "validationStatus"
      FROM meter_readings m JOIN billing_periods p ON p.id = m.billing_period_id
      WHERE p.period_type = 'HISTORICAL_ANALYTICS' AND ${analyticsPeriodCondition('p')}
        AND ${ridgeObservedPeriodCondition('p')} AND p.period_start >= $1 AND p.period_start < $2
      ORDER BY p.period_start`, [RIDGE_HISTORY_START, lastMonth]),
  ]);
  const byUnit = new Map(units.rows.map(unit => [String(unit.id), []]));
  for (const reading of readings.rows) byUnit.get(String(reading.unitId))?.push(reading);

  const months = [];
  for (let month = firstMonth; month <= lastMonth; month = nextMonthStart(month)) {
    const target = monthIndex(month);
    const rows = units.rows.map(unit => {
      const previous = byUnit.get(String(unit.id)).filter(reading => monthIndex(reading.periodStart) < target);
      const recent = previous.length && monthIndex(previous.at(-1).periodStart) === target - 1
        ? selectConsecutiveReadings(previous, 3) : [];
      const activityShare = waterActivityShare(recent.map(reading => Number(reading.consumption)));
      return { unitId: unit.id, unitNumber: unit.unitNumber, cyclesObserved: recent.length,
        signal: activityShare === null ? 'INSUFFICIENT_DATA' : activityShare > 0 ? 'WATER_ACTIVITY' : 'NO_WATER_ACTIVITY',
        headcount: estimateWaterHeadcount(recent, cycleMonthLabel) };
    });
    months.push({ month, rows });
  }
  return months;
}

export function buildRidgeFeatures(history, {
  unitId, sourceMonth, area, minWindow = MIN_WINDOW_SIZE, cycleMonthLabel, occupancyHistory, cycleInputs,
}) {
  const source = monthIndex(sourceMonth);
  const first = monthIndex(RIDGE_HISTORY_START);
  const available = history.filter(row => {
    const month = monthIndex(row.periodStart);
    return month >= first && month <= source;
  });
  const sourceReading = available.find(row => monthIndex(row.periodStart) === source);
  if (sourceReading && sourceReading.validationStatus !== 'VALID') {
    return { status: 'FLAGGED_READING', reason: 'The latest meter reading requires review.', sampleCount: 0 };
  }
  const selected = sourceReading ? selectConsecutiveReadings(available) : [];
  const sampleCount = selected.length;
  if (sampleCount < minWindow) {
    return { status: 'INSUFFICIENT_DATA', sampleCount,
      reason: `${sampleCount} of ${minWindow} required consecutive valid months are available through the source month.` };
  }
  const six = selected.slice(-6);
  const volumes = six.map(row => Number(row.consumption));
  const recent = volumes.slice(-3);
  const priorYearMonth = source + 1 - 12;
  const lastYear = available.find(row => row.validationStatus === 'VALID' &&
    monthIndex(row.periodStart) === priorYearMonth);
  const lastYearUsage = numeric(lastYear?.consumption);
  const lag12 = lastYearUsage !== null && lastYearUsage >= 0 ? lastYearUsage : null;
  const targetAngle = 2 * Math.PI * ((source + 1) % 12) / 12;
  const cycleDays = meterCycleDays(source + 1, cycleMonthLabel);
  const dailyFeatures = {};
  if (cycleDays !== null) {
    const days = six.map(row => meterCycleDays(monthIndex(row.periodStart), cycleMonthLabel));
    const dailyRates = volumes.map((volume, index) => volume / days[index]);
    Object.assign(dailyFeatures, {
      cycle_days: cycleDays,
      daily_lag_1: dailyRates.at(-1),
      daily_lag_2: dailyRates.at(-2),
      daily_mean_3: (recent[0] + recent[1] + recent[2]) / (days.at(-1) + days.at(-2) + days.at(-3)),
      daily_lag_12: lag12 === null ? null : lag12 / meterCycleDays(priorYearMonth, cycleMonthLabel),
      daily_median_6: dailyRates.length === 6 ? median(dailyRates) : null,
    });
  }
  const features = {
    unitId: String(unitId),
    lag_1: recent[2],
    mean_3: (recent[0] + recent[1] + recent[2]) / 3,
    lag_2: recent[1],
    area: Number.isFinite(area) && area > 0 ? area : null,
    month_sin: Math.sin(targetAngle),
    month_cos: Math.cos(targetAngle),
    lag_12: lag12,
    median_6: volumes.length === 6 ? median(volumes) : null,
    ...dailyFeatures,
    ...occupancyCycleFeatures(occupancyHistory, source + 1, cycleMonthLabel, Boolean(cycleInputs)),
  };
  if (cycleInputs) {
    const calendar = cycleInputs(source + 1);
    const usage = selected.map(row => Number(row.consumption));
    const lastZero = usage.lastIndexOf(0);
    const activity = waterActivityShare(recent);
    const headcount = estimateWaterHeadcount(six.slice(-3), cycleMonthLabel)?.equivalentResidents;
    const knownHeadcount = features.headcount_known === 1 && Number.isFinite(features.avg_headcount);
    const knownTenure = features.move_in_known === 1 && Number.isFinite(features.months_since_move_in);
    const typical = median(usage.slice(-5));
    const weighted = usage.reduce((sum, value) => sum * 0.5 + value, 0) / (2 * (1 - 0.5 ** usage.length));
    Object.assign(features, buildRegisteredFeatures({
      ...features, ...calendar, recent_water_activity: activity, estimated_headcount: headcount,
      recent_median: typical, weighted_usage: weighted, window_mean: usage.reduce((a, b) => a + b, 0) / usage.length,
      cycle_adjusted_usage: cycleDays === null ? null : cycleDays * recent.reduce((sum, value, i) =>
        sum + value / meterCycleDays(source - 2 + i, cycleMonthLabel), 0) / 3,
      occupancy_input: features.occupied_ratio ?? activity, occupancy_verified: Number(Number.isFinite(features.occupied_ratio)),
      headcount_input: knownHeadcount ? features.avg_headcount : headcount, headcount_verified: Number(knownHeadcount),
      tenure_input: knownTenure ? Math.min(24, features.months_since_move_in) : usage.length - lastZero - 1,
      tenure_verified: Number(knownTenure), annual_input: lag12 ?? typical, annual_observed: Number(lag12 !== null),
      break_input: calendar.academic_break_days ?? calendar.holiday_days, break_known: Number(Number.isFinite(calendar.academic_break_days)),
    }));
  }
  return { status: 'READY', sampleCount, features };
}

export function buildRidgeForecast(history, { unitId, sourceMonth, waterRate, artifact, occupancyHistory, cycleInputs, trackDetails }) {
  const readings = artifact?.excludedMonths?.length
    ? history.filter(row => !artifact.excludedMonths.includes(String(row.periodStart).slice(0, 7) + '-01'))
    : history;
  const status = buildRidgeFeatures(readings, { unitId, sourceMonth, area: artifact?.verifiedAreas?.[String(unitId)],
    cycleMonthLabel: artifact?.cycleMonthLabel, occupancyHistory, cycleInputs });
  if (status.status !== 'READY') return { ...status, modelName: RIDGE_MODEL_NAME };
  const explanation = artifact && explainRidge(status.features, artifact.models, Boolean(trackDetails));
  const result = explanation?.prediction;
  if (!Number.isFinite(result)) {
    return { status: 'INSUFFICIENT_DATA', sampleCount: status.sampleCount, modelName: RIDGE_MODEL_NAME,
      reason: 'The Ridge Regression model is unavailable.' };
  }
  const predictedConsumption = Number(result.toFixed(3));
  const estimatedWaterCharge = Number((predictedConsumption * (numeric(waterRate) ?? 0)).toFixed(2));
  // Match the persisted precision so an unusable estimate cannot interrupt billing.
  if (predictedConsumption >= 1e9 || !Number.isFinite(estimatedWaterCharge) || Math.abs(estimatedWaterCharge) >= 1e10) {
    return { status: 'INSUFFICIENT_DATA', sampleCount: status.sampleCount, modelName: RIDGE_MODEL_NAME,
      reason: 'Ridge Regression did not produce a usable estimate.' };
  }
  const preferred = artifact.models[0];
  const fallback = trackDetails && explanation.model !== preferred;
  const missingPreferredInputs = fallback ? preferred.features.filter(term => term.name !== 'unitId' &&
    !Number.isFinite(status.features[term.name])).map(term => term.name) : [];
  if (fallback && preferred.dailyRate && !(status.features.cycle_days > 0)) missingPreferredInputs.push('cycle_days');
  return {
    status: 'READY',
    sampleCount: status.sampleCount,
    predictedConsumption,
    estimatedWaterCharge,
    modelName: RIDGE_MODEL_NAME,
    reason: `Ridge Regression model ${artifact.modelVersion}.`,
    ...(trackDetails ? { details: {
      version: explanation.model === artifact.models[0] && artifact.report?.active.id !== 'existing'
        ? artifact.report?.active.version || artifact.modelVersion : artifact.modelVersion,
      features: explanation.model.features.map(term => term.name), alpha: explanation.model.alpha,
      trainingRows: explanation.model.trainingRows ?? null, trainedAt: artifact.trainedAt ?? null,
      trainedThrough: artifact.trainedThroughMonth ?? sourceMonth, intercept: explanation.model.intercept,
      multiplier: explanation.multiplier, contributions: explanation.contributions,
      ...(explanation.model.logScale ? { logScale: true } : {}),
      ...(fallback ? { fallback, missingPreferredInputs: [...new Set(missingPreferredInputs)] } : {}),
    } } : {}),
  };
}

export function fitMeterRidgeArtifact(historyByUnit, {
  sourceMonth, areas = {}, excludedMonths = [], localPreview = false, cycleMonthLabel = null,
  occupancyByUnit = new Map(), cycleInputs, compareFactors = false, incumbent = null, locked = false,
}) {
  const excluded = new Set(excludedMonths);
  const examples = [];
  for (const [unitId, history] of historyByUnit) {
    const eligible = history.filter(row => row.periodStart >= RIDGE_HISTORY_START && row.periodStart <= sourceMonth &&
      !excluded.has(row.periodStart.slice(0, 7) + '-01'));
    for (let index = 3; index < eligible.length; index += 1) {
      const actual = numeric(eligible[index].consumption);
      const prior = eligible[index - 1];
      if (eligible[index].validationStatus !== 'VALID' || actual === null || actual < 0 ||
          monthIndex(eligible[index].periodStart) !== monthIndex(prior.periodStart) + 1) continue;

      // Shorter training examples let the first five-month source use a fitted model.
      // The forecast itself still needs five consecutive readings for the unit.
      const previous = eligible.slice(Math.max(0, index - MAX_WINDOW_SIZE), index);
      const { features, sampleCount } = buildRidgeFeatures(previous, {
        unitId, sourceMonth: prior.periodStart, area: areas[unitId], minWindow: 3, cycleMonthLabel,
        occupancyHistory: occupancyByUnit.get(String(unitId)), cycleInputs,
      });
      if (features) examples.push({
        ...features, actual, targetMonth: eligible[index].periodStart.slice(0, 7) + '-01',
        score: sampleCount >= MIN_WINDOW_SIZE && (actual > 0 || eligible.slice(0, index)
          .some(row => row.validationStatus === 'VALID' && Number(row.consumption) > 0)),
      });
    }
  }
  const mode = localPreview ? 'local-preview' : 'meter-history';
  const legacy = selectMeterRidgeModels(examples);
  const result = compareFactors ? evaluateForecastPolicy(examples, legacy.models, incumbent, { locked }) : legacy;
  return {
    ...result, verifiedAreas: areas, excludedMonths, cycleMonthLabel,
    ...(compareFactors ? { trainedAt: new Date().toISOString() } : {}),
    modelVersion: `${mode}-through-${sourceMonth}`,
  };
}

export function calculateAccuracy(rows, { round = true } = {}) {
  const evaluated = (rows || []).filter((row) => {
    const predicted = numeric(row.predictedConsumption);
    const actual = numeric(row.actualConsumption);
    return predicted !== null && predicted >= 0 && actual !== null && actual >= 0;
  });
  if (evaluated.length === 0) return { evaluatedCount: 0, mae: null, rmse: null, wape: null, accuracy: null };
  const errors = evaluated.map((row) => Math.abs(Number(row.predictedConsumption) - Number(row.actualConsumption)));
  const actualTotal = evaluated.reduce((sum, row) => sum + Number(row.actualConsumption), 0);
  const mae = errors.reduce((sum, error) => sum + error, 0) / errors.length;
  const rmse = Math.sqrt(errors.reduce((sum, error) => sum + (error ** 2), 0) / errors.length);
  const wape = actualTotal > 0 ? errors.reduce((sum, error) => sum + error, 0) / actualTotal : null;
  const rounded = (value, digits) => round ? Number(value.toFixed(digits)) : value;
  return {
    evaluatedCount: evaluated.length,
    mae: rounded(mae, 3),
    rmse: rounded(rmse, 3),
    wape: wape === null ? null : rounded(wape * 100, 2),
    accuracy: wape === null ? null : rounded(Math.max(0, 1 - wape) * 100, 2),
  };
}

async function getForecastPolicyContext(client, ridge) {
  const compareFactors = await supportsFactorEvaluation(client);
  const cycleMonthLabel = ridge?.artifact?.cycleMonthLabel ?? ridgeCycleMonthLabel();
  return {
    compareFactors, cycleMonthLabel,
    occupancyByUnit: cycleMonthLabel ? await loadOccupancyHistory(client) : new Map(),
    cycleInputs: compareFactors ? await loadCycleInputContext(client, cycleMonthLabel) : null,
  };
}

export async function regenerateForecasts(client, billingPeriodId, {
  ridge = getRidgeRelease(), context = null, preserveIfUnchanged = false,
} = {}) {
  const periodResult = await client.query(
    `SELECT id, period_start AS "periodStart", water_rate_per_cubic_m AS "waterRate"
    FROM billing_periods p WHERE id = $1 AND ${analyticsPeriodCondition('p')}`,
    [billingPeriodId],
  );
  const period = periodResult.rows[0];
  const cutoff = forecastRebuildCutover(ridge);
  if (!period || (cutoff && monthIndex(period.periodStart) < monthIndex(cutoff))) return;

  const readingsResult = await client.query(
    `SELECT m.unit_id AS "unitId", p.period_start AS "periodStart",
    m.current_reading - m.previous_reading AS consumption,
    m.validation_status AS "validationStatus"
    FROM meter_readings m
    JOIN billing_periods p ON p.id = m.billing_period_id
    WHERE p.period_start <= $1 AND ${analyticsPeriodCondition('p')}
      AND ${ridgeObservedPeriodCondition('p')} AND p.period_start >= '${RIDGE_HISTORY_START}'
    ORDER BY m.unit_id, p.period_start`,
    [period.periodStart],
  );
  const unitsResult = await client.query("SELECT id, billable_area_sqm::float8 AS area FROM units ORDER BY id");
  const historyByUnit = new Map();
  for (const reading of readingsResult.rows) {
    const key = Number(reading.unitId);
    if (!historyByUnit.has(key)) historyByUnit.set(key, []);
    historyByUnit.get(key).push(reading);
  }

  let artifact = ridge?.artifact;
  const { compareFactors, cycleMonthLabel, occupancyByUnit, cycleInputs } = context ?? await getForecastPolicyContext(client, ridge);
  const historyFit = !ridge || (ridge.localPreview &&
      (!artifact || monthIndex(period.periodStart) < monthIndex(artifact.firstSourceMonth)));
  let report;
  if (historyFit || compareFactors) {
    const incumbent = compareFactors && historyFit ? await readFactorPolicy(client, period.periodStart) : null;
    const fitted = fitMeterRidgeArtifact(historyByUnit, {
      sourceMonth: period.periodStart,
      areas: Object.fromEntries(unitsResult.rows.filter(unit => unit.area > 0).map(unit => [unit.id, unit.area])),
      excludedMonths: artifact?.excludedMonths, localPreview: ridge?.localPreview,
      cycleMonthLabel, occupancyByUnit, cycleInputs, compareFactors, incumbent, locked: !historyFit,
    });
    if (historyFit) artifact = fitted;
    report = fitted.report;
    if (report && !historyFit) {
      report.active = { id: 'approved_artifact', fields: artifact?.models[0]?.features.map(term => term.name) ?? [],
        alpha: artifact?.models[0]?.alpha ?? null, version: artifact?.modelVersion ?? null };
    }
    if (report) await writeFactorReport(client, billingPeriodId, period.periodStart, report);
  }
  if (preserveIfUnchanged && !report?.promoted) {
    const { rows: [saved] } = await client.query('SELECT EXISTS (SELECT 1 FROM billing_forecasts WHERE based_on_period_id=$1) AS present', [billingPeriodId]);
    if (saved?.present) return { report, preserved: true };
  }

  await client.query("DELETE FROM billing_forecasts WHERE based_on_period_id = $1", [billingPeriodId]);
  const forecastMonth = nextMonthStart(period.periodStart);
  const details = [];
  const forecasts = unitsResult.rows.map(unit => {
    const history = historyByUnit.get(Number(unit.id)) || [];
    const options = { unitId: unit.id, waterRate: period.waterRate, sourceMonth: period.periodStart };
    const forecast = buildRidgeForecast(history, { ...options, artifact, occupancyHistory: occupancyByUnit.get(String(unit.id)),
      cycleInputs, trackDetails: compareFactors });
    if (forecast.details) details.push({ unitId: unit.id, details: forecast.details });
    return { unit_id: unit.id, predicted_consumption: forecast.predictedConsumption ?? null,
      estimated_water_charge: forecast.estimatedWaterCharge ?? null, sample_count: forecast.sampleCount,
      forecast_status: forecast.status, status_reason: forecast.reason };
  });
  if (forecasts.length) {
    await client.query(
      `INSERT INTO billing_forecasts
        (unit_id, based_on_period_id, forecast_for_month, predicted_consumption,
        estimated_water_charge, model_name, sample_count, slope, intercept, forecast_status, status_reason)
       SELECT f.unit_id, $1, $2, f.predicted_consumption, f.estimated_water_charge,
         $3, f.sample_count, NULL, NULL, f.forecast_status, f.status_reason
       FROM jsonb_to_recordset($4::jsonb) AS f(unit_id bigint, predicted_consumption numeric,
         estimated_water_charge numeric, sample_count integer, forecast_status varchar, status_reason text)`,
      [billingPeriodId, forecastMonth, RIDGE_MODEL_NAME, JSON.stringify(forecasts)],
    );
  }
  if (compareFactors) await saveForecastDetails(client, billingPeriodId, details);
  return { report, preserved: false };
}

export async function regenerateForecastsFromPeriod(client, billingPeriodId) {
  const periods = await client.query(
    `SELECT id FROM billing_periods p
    WHERE period_start >= (SELECT period_start FROM billing_periods WHERE id = $1)
        AND ${analyticsPeriodCondition('p')}
        AND ($2::date IS NULL OR period_start >= $2::date)
    ORDER BY period_start`,
    [billingPeriodId, forecastRebuildCutover()],
  );
  if (!periods.rows.length) return;
  const ridge = getRidgeRelease();
  const context = await getForecastPolicyContext(client, ridge);
  for (const period of periods.rows) await regenerateForecasts(client, period.id, { ridge, context });
}

export function forecastOccupancyBaseline(first, label = ridgeCycleMonthLabel()) {
  if (!first) return null;
  const cycle = meterCycleBounds(monthIndex(first), label);
  return cycle ? new Date(cycle.opening).toISOString().slice(0, 10) : first;
}

export async function reevaluateLatestForecast(pool, actorUserId = null) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (!await supportsFactorEvaluation(client)) throw Object.assign(new Error('Apply the forecast factor migration first.'), { status: 409 });
    const { rows: [period] } = await client.query(`SELECT p.id FROM billing_periods p WHERE ${analyticsPeriodCondition('p')}
      AND ${ridgeObservedPeriodCondition('p')} AND ($1::date IS NULL OR p.period_start >= $1)
      ORDER BY p.period_start DESC LIMIT 1 FOR UPDATE`, [forecastRebuildCutover()]);
    const result = period ? await regenerateForecasts(client, period.id, { preserveIfUnchanged: true }) : null;
    if (actorUserId && period) {
      await writeAuditLog({ client, actorUserId, entityName: 'ANALYTICS', action: 'EVALUATE_FORECAST_FACTORS',
        newValues: { sourcePeriodId: period.id, active: result?.report?.active?.id, preserved: result?.preserved } });
    }
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

// #endregion

// #region Actual usage change review

export function detectUsageChange(history, sourceMonth, actualConsumption) {
  const training = (history || []).filter((row) => monthIndex(row.periodStart) <= monthIndex(sourceMonth));
  const selected = selectConsecutiveReadings(training, usageReviewRule.historyMonths);
  if (selected.length < usageReviewRule.historyMonths
    || monthIndex(selected.at(-1).periodStart) !== monthIndex(sourceMonth)) return null;
  return classifyUsageChange(selected.map((row) => row.consumption), actualConsumption);
}

function totals(rows) {
  return {
    actualConsumption: Number(rows.reduce((sum, row) => sum + Number(row.actualConsumption), 0).toFixed(3)),
    absoluteError: Number(rows.reduce((sum, row) => sum + Math.abs(Number(row.predictedConsumption) - Number(row.actualConsumption)), 0).toFixed(3)),
  };
}

// The caller supplies exactly the valid pairs used for overall evaluation.
export function summarizeUsageReview(paired, byUnit) {
  const typical = [];
  const alerts = [];
  const alertPairs = [];
  const totalError = paired.reduce((sum, row) => sum + Math.abs(Number(row.predictedConsumption) - Number(row.actualConsumption)), 0);
  for (const row of paired) {
    const change = detectUsageChange(byUnit.get(String(row.unitId)) || [], row.basedOnPeriodStart, row.actualConsumption);
    if (!change) {
      typical.push(row);
      continue;
    }
    const absoluteError = Math.abs(Number(row.predictedConsumption) - Number(row.actualConsumption));
    alertPairs.push(row);
    alerts.push({ ...change, unitId: row.unitId, unitNumber: row.unitNumber,
      forecastForMonth: row.forecastForMonth, predictedConsumption: Number(row.predictedConsumption),
      absoluteError: Number(absoluteError.toFixed(3)),
      errorShare: totalError > 0 ? Number((absoluteError / totalError * 100).toFixed(2)) : 0,
    });
  }
  const alertError = alertPairs.reduce((sum, row) => sum + Math.abs(Number(row.predictedConsumption) - Number(row.actualConsumption)), 0);
  return {
    rule: usageReviewRule,
    alertCount: alerts.length,
    alerts: alerts.sort((a, b) => b.absoluteError - a.absoluteError || String(a.unitId).localeCompare(String(b.unitId))),
    alertErrorShare: totalError > 0 ? Number((alertError / totalError * 100).toFixed(2)) : 0,
    alertTotals: totals(alertPairs),
    typicalMetrics: calculateAccuracy(typical),
    typicalTotals: totals(typical),
    typicalBaselines: {
      lastMonth: calculateAccuracy(typical.map((row) => ({ ...row, predictedConsumption: row.baselines.lastMonth }))),
      recentAverage: calculateAccuracy(typical.map((row) => ({ ...row, predictedConsumption: row.baselines.recentAverage }))),
    },
  };
}

// #endregion

// #region Prescriptive recommendations

const ACTIVE_STATUSES = ['OPEN', 'VIEWED'];
export const HIGH_USAGE_THRESHOLD = 0.15;
export const VACANT_USAGE_THRESHOLD = 1;
export const EARLY_MONITORING_PERCENT = 0.9;

export const RECOMMENDATION_TYPES = {
  REVIEW_METER_READING: 'REVIEW_METER_READING',
  COLLECT_MORE_HISTORY: 'COLLECT_MORE_HISTORY',
  CHECK_HIGH_USAGE: 'CHECK_HIGH_USAGE',
  VACANT_UNIT_USAGE: 'VACANT_UNIT_USAGE',
  RISING_CONSUMPTION: 'RISING_CONSUMPTION',
  PAYMENT_REMINDER: 'PAYMENT_REMINDER',
  MONITOR_HIGH_USAGE: 'MONITOR_HIGH_USAGE',
  MONITOR_USAGE: 'MONITOR_USAGE',
};

export function isResidentVisibleRecommendation(type) {
  return [
    RECOMMENDATION_TYPES.CHECK_HIGH_USAGE,
    RECOMMENDATION_TYPES.RISING_CONSUMPTION,
    RECOMMENDATION_TYPES.PAYMENT_REMINDER,
    RECOMMENDATION_TYPES.MONITOR_HIGH_USAGE,
    RECOMMENDATION_TYPES.MONITOR_USAGE,
  ].includes(type);
}

function number(value) {
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function rounded(value, decimals = 3) {
  return Number(Number(value).toFixed(decimals));
}

function latestReading(history) {
  return [...(history || [])].sort((left, right) => String(left.periodStart).localeCompare(String(right.periodStart))).at(-1);
}

function action(recommendationType, priority, condition, message, evidence = {}) {
  return { recommendationType, priority, message, evidence: { condition, ...evidence } };
}

function daysUntil(date, today = new Date()) {
  if (!date) return null;
  const due = new Date(`${String(date).slice(0, 10)}T00:00:00Z`);
  const current = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  return Math.round((due - current) / 86400000);
}

export function buildPrescriptiveRecommendations({ forecast, history = [], context = {} }) {
  if (!forecast) return [];
  const latest = latestReading(history);
  if (forecast.status === 'FLAGGED_READING' || latest?.validationStatus === 'FLAGGED') {
    return [action(
      RECOMMENDATION_TYPES.REVIEW_METER_READING,
      'HIGH',
      'The latest meter reading is unusually high, lower than the previous reading, or breaks the expected sequence.',
      'Ask the Billing Associate to recheck the meter reading and upload a meter photo before it is used for billing or forecasting.',
      { reason: forecast.reason || latest?.validationNotes || 'The latest meter reading needs review.', latestPeriod: latest?.periodStart || null },
    )];
  }

  const recommendations = [];
  const validThree = selectConsecutiveReadings(history, 3);
  const latestConsumption = number(latest?.consumption);
  const positiveBaseline = validThree
    .map((reading) => number(reading.consumption))
    .filter((consumption) => consumption !== null && consumption > 0);
  const positiveBaselineCount = positiveBaseline.length;
  const zeroReadingCount = validThree.filter((reading) => number(reading.consumption) === 0).length;
  const positiveBaselineAverage = positiveBaselineCount
    ? positiveBaseline.reduce((sum, consumption) => sum + consumption, 0) / positiveBaselineCount
    : null;

  if (forecast.status === 'INSUFFICIENT_DATA' &&
      (forecast.sampleCount == null || Number(forecast.sampleCount) < MIN_WINDOW_SIZE)) {
    const validWindow = selectConsecutiveReadings(history, MIN_WINDOW_SIZE);
    const sampleCount = Math.min(Number(forecast.sampleCount ?? validWindow.length) || 0, MIN_WINDOW_SIZE);
    const missingMonths = Math.max(MIN_WINDOW_SIZE - sampleCount, 1);
    recommendations.push(action(
      RECOMMENDATION_TYPES.COLLECT_MORE_HISTORY,
      'LOW',
      `Only ${sampleCount} of the required ${MIN_WINDOW_SIZE} consecutive valid monthly readings are available.`,
      `Record ${missingMonths} more consecutive valid monthly meter reading${missingMonths === 1 ? '' : 's'} before relying on a forecast.`,
      { sampleCount, missingMonths, requiredMonths: MIN_WINDOW_SIZE },
    ));
  }

  if (validThree.length === 3 && validThree.every((reading, index) => index === 0
    || number(reading.consumption) > number(validThree[index - 1].consumption))) {
    recommendations.push(action(
      RECOMMENDATION_TYPES.RISING_CONSUMPTION,
      'LOW',
      'Three consecutive valid monthly readings show rising water consumption.',
      'Notify the resident and recommend water-saving actions while monitoring the next meter reading.',
      { periods: validThree.map((reading) => reading.periodStart), values: validThree.map((reading) => rounded(reading.consumption)) },
    ));
  }

  if (context.occupancyStatus === 'VACANT' && latestConsumption !== null && latestConsumption > VACANT_USAGE_THRESHOLD) {
    recommendations.push(action(
      RECOMMENDATION_TYPES.VACANT_UNIT_USAGE,
      'HIGH',
      `Unit is marked vacant but recorded ${rounded(latestConsumption)} m3 of water use (threshold: ${VACANT_USAGE_THRESHOLD} m3).`,
      'Request a physical inspection for leaks, unauthorized use, or an incorrect occupancy status.',
      { latestConsumption: rounded(latestConsumption), threshold: VACANT_USAGE_THRESHOLD },
    ));
  }

  if (forecast.status === 'READY' && validThree.length === 3) {
    const predicted = number(forecast.predictedConsumption);
    if (predicted !== null && positiveBaselineCount >= 2 && positiveBaselineAverage > 0) {
      const increasePercent = rounded(((predicted - positiveBaselineAverage) / positiveBaselineAverage) * 100, 2);
      if (predicted >= positiveBaselineAverage * (1 + HIGH_USAGE_THRESHOLD)) {
        recommendations.push(action(
          RECOMMENDATION_TYPES.CHECK_HIGH_USAGE,
          'HIGH',
          `Forecast is ${Math.round(increasePercent)}% above the unit's recent positive-consumption average.`,
          'Check toilet flushes, faucets, showerheads, and visible leaks; confirm that the meter has no unusual use.',
          {
            predictedConsumption: rounded(predicted),
            recentAverage: rounded(positiveBaselineAverage),
            positiveBaselineCount,
            zeroReadingCount,
            baselineMethod: 'POSITIVE_READINGS_ONLY',
            increasePercent,
            thresholdPercent: HIGH_USAGE_THRESHOLD * 100,
          },
        ));
      } else {
        const recentHigh = Math.max(...validThree.map((reading) => number(reading.consumption) || 0));
        if (recentHigh > 0 && predicted >= recentHigh * EARLY_MONITORING_PERCENT) {
          recommendations.push(action(
            RECOMMENDATION_TYPES.MONITOR_HIGH_USAGE,
            'LOW',
            `Forecast is near the unit's usual high-consumption level of ${rounded(recentHigh)} m3.`,
            'Encourage early monitoring and water-saving actions before the next meter reading.',
            {
              predictedConsumption: rounded(predicted),
              recentHigh: rounded(recentHigh),
              recentAverage: rounded(positiveBaselineAverage),
              positiveBaselineCount,
              zeroReadingCount,
              baselineMethod: 'POSITIVE_READINGS_ONLY',
              monitoringPercent: EARLY_MONITORING_PERCENT * 100,
            },
          ));
        }
      }
    }
  }

  const remainingBalance = number(context.remainingBalance);
  const days = daysUntil(context.dueDate, context.today);
  if (remainingBalance !== null && remainingBalance > 0 && days !== null && days >= 0 && days <= 5) {
    recommendations.push(action(
      RECOMMENDATION_TYPES.PAYMENT_REMINDER,
      'LOW',
      `An unpaid balance of PHP ${rounded(remainingBalance, 2).toFixed(2)} is due in ${days} day${days === 1 ? '' : 's'}.`,
      'Send an in-app payment reminder to the assigned payer with the due date and remaining balance.',
      { remainingBalance: rounded(remainingBalance, 2), dueDate: context.dueDate, daysUntilDue: days, chargePayments: context.chargePayments },
    ));
  }

  if (recommendations.length === 0) {
    const recentValues = validThree.map((reading) => rounded(reading.consumption));
    const recentAverage = positiveBaselineAverage === null ? null : rounded(positiveBaselineAverage);
    const previousConsumption = validThree.length > 1 ? number(validThree.at(-2).consumption) : null;
    const monthChangePercent = previousConsumption && latestConsumption !== null
      ? rounded(((latestConsumption - previousConsumption) / previousConsumption) * 100, 2)
      : null;
    const hasForecast = forecast.status === 'READY' && number(forecast.predictedConsumption) !== null;
    const condition = forecast.status === 'INSUFFICIENT_DATA'
      ? 'More valid monthly readings are needed before a reliable forecast can be made.'
      : positiveBaselineCount < 2
        ? 'Recent readings include zero-consumption months, so a reliable percentage comparison is not available yet.'
      : 'No high-usage, rising-consumption, or payment warning threshold is currently active.';
    const message = forecast.status === 'INSUFFICIENT_DATA'
      ? 'Continue recording monthly meter readings so the system can produce a reliable forecast.'
      : positiveBaselineCount < 2
        ? 'Continue recording monthly readings until at least two positive consumption readings are available.'
      : 'Water use is currently within the monitoring thresholds. Continue checking the next monthly meter reading.';
    recommendations.push(action(
      RECOMMENDATION_TYPES.MONITOR_USAGE,
      'LOW',
      condition,
      message,
      {
        latestConsumption: latestConsumption === null ? null : rounded(latestConsumption),
        recentAverage,
        predictedConsumption: hasForecast ? rounded(forecast.predictedConsumption) : null,
        monthChangePercent,
        recentValues,
        positiveBaselineCount,
        zeroReadingCount,
        baselineMethod: 'POSITIVE_READINGS_ONLY',
        forecastStatus: forecast.status,
      },
    ));
  }
  return recommendations;
}

export async function ensurePrescriptiveAnalyticsSchema(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS prescriptive_recommendations (
      id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
      unit_id BIGINT NOT NULL REFERENCES units(id) ON DELETE CASCADE,
      based_on_period_id BIGINT NOT NULL REFERENCES billing_periods(id) ON DELETE CASCADE,
      forecast_id BIGINT NULL REFERENCES billing_forecasts(id) ON DELETE SET NULL,
      recommendation_type VARCHAR(50) NOT NULL,
      priority VARCHAR(20) NOT NULL CHECK (priority IN ('HIGH', 'LOW')),
      status VARCHAR(20) NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'VIEWED', 'SUPERSEDED')),
      message VARCHAR(500) NOT NULL,
      evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
      resident_visible_at TIMESTAMPTZ NULL,
      resident_visible_by BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (unit_id, based_on_period_id, recommendation_type)
    )
  `);
  await client.query('CREATE INDEX IF NOT EXISTS prescriptive_recommendations_active_idx ON prescriptive_recommendations(status, priority, updated_at DESC)');
  await client.query('CREATE INDEX IF NOT EXISTS prescriptive_recommendations_resident_idx ON prescriptive_recommendations(unit_id, resident_visible_at DESC) WHERE resident_visible_at IS NOT NULL');
}

async function supersedeInactiveRecommendations(client, latestPeriodId, desiredKeys, supersedeOlderPeriods) {
  const existing = await client.query(
    `SELECT id, unit_id AS "unitId", based_on_period_id AS "basedOnPeriodId", recommendation_type AS "recommendationType"
     FROM prescriptive_recommendations WHERE status = ANY($1::varchar[])`,
    [ACTIVE_STATUSES],
  );
  const obsolete = existing.rows.filter(item => {
    const isLatest = String(item.basedOnPeriodId) === String(latestPeriodId);
    const key = `${item.unitId}:${item.basedOnPeriodId}:${item.recommendationType}`;
    return isLatest ? !desiredKeys.has(key) : supersedeOlderPeriods;
  });
  if (obsolete.length) {
    await client.query("UPDATE prescriptive_recommendations SET status = 'SUPERSEDED', updated_at = NOW() WHERE id = ANY($1::bigint[])", [obsolete.map(item => item.id)]);
  }
}

export async function regeneratePrescriptiveRecommendations(client, options = {}) {
  await ensurePrescriptiveAnalyticsSchema(client);
  const generatedPeriodId = options.generatedPeriodId ? Number(options.generatedPeriodId) : null;
  const periodResult = await client.query(
    `SELECT p.id, p.period_start AS "periodStart", p.status
     FROM billing_periods p WHERE p.period_type = 'LIVE_BILLING' AND ${analyticsPeriodCondition('p')}
       AND EXISTS (SELECT 1 FROM billing_forecasts f WHERE f.based_on_period_id = p.id)
       AND ($1::bigint IS NULL OR p.id = $1)
     ORDER BY p.period_start DESC LIMIT 1`,
    [generatedPeriodId],
  );
  const period = periodResult.rows[0];
  if (!period) return [];
  const [forecastsResult, historyResult, billsResult] = await Promise.all([
    client.query(
      `SELECT f.id AS "forecastId", f.unit_id AS "unitId", f.forecast_status AS status,
        f.status_reason AS reason, f.sample_count AS "sampleCount", f.predicted_consumption AS "predictedConsumption",
        u.occupancy_status AS "occupancyStatus"
       FROM billing_forecasts f JOIN units u ON u.id = f.unit_id WHERE f.based_on_period_id = $1`,
      [period.id],
    ),
    client.query(
      `SELECT m.unit_id AS "unitId", p.period_start AS "periodStart", m.current_reading - m.previous_reading AS consumption,
        m.validation_status AS "validationStatus", m.validation_notes AS "validationNotes"
       FROM meter_readings m JOIN billing_periods p ON p.id = m.billing_period_id
       WHERE p.period_start <= $1 AND ${analyticsPeriodCondition('p')} ORDER BY m.unit_id, p.period_start`, [period.periodStart],
    ),
    client.query(
      `SELECT b.unit_id AS "unitId", b.due_date_snapshot AS "dueDate",
        ${chargePaymentsSql} AS "chargePayments",
        GREATEST(${billTotalSql} - ${billAppliedSql}, 0) AS "remainingBalance"
       FROM unit_bills b
       WHERE b.billing_period_id = $1`, [period.id],
    ),
  ]);
  const historyByUnit = new Map();
  for (const reading of historyResult.rows) {
    const unitId = Number(reading.unitId);
    if (!historyByUnit.has(unitId)) historyByUnit.set(unitId, []);
    historyByUnit.get(unitId).push(reading);
  }
  const billByUnit = new Map(billsResult.rows.map((bill) => [Number(bill.unitId), bill]));
  const desired = forecastsResult.rows.flatMap((forecast) => {
    const bill = billByUnit.get(Number(forecast.unitId));
    return buildPrescriptiveRecommendations({
      forecast, history: historyByUnit.get(Number(forecast.unitId)) || [],
      context: { occupancyStatus: forecast.occupancyStatus, dueDate: bill?.dueDate, remainingBalance: bill?.remainingBalance, chargePayments: bill?.chargePayments },
    }).map((item) => ({ ...item, unitId: Number(forecast.unitId), forecastId: forecast.forecastId }));
  });
  const desiredKeys = new Set(desired.map((item) => `${item.unitId}:${period.id}:${item.recommendationType}`));
  await supersedeInactiveRecommendations(client, period.id, desiredKeys, Boolean(generatedPeriodId));
  const residentVisible = ['GENERATED', 'FORWARDED', 'CLOSED'].includes(period.status);
  if (desired.length) {
    const rows = desired.map(item => ({
      unit_id: item.unitId, forecast_id: item.forecastId, recommendation_type: item.recommendationType,
      priority: item.priority, message: item.message, evidence: item.evidence,
      resident_visible: residentVisible && isResidentVisibleRecommendation(item.recommendationType),
    }));
    await client.query(
      `INSERT INTO prescriptive_recommendations
        (unit_id, based_on_period_id, forecast_id, recommendation_type, priority, message, evidence, resident_visible_at, resident_visible_by)
       SELECT r.unit_id, $1, r.forecast_id, r.recommendation_type, r.priority, r.message, r.evidence,
         CASE WHEN r.resident_visible THEN NOW() END, CASE WHEN r.resident_visible THEN $2::bigint END
       FROM jsonb_to_recordset($3::jsonb) AS r(unit_id bigint, forecast_id bigint, recommendation_type varchar,
         priority varchar, message varchar, evidence jsonb, resident_visible boolean)
       ON CONFLICT (unit_id, based_on_period_id, recommendation_type) DO UPDATE
       SET forecast_id = EXCLUDED.forecast_id, priority = EXCLUDED.priority, message = EXCLUDED.message, evidence = EXCLUDED.evidence,
           status = CASE WHEN prescriptive_recommendations.status = 'SUPERSEDED' THEN 'OPEN' ELSE prescriptive_recommendations.status END,
           resident_visible_at = COALESCE(prescriptive_recommendations.resident_visible_at, EXCLUDED.resident_visible_at),
           resident_visible_by = COALESCE(prescriptive_recommendations.resident_visible_by, EXCLUDED.resident_visible_by),
           updated_at = NOW()`,
      [period.id, options.residentVisibleBy ?? null, JSON.stringify(rows)],
    );
  }
  return desired;
}

// #endregion

// #region Forecast evaluation and baselines

function forecastEvaluationValidNumber(value) {
  return value !== null && value !== undefined && typeof value !== 'boolean' &&
  !(typeof value === 'string' && value.trim() === '') && Number.isFinite(Number(value)) && Number(value) >= 0;
}

export function validEvaluationPair(row) {
  return row.status === 'READY' && row.actualValidationStatus === 'VALID' &&
  forecastEvaluationValidNumber(row.predictedConsumption) && forecastEvaluationValidNumber(row.actualConsumption);
}

function groupHistory(readings) {
  const byUnit = new Map();
  for (const reading of readings) {
    const key = String(reading.unitId);
    if (!byUnit.has(key)) byUnit.set(key, []);
    byUnit.get(key).push(reading);
  }
  return byUnit;
}

export function evaluationBaselines(history, sourceMonth) {
  const training = history.filter((reading) => reading.periodStart <= sourceMonth);
  const selected = selectConsecutiveReadings(training);
  if (selected.length < MIN_WINDOW_SIZE || monthIndex(selected.at(-1).periodStart) !== monthIndex(sourceMonth)) return null;
  const recent = selected.slice(-3).map(reading => Number(reading.consumption));
  return {
    lastMonth: recent[2],
    recentAverage: (recent[0] + recent[1] + recent[2]) / 3,
  };
}

// Saved predictions and baselines are scored on the same units with recorded water use.
export function summarizeEvaluationHistory(diagnostics, readings) {
  const byUnit = groupHistory(readings);
  const months = new Map();
  for (const row of diagnostics) {
    const key = String(row.forecastForMonth).slice(0, 10);
    if (!months.has(key)) months.set(key, []);
    months.get(key).push(row);
  }
  return [...months].sort(([a], [b]) => a.localeCompare(b)).map(([forecastForMonth, rows]) => {
    const zeroConsumptionExcludedUnits = [];
    const paired = rows.filter(validEvaluationPair).flatMap((row) => {
      if (nextMonthStart(row.basedOnPeriodStart) !== forecastForMonth) return [];
      const history = byUnit.get(String(row.unitId)) || [];
      const baselines = evaluationBaselines(history, row.basedOnPeriodStart);
      if (!baselines) return [];
      const sourceMonth = monthIndex(row.basedOnPeriodStart);
      if (Number(row.actualConsumption) === 0 && !history.some((reading) =>
        reading.validationStatus === 'VALID' && numeric(reading.consumption) > 0 &&
        monthIndex(reading.periodStart) <= sourceMonth
      )) {
        zeroConsumptionExcludedUnits.push({ unitId: row.unitId, unitNumber: row.unitNumber });
        return [];
      }
      return [{ ...row, baselines }];
    });
    const metrics = { ...calculateAccuracy(paired), excludedCount: rows.length - paired.length };
    const actualTotal = paired.reduce((sum, row) => sum + Number(row.actualConsumption), 0);
    const absoluteErrorTotal = paired.reduce((sum, row) => sum + Math.abs(Number(row.predictedConsumption) - Number(row.actualConsumption)), 0);
    const topErrorUnits = paired.map((row) => ({
      unitId: row.unitId, unitNumber: row.unitNumber,
      predictedConsumption: Number(row.predictedConsumption), actualConsumption: Number(row.actualConsumption),
      absoluteError: Number(Math.abs(Number(row.predictedConsumption) - Number(row.actualConsumption)).toFixed(3)),
      errorShare: absoluteErrorTotal > 0 ?
      Number((Math.abs(Number(row.predictedConsumption) - Number(row.actualConsumption)) / absoluteErrorTotal * 100).toFixed(2)) : 0
    })).sort((a, b) => b.absoluteError - a.absoluteError || String(a.unitId).localeCompare(String(b.unitId))).slice(0, 5);
    return { forecastForMonth, evaluationType: 'RETROSPECTIVE', metrics, zeroConsumptionExcludedUnits,
      totals: { actualConsumption: Number(actualTotal.toFixed(3)), absoluteError: Number(absoluteErrorTotal.toFixed(3)) },
      topErrorUnits,
      usageReview: summarizeUsageReview(paired, byUnit),
      baselines: {
        lastMonth: calculateAccuracy(paired.map((row) => ({ ...row, predictedConsumption: row.baselines.lastMonth }))),
        recentAverage: calculateAccuracy(paired.map((row) => ({ ...row, predictedConsumption: row.baselines.recentAverage })))
      } };
  });
}

// #endregion

// #region Admin water guidance

function adminWaterGuidanceNumber(value) {
  if (value === null || value === undefined || typeof value === 'boolean' || String(value).trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

const date = (value) => String(value || '').slice(0, 10);
const adminWaterGuidanceRounded = (value, decimals = 3) => Number(value.toFixed(decimals));
const unitLabel = (count) => `${count} ${count === 1 ? 'unit' : 'units'}`;
const money = (value) => new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
const volume = (value) => new Intl.NumberFormat('en-PH', { maximumFractionDigits: 3 }).format(value);

// The charts share a comparable cohort, but prescribe different decisions:
// meter/usage work for consumption, and charge/rate validation for billing.
function withChartInsights(guidance) {
  const { sourcePeriod, comparison, coverage, recommendations } = guidance;
  const consumption = [],bill = [];
  if (!sourcePeriod) {
    consumption.push({ key: 'USAGE_HISTORY', priority: 'LOW', title: 'Establish the water-use history', condition: 'No eligible actual consumption month is available.', action: 'Record and validate consecutive monthly meter readings to establish a water-use forecast.' });
    bill.push({ key: 'BILLING_INPUTS', priority: 'LOW', title: 'Prepare the water-charge forecast', condition: 'No source billing period is available for a charge estimate.', action: 'Confirm the approved water rate and establish valid reading history before preparing projected resident water charges.' });
    return { ...guidance, chartInsights: { consumption, bill } };
  }
  const usageTrend = recommendations.find((item) => item.key === 'TREND');
  if (usageTrend) {
    const hasVolumes = comparison.actualConsumption !== null && comparison.projectedConsumption !== null;
    const difference = hasVolumes ? adminWaterGuidanceRounded(comparison.projectedConsumption - comparison.actualConsumption) : null;
    const condition = hasVolumes ?
    `Projected water use ${difference === 0 ? 'is unchanged' : `${difference > 0 ? 'increases' : 'decreases'} by ${volume(Math.abs(difference))} m³`} for the same ${unitLabel(coverage.comparableUnits)}.${comparison.changePercent === null ? ' A percentage comparison is unavailable because the actual baseline is zero.' : ` Change from the latest actual month: ${comparison.changePercent > 0 ? '+' : ''}${comparison.changePercent.toFixed(2)}%.`}` :
    'No units have both a ready water-use forecast and valid actual consumption in the source period.';
    consumption.push({ ...usageTrend, key: 'USAGE_TREND', condition });
  }
  const inspections = recommendations.find((item) => item.key === 'INSPECTIONS');
  if (inspections) consumption.push({ ...inspections, key: 'USAGE_INSPECTIONS' });

  const validRate = sourcePeriod.waterRate !== null && sourcePeriod.waterRate > 0;
  const hasCharges = comparison.actualWaterCharge !== null && comparison.projectedWaterCharge !== null;
  if (!validRate) {
    bill.push({ key: 'BILLING_RATE', priority: 'HIGH', title: 'Set a valid water rate before estimating charges', condition: 'Water-charge estimates are unavailable because the source period has no valid positive water rate.', action: 'Have the Billing Associate verify the water rate in the source billing period, then refresh the forecasts before preparing water charges.' });
  } else {
    if (hasCharges) {
      const difference = adminWaterGuidanceRounded(comparison.projectedWaterCharge - comparison.actualWaterCharge, 2);
      bill.push({ key: 'BILLING_CHANGE', priority: comparison.direction === 'INCREASE' ? 'HIGH' : 'LOW',
        title: difference === 0 ? 'Reconcile the next water-charge total' : `Review the projected ${money(Math.abs(difference))} ${difference > 0 ? 'increase' : 'decrease'} in charges`,
        condition: `Comparable resident water charges ${difference === 0 ? 'remain at ' + money(comparison.projectedWaterCharge) : `move from ${money(comparison.actualWaterCharge)} to ${money(comparison.projectedWaterCharge)}`} for ${unitLabel(coverage.comparableUnits)}.`,
        action: `Use ${money(comparison.projectedWaterCharge)} as a provisional water-charge estimate for these units. Reconcile the next SOA water charges with verified readings and the approved rate before issuing statements.` });
    } else {
      bill.push({ key: 'BILLING_DATA', priority: 'LOW', title: 'Complete the inputs for the billing estimate', condition: 'No comparable units have usable actual and projected water charges.', action: 'Resolve missing or invalid billing readings and refresh forecasts before preparing a provisional resident water-charge total.' });
    }
    bill.push({ key: 'BILLING_RATE', priority: 'LOW', title: 'Confirm the rate for the next billing period', condition: `The charge comparison uses the source rate of ${money(sourcePeriod.waterRate)}/m³ for both months.`, action: 'Check the approved water rate for the next billing period before generating SOAs. Recalculate water charges if that rate differs from the source rate.' });
    const uncovered = coverage.totalUnits - coverage.comparableUnits;
    if (hasCharges && uncovered > 0) {
      bill.push({ key: 'BILLING_COVERAGE', priority: 'LOW', title: `Complete the charge estimate for ${unitLabel(uncovered)}`, condition: `The comparable charge estimate covers ${coverage.comparableUnits} of ${coverage.totalUnits} units. Charges for the other ${unitLabel(uncovered)} are not included.`, action: 'Obtain the missing validated billing inputs before using a building-wide water-charge total. Keep this partial estimate separate from the final billed amount.' });
    }
  }
  return { ...guidance, chartInsights: { consumption, bill } };
}

// Pure calculation: no persisted recommendations, notifications, or forecast refreshes.
export function buildAdminWaterGuidance({ source = null, units = [], forecasts = [], history = [] } = {}) {
  const unitMap = new Map(units.map((unit) => [String(unit.id), unit]));
  const sourceMonth = source ? `${date(source.periodStart).slice(0, 7)}-01` : null;
  const forecastMonth = source ? nextMonthStart(source.periodStart) : null;
  const rate = adminWaterGuidanceNumber(source?.waterRate);
  const coverage = { totalUnits: unitMap.size, readyUnits: 0, comparableUnits: 0, missingForecastUnits: 0, insufficientHistoryUnits: 0, flaggedUnits: 0, invalidForecastUnits: 0, missingActualUnits: 0 };
  const inspections = { unitCount: 0, highUsageUnits: 0, vacantUsageUnits: 0, flaggedReadingUnits: 0 };
  const comparison = { actualConsumption: null, projectedConsumption: null, actualWaterCharge: null, projectedWaterCharge: null, changePercent: null, direction: 'UNAVAILABLE' };
  const recommendations = [];
  if (!source) {
    coverage.missingForecastUnits = coverage.totalUnits;
    return withChartInsights({ status: 'NO_DATA', sourcePeriod: null, sourceMonth, forecastMonth, coverage, comparison, inspections, recommendations: [{ key: 'COVERAGE', priority: 'LOW', title: 'Complete the water-reading history', condition: 'No eligible actual billing month is available.', action: 'Record and validate monthly meter readings, then refresh forecasts in Water Analytics.' }] });
  }

  // A source snapshot can contain only one forecast per unit. Defensive ordering
  // also makes legacy duplicate input deterministic and excludes other origins.
  const forecastMap = new Map();
  for (const forecast of [...forecasts].sort((a, b) => String(b.generatedAt || '').localeCompare(String(a.generatedAt || '')) || Number(b.id || 0) - Number(a.id || 0))) {
    if (String(forecast.basedOnPeriodId) !== String(source.id) || date(forecast.forecastForMonth) !== forecastMonth) continue;
    const key = String(forecast.unitId);
    if (!forecastMap.has(key)) forecastMap.set(key, forecast);
  }
  // One reading per unit/month, bounded to this source. Prefer the exact source
  // snapshot in its month, otherwise the latest period and ID in that month.
  const histories = new Map();
  for (const row of [...history].sort((a, b) => date(a.periodStart).localeCompare(date(b.periodStart)) || Number(a.billingPeriodId || 0) - Number(b.billingPeriodId || 0))) {
    if (date(row.periodStart) > date(source.periodStart)) continue;
    const key = String(row.unitId),month = date(row.periodStart).slice(0, 7);
    if (!histories.has(key)) histories.set(key, new Map());
    const months = histories.get(key),previous = months.get(month);
    if (previous && String(previous.billingPeriodId) === String(source.id) && String(row.billingPeriodId) !== String(source.id)) continue;
    months.set(month, row);
  }
  let actualTotal = 0,projectedTotal = 0;
  for (const [key, unit] of unitMap) {
    const forecast = forecastMap.get(key);
    const readings = [...(histories.get(key)?.values() || [])].sort((a, b) => date(a.periodStart).localeCompare(date(b.periodStart)));
    const actual = readings.find((row) => String(row.billingPeriodId) === String(source.id));
    const actualValue = actual?.validationStatus === 'VALID' ? adminWaterGuidanceNumber(actual.consumption) : null;
    const predicted = forecast?.status === 'READY' ? adminWaterGuidanceNumber(forecast.predictedConsumption) : null;
    if (!forecast) coverage.missingForecastUnits++;else
    if (forecast.status === 'INSUFFICIENT_DATA') coverage.insufficientHistoryUnits++;else
    if (forecast.status === 'FLAGGED_READING') coverage.flaggedUnits++;else
    if (predicted === null) coverage.invalidForecastUnits++;
    if (predicted !== null) {
      coverage.readyUnits++;
      if (actualValue !== null) {
        coverage.comparableUnits++;
        actualTotal += actualValue;
        projectedTotal += predicted;
      }
    }
    if (actualValue === null) coverage.missingActualUnits++;
    // Do not diagnose a vacant unit from a stale reading in an older month.
    const rules = buildPrescriptiveRecommendations({
      forecast: forecast || { status: 'INSUFFICIENT_DATA', sampleCount: 0 },
      history: actual ? readings : [], context: { occupancyStatus: unit.occupancyStatus }
    });
    const types = new Set(rules.map((rule) => rule.recommendationType));
    const high = types.has(RECOMMENDATION_TYPES.CHECK_HIGH_USAGE);
    const vacant = types.has(RECOMMENDATION_TYPES.VACANT_UNIT_USAGE);
    const flagged = types.has(RECOMMENDATION_TYPES.REVIEW_METER_READING);
    if (high) inspections.highUsageUnits++;
    if (vacant) inspections.vacantUsageUnits++;
    if (flagged) inspections.flaggedReadingUnits++;
    if (high || vacant || flagged) inspections.unitCount++;
  }
  if (coverage.comparableUnits) {
    comparison.actualConsumption = adminWaterGuidanceRounded(actualTotal);
    comparison.projectedConsumption = adminWaterGuidanceRounded(projectedTotal);
    if (rate !== null && rate > 0) {
      comparison.actualWaterCharge = adminWaterGuidanceRounded(actualTotal * rate, 2);
      comparison.projectedWaterCharge = adminWaterGuidanceRounded(projectedTotal * rate, 2);
    }
    if (actualTotal > 0) {
      const change = (projectedTotal - actualTotal) / actualTotal;
      comparison.changePercent = adminWaterGuidanceRounded(change * 100, 2);
      comparison.direction = change >= HIGH_USAGE_THRESHOLD - 1e-12 ? 'INCREASE' : change <= -HIGH_USAGE_THRESHOLD + 1e-12 ? 'DECREASE' : 'STABLE';
    }
  }
  const comparable = unitLabel(coverage.comparableUnits);
  if (comparison.direction === 'UNAVAILABLE') {
    recommendations.push({ key: 'TREND', priority: 'LOW', title: 'Verify the comparison data', condition: coverage.comparableUnits ? `The latest actual consumption is zero for the ${comparable} with comparable forecasts; a percentage change is unavailable.` : 'No units have both a ready forecast and valid actual readings from the source period.', action: 'Complete or verify source readings and refresh forecasts before drawing a building-wide trend conclusion.' });
  } else {
    const direction = comparison.direction;
    recommendations.push({ key: 'TREND', priority: direction === 'INCREASE' ? 'HIGH' : 'LOW', title: direction === 'INCREASE' ? 'Prioritize water-use checks' : direction === 'DECREASE' ? 'Monitor the projected decrease' : 'Continue monthly monitoring',
      condition: `Forecast consumption is ${Math.abs(comparison.changePercent).toFixed(1)}% ${comparison.changePercent >= 0 ? 'above' : 'below'} the previous month for the same ${comparable}.`,
      action: direction === 'INCREASE' ? 'Ask the Billing Associate to review units with high projected consumption and coordinate checks before the next meter-reading cycle.' : direction === 'DECREASE' ? 'Confirm the next actual meter readings and continue reviewing individual unit warnings.' : 'Continue the monthly meter-reading schedule and review individual unit warnings.' });
  }
  if (inspections.unitCount) {
    recommendations.push({ key: 'INSPECTIONS', priority: 'HIGH', title: `Review ${unitLabel(inspections.unitCount)}`, condition: `${inspections.highUsageUnits} with high projected consumption; ${inspections.vacantUsageUnits} with usage while vacant; ${inspections.flaggedReadingUnits} with flagged readings. A unit may appear in more than one category.`, action: 'Ask the Billing Associate to verify flagged readings and coordinate inspections of vacant or high-usage units. These warnings do not confirm a leak.' });
  }
  const excluded = coverage.totalUnits - coverage.readyUnits;
  const coverageReasons = [
  [coverage.missingForecastUnits, 'missing forecasts'], [coverage.insufficientHistoryUnits, 'with insufficient history'],
  [coverage.flaggedUnits, 'with flagged forecasts'], [coverage.invalidForecastUnits, 'with other unusable forecasts']].
  filter(([count]) => count > 0).map(([count, label]) => `${count} ${label}`).join('; ');
  recommendations.push({ key: 'COVERAGE', priority: 'LOW', title: excluded || coverage.missingActualUnits ? 'Complete the forecast coverage' : 'Maintain the reading history',
    condition: `${coverage.readyUnits} of ${coverage.totalUnits} units have ready forecasts; ${coverage.comparableUnits} have comparable actual readings.${coverageReasons ? ` Excluded: ${coverageReasons}.` : ''}`,
    action: excluded || coverage.missingActualUnits ? `Collect or correct missing readings and refresh forecasts in Water Analytics. ${excluded ? 'This forecast does not represent every unit.' : 'The trend comparison does not cover every unit.'}` : 'Continue recording and validating monthly readings to keep forecasts up to date.' });
  return withChartInsights({ status: coverage.comparableUnits ? 'READY' : 'NO_COMPARISON', sourcePeriod: { id: source.id, periodStart: date(source.periodStart), periodEnd: date(source.periodEnd), periodType: source.periodType, waterRate: rate }, sourceMonth, forecastMonth, coverage, comparison, inspections, recommendations });
}

export async function loadAdminWaterGuidance(client, history) {
  const [periodResult, unitsResult] = await Promise.all([
  client.query(`SELECT p.id, p.period_start AS "periodStart", p.period_end AS "periodEnd", p.period_type AS "periodType", p.water_rate_per_cubic_m AS "waterRate"
      FROM billing_periods p WHERE ${analyticsPeriodCondition('p')}
        AND EXISTS (SELECT 1 FROM meter_readings m WHERE m.billing_period_id = p.id)
      ORDER BY p.period_start DESC, p.id DESC LIMIT 1`),
  client.query('SELECT id, unit_number AS "unitNumber", occupancy_status AS "occupancyStatus" FROM units ORDER BY id')]
  );
  const source = periodResult.rows[0] || null;
  const forecasts = source ? await client.query(`SELECT f.id, f.unit_id AS "unitId", f.based_on_period_id AS "basedOnPeriodId", f.forecast_for_month AS "forecastForMonth",
    f.forecast_status AS status, f.predicted_consumption AS "predictedConsumption", f.sample_count AS "sampleCount", f.status_reason AS reason, f.generated_at AS "generatedAt"
    FROM billing_forecasts f WHERE f.based_on_period_id = $1 AND f.forecast_for_month = $2::date`, [source.id, nextMonthStart(source.periodStart)]) : { rows: [] };
  return buildAdminWaterGuidance({ source, units: unitsResult.rows, forecasts: forecasts.rows, history });
}

// #endregion

// #region Transactional forecast refresh

export async function refreshAnalyticsForecasts(pool, {
  generate = regenerateForecasts, recommend = regeneratePrescriptiveRecommendations, actorUserId = null,
} = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Chronological rebuild and recommendations share a single transaction.
    const periods = await client.query(`SELECT p.id FROM billing_periods p
      WHERE ${analyticsPeriodCondition('p')} AND ($1::date IS NULL OR p.period_start >= $1::date)
      ORDER BY p.period_start FOR UPDATE`, [forecastRebuildCutover()]);
    for (const period of periods.rows) await generate(client, period.id);
    if (periods.rows.length) {
      await recommend(client);
      await writeAuditLog({ client, actorUserId, entityName: 'ANALYTICS', action: 'REFRESH_FORECASTS', newValues: { periodCount: periods.rows.length, forecastsRefreshed: true, recommendationsRefreshed: true }, context: { target: { label: 'Water forecasts and recommendations' }, affectedRecords: periods.rows.map(row => ({ entityName: 'BILLING_PERIOD', entityId: row.id })) } });
    }
    await client.query('COMMIT');
    return { periodCount: periods.rows.length };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
}

// #endregion

import { readFileSync } from 'node:fs';
import { namedForecastFields } from './forecastFeatureRegistry.js';

export const RIDGE_HISTORY_START = '2025-06-01';
export const RIDGE_MODEL_NAME = 'RIDGE_REGRESSION';

const monthPattern = /^\d{4}-(?:0[1-9]|1[0-2])-01$/;
const rateFields = { lag_1: 'daily_lag_1', mean_3: 'daily_mean_3', lag_2: 'daily_lag_2',
  lag_12: 'daily_lag_12', median_6: 'daily_median_6' };
const occupancyFields = ['occupied_fraction', 'average_residents'];
const numericFeatures = ['lag_1', 'mean_3', 'area', 'lag_2', 'month_sin', 'month_cos', 'lag_12',
  'median_6', ...occupancyFields, ...Object.values(rateFields), ...namedForecastFields];
const meterFeatures = ['lag_1', 'mean_3'];
const optionalMeterFeatures = ['area', 'lag_2', 'lag_12'];
const cycleMonthLabels = new Set(['opening', 'closing']);
const loopbackHosts = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
let cachedRelease;

export const ridgeObservedPeriodCondition = (alias) =>
  `(${alias}.period_type <> 'HISTORICAL_ANALYTICS' OR
    COALESCE(${alias}.import_workbook_name, '') !~* '(fake|simulat|synthetic)')`;

export function forecastCutover(env = process.env) {
  const value = env.RIDGE_FORECAST_CUTOVER_MONTH;
  if (!value) return null;
  // A bad cutover must never overwrite archived forecasts.
  return monthPattern.test(value) ? value : '9999-12-01';
}

export function ridgeCycleMonthLabel(env = process.env) {
  const label = env.RIDGE_FORECAST_CYCLE_MONTH_LABEL ?? 'closing';
  return cycleMonthLabels.has(label) ? label : null;
}

export function meterCycleBounds(month, label) {
  if (!cycleMonthLabels.has(label) || !Number.isInteger(month)) return null;
  const start = label === 'closing' ? month - 1 : month;
  const year = Math.floor(start / 12);
  const monthOfYear = start - year * 12;
  const opening = Date.UTC(year, monthOfYear, 5);
  const closing = Date.UTC(year, monthOfYear + 1, 5);
  return { opening, closing };
}

export function meterCycleDays(month, label) {
  const cycle = meterCycleBounds(month, label);
  return cycle ? (cycle.closing - cycle.opening) / 86_400_000 : null;
}

export function allowsLocalRidgePreview(env = process.env) {
  if (env.NODE_ENV === 'production' || env.RIDGE_FORECAST_LOCAL_PREVIEW !== 'true') return false;
  if (!env.DATABASE_URL) return loopbackHosts.has(env.DB_HOST || env.PGHOST || 'localhost');
  try {
    const url = new URL(env.DATABASE_URL);
    return loopbackHosts.has(url.searchParams.get('host') || url.hostname);
  } catch {
    return false;
  }
}

export function validateRidgeArtifact(artifact, cutover, { allowLocalPreview = false } = {}) {
  const approved = artifact?.approved === true && artifact.localPreview !== true;
  const preview = allowLocalPreview && artifact?.approved === false && artifact.localPreview === true;
  if (artifact?.schemaVersion !== 1 || (!approved && !preview) ||
      typeof artifact.modelVersion !== 'string' || !/^[\w.-]{1,80}$/.test(artifact.modelVersion) ||
      !monthPattern.test(artifact.trainedThroughMonth) || !monthPattern.test(artifact.firstSourceMonth) ||
      artifact.firstSourceMonth !== cutover || artifact.trainedThroughMonth > cutover ||
      !Array.isArray(artifact.models) || !artifact.models.length) {
    throw new Error('Invalid or unapproved Ridge model metadata.');
  }
  for (const model of artifact.models) {
    if (!model || !Number.isFinite(model.alpha) || model.alpha <= 0 || !Number.isFinite(model.intercept) ||
        !Array.isArray(model.features) || !model.features.length) {
      throw new Error('Invalid Ridge model coefficients.');
    }
    if (model.dailyRate && !cycleMonthLabels.has(artifact.cycleMonthLabel)) {
      throw new Error('A daily Ridge model requires a billing-cycle month label.');
    }
    const keys = new Set();
    for (const feature of model.features) {
      if (!feature || !Number.isFinite(feature.coefficient) || !Number.isFinite(feature.mean) ||
          !Number.isFinite(feature.scale) || feature.scale <= 0 ||
          !(numericFeatures.includes(feature.name) ||
            (feature.name === 'unitId' && typeof feature.category === 'string' && feature.category))) {
        throw new Error('Invalid Ridge model feature.');
      }
      const key = feature.name === 'unitId' ? `unitId:${feature.category}` : feature.name;
      if (keys.has(key)) throw new Error('Duplicate Ridge model feature.');
      keys.add(key);
    }
    if (!meterFeatures.every(name => keys.has(model.dailyRate ? rateFields[name] : name))) {
      throw new Error('Ridge model is missing a required feature.');
    }
    if (occupancyFields.some(name => keys.has(name)) && !cycleMonthLabels.has(artifact.cycleMonthLabel)) {
      throw new Error('An occupancy Ridge model requires a billing-cycle month label.');
    }
  }
  const core = artifact.models.at(-1).features;
  if (core.length !== 2 || artifact.models.at(-1).dailyRate) {
    throw new Error('Ridge release is missing a meter-only monthly model.');
  }
  if (!artifact.verifiedAreas || typeof artifact.verifiedAreas !== 'object' ||
      Array.isArray(artifact.verifiedAreas) ||
      Object.values(artifact.verifiedAreas).some(area => !Number.isFinite(area) || area <= 0)) {
    throw new Error('Invalid verified billable areas.');
  }
  if (!Array.isArray(artifact.excludedMonths) || artifact.excludedMonths.some(month => !monthPattern.test(month))) {
    throw new Error('Invalid excluded reading months.');
  }
  return artifact;
}

export function loadRidgeArtifact(path, cutover, options) {
  if (!path || !monthPattern.test(cutover)) throw new Error('Configure the Ridge model path and cutover month.');
  return validateRidgeArtifact(JSON.parse(readFileSync(path, 'utf8')), cutover, options);
}

export function getRidgeRelease(env = process.env) {
  const cutover = forecastCutover(env);
  const allowLocalPreview = allowsLocalRidgePreview(env);
  if (!cutover && !allowLocalPreview) return null;
  const path = env.RIDGE_FORECAST_MODEL_PATH;
  if (cachedRelease?.cutover === cutover && cachedRelease.path === path &&
      cachedRelease.allowLocalPreview === allowLocalPreview) return cachedRelease;
  let artifact = null;
  try {
    if (cutover && (path || !allowLocalPreview)) {
      artifact = loadRidgeArtifact(path, env.RIDGE_FORECAST_CUTOVER_MONTH, { allowLocalPreview });
    }
  } catch {
    console.error('Ridge water forecast model unavailable. Check the model artifact and cutover configuration.');
  }
  cachedRelease = { cutover, path, allowLocalPreview, artifact,
    localPreview: allowLocalPreview && artifact?.approved !== true };
  return cachedRelease;
}

export function forecastRebuildCutover(release = getRidgeRelease()) {
  return release?.localPreview ? null : release?.cutover ?? null;
}

function hasMeterInputs(row, featureNames, dailyRate) {
  return (!dailyRate || (Number.isFinite(row.cycle_days) && row.cycle_days > 0)) &&
    featureNames.every(name => Number.isFinite(row[name]));
}

export function fitMeterRidgeModel(examples, featureNames = meterFeatures, dailyRate = false, alpha = 1) {
  const usable = examples.filter(row => hasMeterInputs(row, featureNames, dailyRate));
  if (!usable.length) return null;
  const mean = read => usable.reduce((sum, row) => sum + read(row), 0) / usable.length;
  const outcome = row => dailyRate ? row.actual / row.cycle_days : row.actual;
  const intercept = mean(outcome);
  const features = featureNames.map(name => {
    const average = mean(row => row[name]);
    const variance = mean(row => (row[name] - average) ** 2);
    return { name, mean: average, scale: Math.sqrt(variance) || 1 };
  });

  const size = features.length;
  const matrix = features.map((_, i) => features.map((_, j) => i === j ? alpha : 0));
  const target = Array(size).fill(0);
  for (const row of usable) {
    const x = features.map(term => (row[term.name] - term.mean) / term.scale);
    const y = outcome(row) - intercept;
    for (let i = 0; i < size; i++) {
      target[i] += x[i] * y;
      for (let j = 0; j < size; j++) matrix[i][j] += x[i] * x[j];
    }
  }
  // The positive Ridge penalty keeps the normal equations nonsingular,
  // including when the recent average and individual lag inputs overlap.
  for (let i = 0; i < size; i++) {
    for (let j = i + 1; j < size; j++) {
      const factor = matrix[j][i] / matrix[i][i];
      for (let k = i + 1; k < size; k++) matrix[j][k] -= factor * matrix[i][k];
      target[j] -= factor * target[i];
    }
  }
  for (let i = size - 1; i >= 0; i--) {
    for (let j = i + 1; j < size; j++) target[i] -= matrix[i][j] * features[j].coefficient;
    features[i].coefficient = target[i] / matrix[i][i];
  }
  return { alpha, intercept, features, trainingRows: usable.length, ...(dailyRate ? { dailyRate: true } : {}) };
}

export function selectMeterRidgeModels(examples) {
  const base = fitMeterRidgeModel(examples);
  if (!base) return { models: [], validation: [] };
  const months = [...new Set(examples.filter(row => row.score).map(row => row.targetMonth))].sort().slice(-3);
  const folds = months.map(month => ({
    training: examples.filter(row => row.targetMonth < month),
    testing: examples.filter(row => row.targetMonth === month && row.score),
  }));
  const models = [base];
  const validation = [];
  let fields = meterFeatures;
  let dailyRate = false;
  function consider(feature, candidate, candidateDailyRate = dailyRate) {
    let monthsCompared = 0, pairs = 0, actualTotal = 0, currentError = 0, candidateError = 0;
    for (const { training, testing } of folds) {
      const comparable = testing.filter(row => hasMeterInputs(row, candidate, candidateDailyRate) &&
        hasMeterInputs(row, fields, dailyRate));
      if (!comparable.length) continue;
      const next = fitMeterRidgeModel(training, candidate, candidateDailyRate);
      if (!next) continue;
      const current = fitMeterRidgeModel(training, fields, dailyRate);
      if (!current) continue;
      monthsCompared++;
      pairs += comparable.length;
      for (const row of comparable) {
        actualTotal += row.actual;
        currentError += Math.abs(row.actual - predictRidge(row, [current]));
        candidateError += Math.abs(row.actual - predictRidge(row, [next]));
      }
    }
    // Several units from one calendar month still make only one time split.
    const accepted = monthsCompared >= 2 && actualTotal > 0 && candidateError < currentError - 1e-9;
    validation.push({ feature, accepted, monthsCompared, pairs,
      currentWape: actualTotal ? 100 * currentError / actualTotal : null,
      candidateWape: actualTotal ? 100 * candidateError / actualTotal : null });
    if (accepted) {
      fields = candidate;
      dailyRate = candidateDailyRate;
      models.unshift(fitMeterRidgeModel(examples, fields, dailyRate));
    }
  }
  for (const feature of optionalMeterFeatures) consider(feature, [...fields, feature]);
  consider('cycle_length', fields.map(name => rateFields[name] ?? name), true);
  consider('median_6', [...fields, dailyRate ? rateFields.median_6 : 'median_6']);
  consider('seasonality', [...fields, 'month_sin', 'month_cos']);
  for (const feature of occupancyFields) consider(feature, [...fields, feature]);
  return { models, validation };
}

export function explainRidge(features, models, explain = true) {
  for (const model of models) {
    if (model.dailyRate && (!Number.isFinite(features.cycle_days) || features.cycle_days <= 0)) continue;
    let prediction = model.intercept;
    let usable = true;
    const contributions = [];
    for (const term of model.features) {
      const value = term.name === 'unitId'
        ? Number(features.unitId === term.category)
        : features[term.name];
      if (!Number.isFinite(value)) {
        usable = false;
        break;
      }
      const input = model.logScale ? Math.log1p(value) : value;
      const standardized = (input - term.mean) / term.scale;
      const contribution = standardized * term.coefficient;
      prediction += contribution;
      if (explain) contributions.push({ name: term.name, value, standardized, coefficient: term.coefficient, contribution });
    }
    if (model.logScale) prediction = Math.expm1(prediction);
    if (model.dailyRate) prediction *= features.cycle_days;
    if (usable && Number.isFinite(prediction)) return {
      prediction: Math.max(0, prediction), model, contributions, multiplier: model.dailyRate ? features.cycle_days : 1,
    };
  }
  return null;
}

export function predictRidge(features, models) {
  return explainRidge(features, models, false)?.prediction ?? null;
}

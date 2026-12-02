import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRidgeFeatures, buildRidgeForecast, fitMeterRidgeArtifact, monthIndex,
  regenerateForecasts } from '../services/analytics.js';
import { allowsLocalRidgePreview, fitMeterRidgeModel, forecastCutover, forecastRebuildCutover,
  getRidgeRelease, meterCycleDays, predictRidge, ridgeCycleMonthLabel, selectMeterRidgeModels,
  validateRidgeArtifact } from '../services/ridgeForecast.js';

const term = (name, coefficient, mean = 0, scale = 1) => ({ name, coefficient, mean, scale });
const core = { alpha: 0.1, intercept: 2, features: [term('lag_1', 1.5, 5, 2), term('mean_3', 0.5)] };
const artifact = {
  approved: true, schemaVersion: 1, modelVersion: 'fixture', trainedThroughMonth: '2026-06-01',
  firstSourceMonth: '2026-06-01', excludedMonths: [], verifiedAreas: {},
  models: [{ ...core, features: [...core.features, term('lag_12', 1),
    { ...term('unitId', 0.25), category: '101' }] }, core],
};
const row = (month, consumption, validationStatus = 'VALID') =>
  ({ periodStart: month + '-01', consumption, validationStatus });
const recent = [row('2026-02', 1), row('2026-03', 1), row('2026-04', 4), row('2026-05', 0), row('2026-06', 8)];
const options = { unitId: 101, sourceMonth: '2026-06-05', waterRate: 23, artifact };

test('Ridge requires five consecutive valid months through the source', () => {
  const four = buildRidgeForecast(recent.slice(1), options);
  assert.equal(four.status, 'INSUFFICIENT_DATA');
  assert.match(four.reason, /4 of 5/);
  const forecast = buildRidgeForecast(recent, options);
  assert.equal(forecast.modelName, 'RIDGE_REGRESSION');
  assert.equal(forecast.predictedConsumption, 6.25);
  assert.equal(forecast.estimatedWaterCharge, 143.75);
  assert.equal(forecast.sampleCount, 5);
  assert.equal(buildRidgeForecast(recent.slice(0, -1), options).sampleCount, 0);
  assert.equal(buildRidgeForecast(recent.filter((_, i) => i !== 2), options).sampleCount, 2);
  assert.equal(buildRidgeForecast([...recent.slice(0, -1), row('2026-06', 8, 'FLAGGED')], options).status,
    'FLAGGED_READING');
  assert.equal(buildRidgeForecast(recent, { ...options, artifact: null }).status, 'INSUFFICIENT_DATA');
});

test('features use the exact prior-year month, keep zero and exclude future readings', () => {
  const history = [row('2025-07', 0), row('2025-08', 45), ...recent];
  const result = buildRidgeFeatures(history, options);
  assert.equal(result.features.lag_12, 0);
  assert.equal(result.features.lag_2, 0);
  assert.deepEqual(buildRidgeFeatures([...history, row('2026-07', 999)], options), result);
  assert.equal(buildRidgeFeatures([row('2025-07', 4, 'FLAGGED'), ...recent], options).features.lag_12, null);
  assert.equal(buildRidgeForecast(history, options).predictedConsumption, 6.5);
  assert.equal(buildRidgeForecast(history, { ...options, unitId: 222 }).predictedConsumption, 6.25);
  const december = ['08', '09', '10', '11', '12'].map(month => row('2025-' + month, 6));
  const nextJanuary = buildRidgeFeatures(december, { ...options, sourceMonth: '2025-12-31' });
  assert.equal(nextJanuary.features.month_sin, 0);
  assert.equal(nextJanuary.features.month_cos, 1);
  const fromMay = [row('2025-05', 100), ...['06', '07', '08', '09'].map(month => row('2025-' + month, 1))];
  assert.equal(buildRidgeForecast(fromMay, { ...options, sourceMonth: '2025-09-01' }).sampleCount, 4);
});

test('artifact validation enforces approval, cutoff and the meter-only fallback', () => {
  assert.equal(validateRidgeArtifact(artifact, artifact.firstSourceMonth), artifact);
  assert.throws(() => validateRidgeArtifact({ ...artifact, approved: false }, artifact.firstSourceMonth), /unapproved/);
  assert.throws(() => validateRidgeArtifact(artifact, '2026-05-01'), /metadata/);
  assert.throws(() => validateRidgeArtifact({ ...artifact, models: artifact.models.slice(0, 1) }, artifact.firstSourceMonth),
    /meter-only/);
  assert.equal(forecastCutover({}), null);
  assert.equal(forecastCutover({ RIDGE_FORECAST_CUTOVER_MONTH: 'invalid' }), '9999-12-01');
  assert.equal(predictRidge({ lag_1: 0, mean_3: 0 }, [core]), 0);
});

test('closing-month cycles use the previous fifth and normalize only known meter history', () => {
  assert.equal(ridgeCycleMonthLabel({}), 'closing');
  assert.equal(ridgeCycleMonthLabel({ RIDGE_FORECAST_CYCLE_MONTH_LABEL: 'opening' }), 'opening');
  assert.equal(ridgeCycleMonthLabel({ RIDGE_FORECAST_CYCLE_MONTH_LABEL: '' }), null);
  assert.equal(meterCycleDays(monthIndex('2026-07-01'), ridgeCycleMonthLabel({})), 30);
  assert.equal(meterCycleDays(monthIndex('2026-08-01'), 'closing'), 31);
  assert.equal(meterCycleDays(monthIndex('2026-01-01'), 'closing'), 31);
  assert.equal(meterCycleDays(monthIndex('2024-03-01'), 'closing'), 29);
  assert.equal(meterCycleDays(monthIndex('2026-07-01'), 'opening'), 31);
  assert.equal(meterCycleDays(monthIndex('2026-07-01')), null);
  const history = [row('2025-07', 15), row('2026-01', 12), ...recent];
  const settings = { ...options, cycleMonthLabel: 'closing' };
  const { features } = buildRidgeFeatures(history, settings);
  assert.equal(features.cycle_days, 30);
  assert.equal(features.daily_lag_1, 8 / 31);
  assert.equal(features.daily_lag_2, 0);
  assert.equal(features.daily_lag_12, 0.5);
  assert.equal(features.daily_mean_3, 12 / 92);
  assert.equal(features.median_6, 2.5);
  assert.equal(features.daily_median_6, (1 / 28 + 4 / 31) / 2);
  assert.equal(buildRidgeFeatures(recent, settings).features.daily_median_6, null);
  assert.equal(buildRidgeFeatures([row('2026-01', 12, 'FLAGGED'), ...recent], settings).features.median_6, null);

  const daily = { alpha: 1, intercept: 0.2, dailyRate: true,
    features: [term('daily_lag_1', 0), term('daily_mean_3', 0), term('daily_median_6', 0)] };
  const release = { ...artifact, cycleMonthLabel: 'closing', models: [daily, core] };
  assert.throws(() => validateRidgeArtifact({ ...release, cycleMonthLabel: undefined }, release.firstSourceMonth),
    /month label/);
  assert.equal(validateRidgeArtifact(release, release.firstSourceMonth), release);
  assert.equal(buildRidgeForecast(history, { ...options, artifact: release }).predictedConsumption, 6);
  assert.equal(buildRidgeForecast(recent, { ...options, artifact: release }).predictedConsumption, 6.25);
});

test('an unapproved preview requires explicit permission on a non-production local database', () => {
  const preview = { ...artifact, approved: false, localPreview: true };
  const local = { NODE_ENV: 'development', DB_HOST: 'localhost', RIDGE_FORECAST_LOCAL_PREVIEW: 'true' };
  assert.throws(() => validateRidgeArtifact(preview, preview.firstSourceMonth), /unapproved/);
  assert.equal(validateRidgeArtifact(preview, preview.firstSourceMonth,
    { allowLocalPreview: allowsLocalRidgePreview(local) }), preview);
  for (const overrides of [{ NODE_ENV: 'production' }, { RIDGE_FORECAST_LOCAL_PREVIEW: 'false' },
    { DB_HOST: 'db.example.invalid' }, { DATABASE_URL: 'postgresql://db.example.invalid/app' }]) {
    assert.equal(allowsLocalRidgePreview({ ...local, ...overrides }), false);
  }
});

test('a local preview can use the observed history even without a release artifact or a cutover', () => {
  const local = { NODE_ENV: 'development', DB_HOST: 'localhost', RIDGE_FORECAST_LOCAL_PREVIEW: 'true' };
  const release = getRidgeRelease(local);
  assert.equal(release.localPreview, true);
  assert.equal(release.artifact, null);
  assert.equal(forecastRebuildCutover(release), null);
  assert.equal(getRidgeRelease({ ...local, NODE_ENV: 'production' }), null);
});

test('the two-feature ridge fit uses an unpenalized intercept and penalizes correlated features', () => {
  const model = fitMeterRidgeModel([
    { lag_1: 1, mean_3: 2, actual: 3 },
    { lag_1: 3, mean_3: 4, actual: 7 },
  ]);
  assert.equal(model.intercept, 5);
  assert.ok(model.features.every(feature => Math.abs(feature.coefficient - 0.8) < 1e-12));
  assert.equal(predictRidge({ lag_1: 3, mean_3: 4 }, [model]), 6.6);
  const zero = fitMeterRidgeModel([{ lag_1: 0, mean_3: 0, actual: 0 }]);
  assert.equal(predictRidge({ lag_1: 0, mean_3: 0 }, [zero]), 0);
});

test('rolling validation selects useful area and lag features and preserves coverage', () => {
  let seed = 123;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const examples = Array.from({ length: 240 }, (_, i) => {
    const area = 30 + 70 * random(), lag_2 = 20 * random(), lag_12 = 20 * random();
    return { lag_1: 5, mean_3: 6, area, lag_2, lag_12, score: true,
      targetMonth: `2026-0${Math.floor(i / 40) + 1}-01`, actual: 2 + area * 0.2 + lag_2 * 0.8 + lag_12 * 0.9 };
  });
  const selected = selectMeterRidgeModels(examples);
  assert.deepEqual(selected.validation.filter(row => row.accepted).map(row => row.feature), ['area', 'lag_2', 'lag_12']);
  assert.deepEqual(selected.models[0].features.map(term => term.name), ['lag_1', 'mean_3', 'area', 'lag_2', 'lag_12']);
  const missingLastYear = { ...examples.at(-1), lag_12: null };
  assert.equal(predictRidge(missingLastYear, selected.models), predictRidge(missingLastYear, [selected.models[1]]));
  const shortSeason = selectMeterRidgeModels(examples.map(row => ({
    ...row, lag_12: row.targetMonth < '2026-05-01' ? null : row.lag_12,
  })));
  const lastYearCheck = shortSeason.validation.find(row => row.feature === 'lag_12');
  assert.equal(lastYearCheck.monthsCompared, 1);
  assert.equal(lastYearCheck.accepted, false);
});

test('rolling validation can select cycle length, the median and paired seasonality', () => {
  const examples = Array.from({ length: 24 }, (_, index) => {
    const targetMonth = new Date(Date.UTC(2025, index, 1)).toISOString().slice(0, 10);
    const angle = 2 * Math.PI * (index % 12) / 12;
    const month_sin = Math.sin(angle), month_cos = Math.cos(angle);
    const cycle_days = meterCycleDays(monthIndex(targetMonth), 'closing');
    return Array.from({ length: 30 }, (_, unit) => {
      const daily_median_6 = (unit % 5) / 10;
      return { lag_1: 20, mean_3: 20, daily_lag_1: 0.7, daily_mean_3: 0.7,
        cycle_days, daily_median_6, month_sin, month_cos, targetMonth, score: true,
        actual: (0.8 + daily_median_6 + 0.12 * month_sin + 0.08 * month_cos) * cycle_days };
    });
  }).flat();
  const { models, validation } = selectMeterRidgeModels(examples);
  assert.deepEqual(validation.filter(row => row.accepted).map(row => row.feature),
    ['cycle_length', 'median_6', 'seasonality']);
  assert.equal(models[0].dailyRate, true);
  assert.deepEqual(models[0].features.map(term => term.name),
    ['daily_lag_1', 'daily_mean_3', 'daily_median_6', 'month_sin', 'month_cos']);
  assert.equal(models.at(-1).dailyRate, undefined);
});

test('the history-fitted baseline cannot use the target month from any unit', () => {
  const settings = { sourceMonth: '2026-06-01' };
  const histories = new Map([[101, recent], [102, recent.map(reading => ({
    ...reading, consumption: reading.consumption + 2,
  }))]]);
  const expected = fitMeterRidgeArtifact(histories, settings);
  const withTarget = new Map([...histories].map(([unitId, readings]) =>
    [unitId, [...readings, row('2026-07', 99_999)]]));
  assert.equal(expected.models.length, 1);
  assert.deepEqual(fitMeterRidgeArtifact(withTarget, settings), expected);
});

test('default generation persists Ridge even when the latest reading is a spike', async () => {
  const history = [10, 10, 10, 10, 10, 30].map((consumption, index) => ({
    ...row(`2026-0${index + 1}`, consumption), unitId: 1,
  }));
  let inserted;
  const client = { async query(sql, params) {
    if (sql.startsWith('SELECT id, period_start')) return { rows: [{ periodStart: '2026-06-01', waterRate: 23 }] };
    if (sql.includes('FROM meter_readings')) return { rows: history };
    if (sql.includes('AS area FROM units ORDER BY id')) return { rows: [{ id: 1, area: 45 }] };
    if (sql.includes('INSERT INTO billing_forecasts')) inserted = params;
    return { rows: [] };
  } };
  await regenerateForecasts(client, 6, { ridge: null });
  assert.deepEqual(inserted.slice(0, 3), [6, '2026-07-01', 'RIDGE_REGRESSION']);
  const [forecast] = JSON.parse(inserted[3]);
  assert.equal(forecast.forecast_status, 'READY');
  assert.match(forecast.status_reason, /meter-history-through-2026-06-01/);
});

import { createHash } from 'node:crypto';
import { fitMeterRidgeModel, predictRidge, selectMeterRidgeModels } from './ridgeForecast.js';
import { evaluationOnlyCandidates, forecastCandidateSets, forecastFeatureRegistry } from './forecastFeatureRegistry.js';

const alphaGrid = [0.1, 0.3, 1, 3, 10, 30];
const enoughFolds = 4;
const haveFields = (row, fields) => fields.every(field => Number.isFinite(row[field]));
const monthsOf = rows => [...new Set(rows.filter(row => row.score).map(row => row.targetMonth))].sort();

export function forecastPolicyThresholds(env = process.env) {
  const margin = Number(env.FORECAST_FACTOR_MARGIN || 0.02);
  const coverage = Number(env.FORECAST_FACTOR_MIN_COVERAGE || 0.6);
  return {
    margin: Number.isFinite(margin) && margin > 0 && margin < 1 ? margin : 0.02,
    coverage: Number.isFinite(coverage) && coverage > 0 && coverage <= 1 ? coverage : 0.6,
  };
}

function errors(pairs, key) {
  if (!pairs.length) return { mae: null, rmse: null, wape: null };
  let error = 0, squared = 0, actual = 0;
  for (const row of pairs) {
    const delta = Math.abs(row[key] - row.actual);
    error += delta;
    squared += delta ** 2;
    actual += row.actual;
  }
  return { mae: error / pairs.length, rmse: Math.sqrt(squared / pairs.length), wape: actual > 0 ? error * 100 / actual : null };
}

function tuneAlpha(rows, fields) {
  const months = monthsOf(rows);
  if (months.length < 4) return 1;
  const folds = months.slice(-3).map(month => ({
    train: rows.filter(row => row.targetMonth < month),
    test: rows.filter(row => row.score && row.targetMonth === month && haveFields(row, fields)),
  })).filter(({ train, test }) => test.length && train.some(row => haveFields(row, fields)));
  if (folds.length < 2) return 1;
  let best = { alpha: 1, error: Infinity };
  for (const alpha of alphaGrid) {
    let error = 0;
    for (const { train, test } of folds) {
      const model = fitMeterRidgeModel(train, fields, false, alpha);
      for (const row of test) error += Math.abs(predictRidge(row, [model]) - row.actual);
    }
    if (error < best.error - 1e-9 || (Math.abs(error - best.error) <= 1e-9 && alpha === 1)) best = { alpha, error };
  }
  return best.alpha;
}

function fitSpec(rows, spec) {
  if (!spec || spec.id === 'existing') return selectMeterRidgeModels(rows).models;
  const model = fitCandidate(rows, spec.id, spec.fields, spec.alpha);
  return model ? [model] : [];
}

// Match the offline log-scale candidate, including its preselected Ridge penalty.
function fitCandidate(rows, id, fields, alpha) {
  if (id !== 'log_recent_patterns') return fitMeterRidgeModel(rows, fields, false, alpha);
  const transformed = rows.filter(row => fields.every(field => Number.isFinite(row[field]) && row[field] >= 0))
    .map(row => ({ actual: Math.log1p(row.actual),
      ...Object.fromEntries(fields.map(field => [field, Math.log1p(row[field])])) }));
  const model = fitMeterRidgeModel(transformed, fields, false, alpha);
  return model && { ...model, logScale: true };
}

const candidateAlpha = (rows, id, fields) => id === 'log_recent_patterns' ? 10 : tuneAlpha(rows, fields);

const versionOf = (id, fields, alpha) =>
  id + '-' + createHash('sha256').update(JSON.stringify({ fields, alpha })).digest('hex').slice(0, 10);

export function evaluateForecastPolicy(examples, legacyModels, incumbent, { locked = false, ...thresholds } = {}) {
  const { margin, coverage } = { ...forecastPolicyThresholds(), ...thresholds };
  const months = monthsOf(examples).slice(-5);
  const folds = months.map(month => {
    const train = examples.filter(row => row.targetMonth < month);
    const incumbentModels = fitSpec(train, incumbent);
    const fallback = incumbent?.id && incumbent.id !== 'existing' ? selectMeterRidgeModels(train).models : [];
    return {
      train, month, testing: examples.filter(row => row.targetMonth === month && row.score).flatMap(row => {
        const existing = predictRidge(row, [...incumbentModels, ...fallback]);
        return Number.isFinite(existing) ? [{ ...row, existing }] : [];
      }),
    };
  });
  const scoredCount = folds.reduce((sum, fold) => sum + fold.testing.length, 0);
  const comparisons = [];
  let winner = null;
  const activeId = incumbent?.id || 'existing';
  const existingPairs = folds.flatMap(fold => fold.testing);
  comparisons.push({ id: 'existing', fields: incumbent?.fields ?? legacyModels[0]?.features.map(term => term.name) ?? [],
    pairs: existingPairs.length, cycles: folds.filter(fold => fold.testing.length).length,
    coverage: scoredCount ? 1 : 0, trainingCoverage: null, metrics: errors(existingPairs, 'existing'), active: activeId === 'existing' });

  for (const [id, fields] of Object.entries(forecastCandidateSets)) {
    const evaluationOnly = evaluationOnlyCandidates.includes(id);
    const usable = examples.filter(row => haveFields(row, fields)).length;
    const trainingCoverage = examples.length ? usable / examples.length : 0;
    const pairs = [];
    let cycles = 0;
    for (const { train, testing } of folds) {
      const matched = testing.filter(row => haveFields(row, fields));
      if (!matched.length || !train.length) continue;
      const model = fitCandidate(train, id, fields, candidateAlpha(train, id, fields));
      if (!model) continue;
      cycles++;
      for (const row of matched) pairs.push({ ...row, candidate: predictRidge(row, [model]) });
    }
    const metrics = errors(pairs, 'candidate');
    const reference = errors(pairs, 'existing');
    const matchedCoverage = scoredCount ? pairs.length / scoredCount : 0;
    const improvement = reference.wape > 0 && reference.mae > 0 && metrics.wape !== null
      ? Math.min(1 - metrics.mae / reference.mae, 1 - metrics.wape / reference.wape) : null;
    const eligible = cycles >= enoughFolds && trainingCoverage >= coverage && matchedCoverage >= coverage;
    const row = { id, fields, trainingCoverage, coverage: matchedCoverage, pairs: pairs.length, cycles, metrics, reference,
      benchmarks: { lastMonth: errors(pairs, 'lag_1'), threeMonthAverage: errors(pairs, 'mean_3') },
      eligible, improvement, ...(evaluationOnly ? { evaluationOnly } : {}),
    };
    if (!locked && !evaluationOnly && id !== activeId && eligible && improvement !== null && improvement >= margin &&
        (!winner || improvement > winner.improvement)) winner = row;
    comparisons.push(row);
  }
  const spec = winner
    ? { id: winner.id, fields: winner.fields, alpha: candidateAlpha(examples, winner.id, winner.fields) }
    : incumbent?.id !== 'existing' ? incumbent : null;
  const activeModel = spec && !locked ? fitCandidate(examples, spec.id, spec.fields, spec.alpha) : null;
  const usableActive = activeModel ? spec : null;
  const effectiveId = locked ? 'approved_artifact' : usableActive?.id ?? 'existing';
  const active = usableActive
    ? { ...usableActive, version: versionOf(usableActive.id, usableActive.fields, usableActive.alpha) }
    : { id: effectiveId, fields: legacyModels[0]?.features.map(term => term.name) ?? [],
      alpha: legacyModels[0]?.alpha ?? null, version: 'existing-ridge' };
  for (const row of comparisons) row.active = row.id === effectiveId;
  comparisons.push(
    { id: 'last_month', pairs: existingPairs.length, coverage: scoredCount ? 1 : 0, metrics: errors(existingPairs, 'lag_1') },
    { id: 'three_month_average', pairs: existingPairs.length, coverage: scoredCount ? 1 : 0, metrics: errors(existingPairs, 'mean_3') },
  );
  return {
    models: activeModel ? [activeModel, ...legacyModels] : legacyModels,
    report: { active, promoted: Boolean(winner && activeModel), comparisons, months, margin, minimumCoverage: coverage,
      missingValues: 'complete cases', locked, evaluatedPairs: scoredCount,
      featureCoverage: forecastFeatureRegistry.map(feature => ({ ...feature, builder: undefined,
        status: active.fields.includes(feature.name) ? 'active' : feature.status,
        coverage: examples.length ? examples.filter(row => Number.isFinite(row[feature.name])).length / examples.length : 0,
      })),
    },
  };
}


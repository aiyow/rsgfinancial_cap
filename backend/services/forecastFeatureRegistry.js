const identity = name => values => values[name];
const define = (name, data, state, builder = identity(name)) =>
  Object.freeze({ name, data, knownAtForecastTime: true, minCoverage: 0.6, status: state, builder });

export const forecastFeatureRegistry = Object.freeze([
  define('lag_1', 'previous valid metered cycle', 'baseline'),
  define('mean_3', 'three consecutive valid cycles', 'baseline'),
  define('area', 'verified billable area', 'baseline'),
  define('lag_2', 'second previous valid cycle', 'candidate'),
  define('lag_12', 'exact same labeled cycle in the preceding year', 'candidate'),
  define('occupied_ratio', 'verified occupancy intervals', 'candidate'),
  define('avg_headcount', 'verified occupied person-days and occupied days', 'candidate'),
  define('headcount_known', 'verified unit headcount', 'candidate'),
  define('months_since_move_in', 'verified move-in or vacancy-to-occupancy transition', 'candidate',
    values => Number.isFinite(values.months_since_move_in) ? Math.min(24, values.months_since_move_in) : null),
  define('move_in_known', 'occupancy at cycle start', 'candidate'),
  define('days_in_cycle', 'configured closing-date cycle bounds', 'candidate'),
  define('holiday_days', 'calendar entries announced before opening', 'candidate'),
  define('month_sin', 'closing date', 'candidate'),
  define('month_cos', 'closing date', 'candidate'),
  define('avg_temp_c', 'preceding years of stored cycle weather', 'candidate'),
  define('total_rain_mm', 'preceding years of stored cycle weather', 'candidate'),
  define('unit_type', 'verified unit classification', 'disabled'),
]);

const baseline = forecastFeatureRegistry.filter(row => row.status === 'baseline').map(row => row.name);
const additions = {
  baseline: [],
  occupancy: ['occupied_ratio', 'avg_headcount', 'headcount_known'],
  move_in: ['months_since_move_in', 'move_in_known'],
  calendar: ['days_in_cycle', 'holiday_days', 'month_sin', 'month_cos'],
  weather: ['avg_temp_c', 'total_rain_mm'],
  lag_2: ['lag_2'],
  lag_12: ['lag_12'],
};
const uniqueCandidates = [...new Set(Object.values(additions).flat())];
export const forecastCandidateSets = Object.freeze(Object.fromEntries(
  Object.entries({ ...additions, all: uniqueCandidates }).map(([id, fields]) => [id, [...baseline, ...fields]]),
));
export const namedForecastFields = forecastFeatureRegistry.map(feature => feature.name);

export function buildRegisteredFeatures(values) {
  return Object.fromEntries(forecastFeatureRegistry.filter(row => row.status !== 'disabled').map(row => {
    const value = row.builder(values);
    return [row.name, Number.isFinite(value) ? value : null];
  }));
}


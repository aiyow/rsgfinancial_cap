const identity = name => values => values[name];
const define = (name, data, state, builder = identity(name)) =>
  Object.freeze({ name, data, knownAtForecastTime: true, minCoverage: 0.6, status: state, builder });

export const forecastFeatureRegistry = Object.freeze([
  define('lag_1', 'previous valid metered cycle', 'baseline'),
  define('mean_3', 'three consecutive valid cycles', 'baseline'),
  define('area', 'verified billable area', 'baseline'),
  define('lag_2', 'second previous valid cycle', 'candidate'),
  define('lag_12', 'exact same labeled cycle in the preceding year', 'candidate'),
  define('recent_water_activity', 'share of the three prior valid cycles with positive water usage', 'candidate'),
  define('estimated_headcount', 'water-use equivalent from three prior cycles, weighted by cycle days', 'candidate'),
  define('occupied_ratio', 'verified occupancy intervals', 'candidate'),
  define('avg_headcount', 'verified occupied person-days and occupied days', 'candidate'),
  define('headcount_known', 'verified unit headcount', 'candidate'),
  define('months_since_move_in', 'verified move-in or vacancy-to-occupancy transition', 'candidate',
    values => Number.isFinite(values.months_since_move_in) ? Math.min(24, values.months_since_move_in) : null),
  define('move_in_known', 'occupancy at cycle start', 'candidate'),
  define('days_in_cycle', 'configured closing-date cycle bounds', 'candidate'),
  define('holiday_days', 'calendar entries announced before opening', 'candidate'),
  define('academic_break_days', 'local university vacation days announced before the cycle opened', 'candidate'),
  define('month_sin', 'closing date', 'candidate'),
  define('month_cos', 'closing date', 'candidate'),
  define('avg_temp_c', 'preceding years of stored cycle weather', 'candidate'),
  define('total_rain_mm', 'preceding years of stored cycle weather', 'candidate'),
  define('unit_type', 'verified unit classification', 'disabled'),
  define('recent_median', 'median of up to five consecutive measured cycles', 'candidate'),
  define('weighted_usage', 'measured usage with weights halving for each older cycle', 'candidate'),
  define('window_mean', 'mean of up to twelve consecutive measured cycles', 'candidate'),
  define('cycle_adjusted_usage', 'recent mean daily rate times target cycle length', 'candidate'),
  define('occupancy_input', 'verified occupied share or recent share of cycles with positive use', 'candidate'),
  define('occupancy_verified', 'one for a verified occupied share, zero for a water-based estimate', 'candidate'),
  define('headcount_input', 'verified headcount or recent litres per day divided by 115', 'candidate'),
  define('headcount_verified', 'one for verified headcount, zero for water-use equivalent', 'candidate'),
  define('tenure_input', 'verified elapsed months or consecutive cycles with positive use, up to twelve observed cycles for the proxy', 'candidate'),
  define('tenure_verified', 'one for verified elapsed months, zero for activity streak', 'candidate'),
  define('annual_input', 'same month last year or median of up to five recent cycles', 'candidate'),
  define('annual_observed', 'one for observed annual usage, zero for historical median', 'candidate'),
  define('break_input', 'published academic break days or known holiday days in the target cycle', 'candidate'),
  define('break_known', 'one for academic calendar coverage, zero for holiday proxy', 'candidate'),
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
const derived = {
  occupancy_with_estimates: ['occupancy_input', 'occupancy_verified', 'headcount_input', 'headcount_verified'],
  tenure_with_estimates: ['tenure_input', 'tenure_verified'],
  annual_with_estimates: ['annual_input', 'annual_observed'],
  break_with_estimates: ['break_input', 'break_known'],
};
const recentPatterns = ['recent_median', 'weighted_usage', 'lag_2', 'window_mean', 'recent_water_activity', 'cycle_adjusted_usage'];
const evaluationOnly = {
  water_activity: ['recent_water_activity'],
  estimated_headcount: ['estimated_headcount'],
};
export const evaluationOnlyCandidates = Object.freeze(Object.keys(evaluationOnly));
export const forecastCandidateSets = Object.freeze(Object.fromEntries(
  Object.entries({ ...additions, academic_break: ['academic_break_days'], all: uniqueCandidates, ...evaluationOnly,
    ...derived, combined_with_estimates: [...Object.values(derived).flat(), ...additions.calendar, ...additions.weather],
    log_recent_patterns: recentPatterns })
    .map(([id, fields]) => [id, [...baseline, ...fields]]),
));
export const namedForecastFields = forecastFeatureRegistry.map(feature => feature.name);

export function buildRegisteredFeatures(values) {
  return Object.fromEntries(forecastFeatureRegistry.filter(row => row.status !== 'disabled').map(row => {
    const value = row.builder(values);
    return [row.name, Number.isFinite(value) ? value : null];
  }));
}


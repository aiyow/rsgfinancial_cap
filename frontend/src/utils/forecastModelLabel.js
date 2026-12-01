// Display names only: keep stored model identifiers and forecast calculations unchanged.
export function forecastModelLabel(modelName, status) {
  if (status && status !== 'READY') return 'No forecast'
  if (modelName === 'STABLE_RECENT_ENSEMBLE') return 'Stable Recent Months'
  if (modelName === 'RIDGE_REGRESSION') return 'Ridge Regression'
  return modelName ? String(modelName).replaceAll('_', ' ') : 'Unknown model'
}

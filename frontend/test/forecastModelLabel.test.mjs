import assert from 'node:assert/strict'
import test from 'node:test'
import { forecastModelLabel } from '../src/utils/forecastModelLabel.js'

test('stable recent ensemble uses a friendly display label without altering its identifier', () => {
  const modelName = 'STABLE_RECENT_ENSEMBLE'
  assert.equal(forecastModelLabel(modelName), 'Stable Recent Months')
  assert.equal(modelName, 'STABLE_RECENT_ENSEMBLE')
})

test('saved model names remain readable and missing names are unknown', () => {
  assert.equal(forecastModelLabel('LINEAR_REGRESSION'), 'LINEAR REGRESSION')
  assert.equal(forecastModelLabel(null), 'Unknown model')
  assert.equal(forecastModelLabel('OTHER_MODEL'), 'OTHER MODEL')
  assert.equal(forecastModelLabel('RIDGE_REGRESSION', 'READY'), 'Ridge Regression')
})


test('unavailable forecasts hide the default stored regression model', () => {
  for (const status of ['INSUFFICIENT_DATA', 'FLAGGED_READING']) {
    assert.equal(forecastModelLabel('LINEAR_REGRESSION', status), 'No forecast')
    assert.equal(forecastModelLabel('STABLE_RECENT_ENSEMBLE', status), 'No forecast')
  }
  assert.equal(forecastModelLabel('LINEAR_REGRESSION', 'READY'), 'LINEAR REGRESSION')
})

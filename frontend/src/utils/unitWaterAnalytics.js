import { chartNumber } from './forecastChart.js'
import { DEFAULT_MONTH_RANGE, monthKey, monthlyRange } from './monthlyRange.js'

function nonnegative(value) {
  const number = chartNumber(value)
  return number !== null && number >= 0 ? number : null
}

function label(key) {
  return new Date(`${key}-01T00:00:00Z`).toLocaleDateString('en-PH', { month: 'short', year: 'numeric', timeZone: 'UTC' })
}

export function buildUnitWaterAnalytics(history = [], forecasts = [], range = DEFAULT_MONTH_RANGE, previewSource) {
  const sourceMonth = monthKey(previewSource?.basedOnPeriodStart)
  const visibleHistory = sourceMonth
    ? history.filter(row => {
      const month = monthKey(row.periodStart)
      return month && month <= sourceMonth
    })
    : history
  const visibleForecasts = sourceMonth
    ? forecasts.filter(row => String(row.basedOnPeriodId) === String(previewSource.basedOnPeriodId))
    : forecasts
  const byMonth = new Map()
  const orderedHistory = [...visibleHistory].sort((a, b) => String(a.periodStart).localeCompare(String(b.periodStart))
    || Number(a.billingPeriodId || 0) - Number(b.billingPeriodId || 0))
  for (const reading of orderedHistory) {
    const key = monthKey(reading.periodStart)
    if (!key) continue
    const valid = reading.validationStatus === 'VALID'
    byMonth.set(key, {
      month: key, label: label(key),
      billingPeriodId: reading.billingPeriodId,
      actualConsumption: valid ? nonnegative(reading.consumption) : null,
      actualWaterBill: valid ? nonnegative(reading.waterCharge) : null,
      actualMeterReading: valid ? nonnegative(reading.currentReading) : null,
      estimatedConsumption: null, estimatedWaterBill: null, estimatedMeterReading: null,
    })
  }
  const actualMonths = [...byMonth.keys()]
  const latestMonth = actualMonths.at(-1)
  const latestReading = [...byMonth.values()].filter(row => row.actualConsumption !== null).at(-1) || null
  const latestMeterReading = [...byMonth.values()].findLast(row => row.actualMeterReading !== null) || null
  const latestForecast = visibleForecasts.filter(row => monthKey(row.forecastForMonth)).sort((a, b) =>
    String(a.forecastForMonth).localeCompare(String(b.forecastForMonth))
      || String(a.generatedAt || '').localeCompare(String(b.generatedAt || ''))).at(-1) || null
  const forecastMonth = monthKey(latestForecast?.forecastForMonth)
  const predictedConsumption = nonnegative(latestForecast?.predictedConsumption)
  const hasMeterBaseline = latestMeterReading && latestMeterReading.month === latestMonth
    && (latestForecast?.basedOnPeriodId == null || String(latestForecast.basedOnPeriodId) === String(latestMeterReading.billingPeriodId))
  const forecast = latestForecast?.status === 'READY' && (!latestMonth || forecastMonth > latestMonth)
    ? {
      ...latestForecast, label: label(forecastMonth), consumption: predictedConsumption,
      waterBill: nonnegative(latestForecast.estimatedWaterCharge),
      meterReading: hasMeterBaseline && predictedConsumption !== null
        ? latestMeterReading.actualMeterReading + predictedConsumption : null,
    }
    : null
  if (forecast && (forecast.consumption !== null || forecast.waterBill !== null)) {
    byMonth.set(forecastMonth, {
      month: forecastMonth, label: `${label(forecastMonth)} estimate`,
      actualConsumption: null, actualWaterBill: null, actualMeterReading: null,
      estimatedConsumption: forecast.consumption, estimatedWaterBill: forecast.waterBill, estimatedMeterReading: forecast.meterReading,
    })
  }
  const rangeData = monthlyRange([...byMonth.values()], range, {
    isActual: row => !forecast || row.month !== forecastMonth,
    projectionFields: ['estimatedConsumption', 'estimatedWaterBill'],
  })
  const rows = rangeData.rows.map(row => {
    if (row.label) return row
    const month = monthKey(row.month)
    return { month, label: label(month), actualConsumption: null, actualWaterBill: null, actualMeterReading: null,
      estimatedConsumption: null, estimatedWaterBill: null, estimatedMeterReading: null }
  })
  return { rows, historyMonths: rangeData.historyMonths, latestReading, latestMeterReading, forecast, latestForecast,
    flaggedCount: visibleHistory.filter(row => row.validationStatus === 'FLAGGED').length }
}

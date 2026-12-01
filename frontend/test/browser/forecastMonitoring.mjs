import assert from 'node:assert/strict'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const base = process.env.TEST_BASE_URL || 'http://127.0.0.1:5173'
const user = { id: 1, role: 'SUPER_ADMIN', fullName: 'Forecast Tester', isActive: true, approvalStatus: 'APPROVED' }
const details = { version: 'baseline-test', alpha: 0.1, trainingRows: 900, intercept: 6, multiplier: 1, trainedAt: '2026-12-01T00:00:00Z',
  contributions: [{ name: 'lag_1', value: 8, standardized: 1, coefficient: 2, contribution: 2 }] }
const diagnostics = [{ unitId: 1, unitNumber: '513', forecastForMonth: '2026-07-01', predictedConsumption: 8,
  actualConsumption: 9, absoluteError: 1, modelName: 'RIDGE_REGRESSION', status: 'READY', actualValidationStatus: 'VALID', sampleCount: 6, details }]
const weather = { source: 'Open-Meteo historical archive (ERA5)', enabled: true, rowCount: 2521, provisional: 2, last: '2026-11-25', succeededAt: '2026-12-01T00:00:00Z' }
const metrics = { mae: 1.8, rmse: 2.1, wape: 32 }
const report = { active: { id: 'baseline' }, comparisons: [
  { id: 'baseline', metrics, pairs: 682, cycles: 5, coverage: 1, trainingCoverage: 1, active: true },
  { id: 'lag_12', metrics, pairs: 136, cycles: 1, coverage: 0.2, trainingCoverage: 0.18 },
], minimumCoverage: 0.6, margin: 0.02, featureCoverage: [{ name: 'lag_12', data: 'Previous year', status: 'candidate', coverage: 0.18 }] }
const monitoring = { latest: { report, evaluatedAt: '2026-12-01T00:00:00Z' }, quality: { missingBaseline: 142, stale: 0, weather, calendar: { year: 2027, verified: true, entryCount: 18 } } }

const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  for (const width of [1366, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' })
    await context.addInitScript(person => {
      localStorage.setItem('condo_user', JSON.stringify(person))
      localStorage.setItem('condo_token', 'mock-only')
    }, user)
    let evaluated = 0
    let calendarEntries = []
    await context.route('**/api/**', async route => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      let body = { user }
      if (path === '/api/notifications') body = { notifications: [], unreadCount: 0 }
      if (path === '/api/units') body = { units: [] }
      if (path === '/api/prescriptive-recommendations') body = { recommendations: [] }
      if (path === '/api/analytics/overview') body = { latestForecast: { total: 1, ready: 1, forecastForMonth: '2026-08-01' },
        diagnostics, flaggedReadings: [], chartSeries: [], evaluationHistory: [], factorMonitoring: monitoring }
      if (path === '/api/analytics/factor-comparison/evaluate') {
        assert.equal(request.method(), 'POST')
        evaluated++
        body = { message: 'Evaluation complete. The saved forecast is retained.' }
      }
      if (path === '/api/forecast-settings') body = { weather, calendar: { supported: true, entries: calendarEntries } }
      if (path === '/api/forecast-settings/weather/refresh') {
        assert.equal(request.method(), 'POST')
        body = { message: 'Weather sync requested.' }
      }
      if (path === '/api/forecast-settings/calendar') {
        const entry = { ...request.postDataJSON(), id: '1', editable: true }
        calendarEntries = [entry]
        body = { entry }
      }
      return route.fulfill({ json: body })
    })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(base + '/super-admin/analytics')
    await page.getByRole('heading', { name: 'Factor comparison', exact: true }).waitFor()
    await page.getByRole('rowheader', { name: 'Baseline + lag 12' }).waitFor()
    await page.getByRole('button', { name: 'Evaluate factors' }).click()
    await page.getByText('Evaluation complete. The saved forecast is retained.').waitFor()
    assert.equal(evaluated, 1)
    await page.getByRole('button', { name: 'Why this forecast?' }).click()
    const dialog = page.getByRole('dialog', { name: 'Forecast explanation for Unit 513' })
    await dialog.getByText('baseline-test').waitFor()
    await dialog.getByRole('columnheader', { name: 'Contribution', exact: true }).waitFor()
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

    await page.goto(base + '/settings')
    await page.getByRole('heading', { name: 'Water forecast data' }).waitFor()
    await page.getByText('2521', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Sync weather' }).click()
    await page.getByText('Weather sync requested.', { exact: true }).waitFor()
    await page.getByLabel('Date', { exact: true }).fill('2026-12-15')
    await page.getByLabel('Name', { exact: true }).fill('Test school break')
    await page.getByLabel('Type', { exact: true }).selectOption('school_break')
    await page.getByRole('button', { name: 'Add date' }).click()
    const row = page.getByRole('row').filter({ hasText: 'Test school break' })
    await row.getByRole('button', { name: 'Edit' }).click()
    assert.equal(await page.getByLabel('Name', { exact: true }).inputValue(), 'Test school break')
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    assert.deepEqual(errors, [])
    await context.close()
    console.log(width + 'px: factor evaluation, forecast drawer, archive status, and calendar editing passed')
  }
} finally {
  await browser.close()
}


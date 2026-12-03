import assert from 'node:assert/strict'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const base = process.env.TEST_BASE_URL || 'http://127.0.0.1:5173'
const chartSeries = Array.from({ length: 27 }, (_, index) => ({
  month: new Date(Date.UTC(2024, 8 + index, 1)).toISOString().slice(0, 10),
  actualConsumption: index < 26 ? 30 : null,
  actualWaterBill: index < 26 ? 690 : null,
  projectedConsumption: index === 26 ? 19 : null,
  projectedWaterBill: index === 26 ? 437 : null,
}))
const unit = { id: 1, unitNumber: '231', floor: '2', relationshipType: 'OWNER' }
const unitHistory = chartSeries.slice(0, -1).map((row, index) => ({
  periodStart: row.month, billingPeriodId: index + 1, validationStatus: 'VALID',
  consumption: row.actualConsumption, waterCharge: row.actualWaterBill,
  previousReading: index * 30, currentReading: (index + 1) * 30,
}))
const unitForecast = { basedOnPeriodId: 26, forecastForMonth: '2026-11-01', status: 'READY',
  predictedConsumption: 19, estimatedWaterCharge: 437 }
const user = { id: 1, role: 'ADMIN', fullName: 'Analytics Tester', isActive: true, approvalStatus: 'APPROVED' }
const responses = {
  '/api/auth/me': { user },
  '/api/notifications': { notifications: [], unreadCount: 0 },
  '/api/units': { units: [unit] },
  '/api/analytics/units/1': { unit, history: unitHistory, forecasts: [unitForecast] },
  '/api/prescriptive-recommendations': { recommendations: [] },
  '/api/analytics/overview': {
    latestForecast: { total: 3, ready: 2, excluded: 1, forecastForMonth: '2026-11-01', modelName: 'RIDGE_REGRESSION' },
    evaluationHistory: [],
    diagnostics: [
      { unitId: 1, unitNumber: '231', forecastForMonth: '2026-07-01', predictedConsumption: 16.598,
        actualConsumption: 27.09, absoluteError: 10.492, modelName: 'RIDGE_REGRESSION', status: 'READY',
        actualValidationStatus: 'VALID', details: { version: 'fixture-version' } },
      { unitId: 2, unitNumber: '232', forecastForMonth: '2026-07-01', predictedConsumption: null,
        actualConsumption: 0, absoluteError: null, status: 'INSUFFICIENT_DATA', actualValidationStatus: 'VALID',
        reason: 'Four of five required consecutive valid months are available.' },
    ],
    flaggedReadings: [],
    metrics: {},
    chartSeries,
  },
}

const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  for (const [width, routeName] of [[1366, 'admin'], [390, 'admin'], [320, 'admin'], [1366, 'collector'], [1366, 'super-admin']]) {
    const role = { admin: 'ADMIN', collector: 'COLLECTOR', 'super-admin': 'SUPER_ADMIN' }[routeName]
    const account = { ...user, role }
    const context = await browser.newContext({ viewport: { width, height: 900 } })
    await context.addInitScript(user => {
      localStorage.setItem('condo_token', 'mock-only')
      localStorage.setItem('condo_user', JSON.stringify(user))
    }, account)
    await context.route('**/api/**', async route => {
      assert.equal(route.request().method(), 'GET')
      const path = new URL(route.request().url()).pathname
      assert.ok(Object.hasOwn(responses, path), 'Unexpected request to ' + path)
      await route.fulfill({ json: path === '/api/auth/me' ? { user: account } : responses[path] })
    })

    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(base + '/' + routeName + '/analytics')
    const cards = ['Historical vs Projected Water Consumption', 'Historical vs Projected Water Bill']
      .map(title => page.locator('.collector-chart-panel').filter({
        has: page.getByRole('heading', { name: title, exact: true }),
      }))

    for (const card of cards) {
      await card.getByText('Historical actual', { exact: true }).waitFor()
      await card.getByText('Projected forecast', { exact: true }).waitFor()
      assert.equal(await card.getByText('Prescriptive insights', { exact: true }).count(), 0)
      assert.equal(await card.getByRole('button', { name: 'Show details', exact: true }).count(), 0)
    }

    const range = page.getByRole('combobox', { name: 'Water chart range', exact: true })
    assert.equal(await range.inputValue(), '12')
    assert.deepEqual(await range.locator('option').allTextContents(), ['Last 3 months', 'Last 6 months', 'Last 12 months', 'Last 24 months', 'All history'])
    await range.selectOption('3')
    for (const card of cards) {
      await card.getByText('Aug 2026', { exact: true }).waitFor()
      await card.getByText('Nov 2026', { exact: true }).waitFor()
    }
    await range.selectOption('ALL')
    for (const card of cards) await card.getByText('Sep 2024', { exact: true }).waitFor()
    const unitRange = page.getByRole('combobox', { name: 'Unit chart range', exact: true })
    assert.equal(await unitRange.inputValue(), '12')
    await unitRange.selectOption('24')
    assert.equal(await unitRange.inputValue(), '24')
    await page.getByRole('heading', { name: 'Prescriptive Recommendations', exact: true }).waitFor()

    const results = page.getByRole('region', { name: 'Predicted versus actual results' })
    const forecast = results.getByRole('row').filter({ has: page.getByRole('rowheader', { name: 'Unit 231' }) })
    await forecast.getByRole('cell', { name: 'July 2026', exact: true }).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Show forecast quality metrics', exact: true }).count(), role === 'SUPER_ADMIN' ? 1 : 0)
    assert.equal(await page.getByRole('region', { name: 'Forecast quality metrics', exact: true, includeHidden: true }).count(), role === 'SUPER_ADMIN' ? 1 : 0)
    assert.equal(await results.getByRole('button', { name: 'Why this forecast?' }).count(), role === 'COLLECTOR' ? 0 : 1)
    assert.deepEqual((await results.getByRole('columnheader').allTextContents()).map(label => label.trim()),
      ['Unit', 'Forecast month', 'Predicted', 'Actual', 'Absolute error', 'Status'])
    assert.equal(await forecast.locator('time').getAttribute('datetime'), '2026-07')
    assert.equal(await forecast.getByText('16.598 m³', { exact: true }).count(), 1)
    assert.equal(await forecast.getByText('Ridge Regression', { exact: true }).count(), 0)
    assert.equal(await page.getByText('Ridge Regression', { exact: true }).count(), 0)
    assert.equal(await page.getByRole('button', { name: 'Refresh forecasts', exact: true }).count(), role === 'SUPER_ADMIN' ? 1 : 0)
    assert.equal(await forecast.getByRole('cell', { name: '27.090 m³', exact: true }).count(), 1)
    assert.equal(await forecast.getByRole('cell', { name: '10.492 m³', exact: true }).count(), 1)
    assert.equal(await results.getByText('Four of five required consecutive valid months are available.').count(), 1)
    assert.equal(await results.getByRole('cell', { name: '0.000 m³', exact: true }).count(), 1)
    assert.equal(await results.evaluate(region => region.scrollWidth > region.clientWidth), width < 700)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'No horizontal overflow')
    assert.deepEqual(errors, [])
    await context.close()
    console.log(routeName + ' ' + width + 'px: chart controls, results table, and forecast quality access passed')
  }
  const context = await browser.newContext({ viewport: { width: 390, height: 900 }, serviceWorkers: 'block' })
  const resident = { ...user, role: 'RESIDENT' }
  await context.addInitScript(account => {
    localStorage.setItem('condo_token', 'mock-only')
    localStorage.setItem('condo_user', JSON.stringify(account))
  }, resident)
  const residentResponses = {
    '/api/auth/me': { user: resident }, '/api/notifications': { notifications: [], unreadCount: 0 },
    '/api/bills': { bills: [] }, '/api/prescriptive-recommendations/resident': { recommendations: [] },
    '/api/analytics/resident': { units: [{ ...unit, history: unitHistory, forecast: unitForecast }] },
  }
  await context.route('**/api/**', route => route.fulfill({ json: residentResponses[new URL(route.request().url()).pathname] ?? {} }))
  const page = await context.newPage()
  await page.goto(base + '/resident/dashboard')
  const range = page.getByRole('combobox', { name: 'Water chart range', exact: true })
  assert.equal(await range.inputValue(), '12')
  await range.selectOption('ALL')
  for (const title of ['Monthly Water Bill', 'Meter-reading forecast']) {
    const card = page.locator('.resident-chart-card').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
    await card.getByText('Sep 2024', { exact: true }).waitFor()
    await card.getByText('Nov 2026 estimate', { exact: true }).waitFor()
  }
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await context.close()
  console.log('resident 390px: shared range and next-month estimates passed')
} finally {
  await browser.close()
}

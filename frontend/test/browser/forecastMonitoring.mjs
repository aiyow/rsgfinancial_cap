import assert from 'node:assert/strict'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const base = process.env.TEST_BASE_URL || 'http://127.0.0.1:5173'
const user = { id: 1, role: 'SUPER_ADMIN', fullName: 'Forecast Tester', isActive: true, approvalStatus: 'APPROVED' }
const details = { version: 'baseline-test', alpha: 0.1, trainingRows: 900, intercept: 6, multiplier: 1, trainedAt: '2026-12-01T00:00:00Z',
  fallback: true, missingPreferredInputs: ['lag_12'],
  contributions: [{ name: 'lag_1', value: 8, standardized: 1, coefficient: 2, contribution: 2 }] }
const diagnostics = [{ unitId: 1, unitNumber: '513', forecastForMonth: '2026-07-01', predictedConsumption: 8,
  actualConsumption: 9, absoluteError: 1, modelName: 'RIDGE_REGRESSION', status: 'READY', actualValidationStatus: 'VALID', sampleCount: 6, details }]
const weather = { source: 'Open-Meteo historical archive (ERA5)', enabled: true, rowCount: 2521, provisional: 2, last: '2026-11-25', succeededAt: '2026-12-01T00:00:00Z' }
const weatherSettings = { ...weather, available: true, monthlyHistory: [
  { month: '2026-11-01', averageTemperatureC: 27.3, totalRainfallMm: 85, storedDays: 25, daysInMonth: 30, provisionalDays: 2 },
  { month: '2025-12-01', averageTemperatureC: 26.4, totalRainfallMm: 42.5, storedDays: 31, daysInMonth: 31, provisionalDays: 0 },
] }
const metrics = { mae: 1.8, rmse: 2.1, wape: 32 }
const report = { active: { id: 'baseline', fields: ['lag_1', 'mean_3', 'area'] }, comparisons: [
  { id: 'baseline', metrics, pairs: 682, cycles: 5, coverage: 1, trainingCoverage: 1, active: true },
  { id: 'lag_12', metrics, pairs: 136, cycles: 1, coverage: 0.2, trainingCoverage: 0.18 },
  { id: 'water_activity', metrics, pairs: 682, cycles: 5, coverage: 1, trainingCoverage: 1, evaluationOnly: true },
  { id: 'estimated_headcount', metrics, pairs: 682, cycles: 5, coverage: 1, trainingCoverage: 1, evaluationOnly: true },
  { id: 'academic_break', metrics, pairs: 136, cycles: 1, coverage: 0.2, trainingCoverage: 0.18, eligible: false },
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
    const pupChristmas = { date: '2026-12-23', endDate: '2027-01-05', name: 'Christmas vacation',
      source: 'PUP Sta. Mesa · AY 2026–2027', sourceUrl: 'https://www.pup.edu.ph/about/calendar' }
    const pupSummer = { ...pupChristmas, date: '2027-06-01', endDate: '2027-08-15', name: 'Long vacation' }
    let calendarEntries = [
      { id: 'pup-2026-christmas-vacation', key: 'pup-2026-christmas-vacation', ...pupChristmas, published: pupChristmas, type: 'school_break', editable: true },
      { id: 'pup-2027-long-vacation', key: 'pup-2027-long-vacation', ...pupSummer, published: pupSummer, type: 'school_break', editable: true },
      { id: '9', key: 'public-2025', date: '2025-01-01', name: "New Year's Day", type: 'holiday', editable: false, source: 'Philippine Proclamation' },
      { id: '10', key: 'staff-10', date: '2026-12-01', name: 'Test long weekend', type: 'long_weekend', editable: true, source: 'Staff (1)' },
    ]
    const calendarWrites = []
    const calendarDeletes = []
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
      if (path === '/api/forecast-settings') body = { weather: weatherSettings, calendar: {
        supported: true, rangeSupported: true, deletionSupported: true, entries: calendarEntries,
      } }
      if (path === '/api/forecast-settings/weather/refresh') {
        assert.equal(request.method(), 'POST')
        body = { message: 'Weather sync requested.' }
      }
      if (path === '/api/forecast-settings/calendar') {
        const draft = request.postDataJSON()
        calendarWrites.push(draft)
        const previous = calendarEntries.find(item => item.id === draft.id)
        const id = String(20 + calendarWrites.length)
        const entry = { ...draft, id, key: previous?.key ?? 'staff-' + id, editable: true, source: 'Staff (1)',
          ...(previous?.published ? { published: previous.published, revised: true } : {}) }
        calendarEntries = [...calendarEntries.filter(item => item.key !== entry.key), entry]
        body = { entry }
      }
      if (path.startsWith('/api/forecast-settings/calendar/')) {
        assert.equal(request.method(), 'DELETE')
        const id = path.split('/').at(-1)
        calendarDeletes.push(id)
        const previous = calendarEntries.find(item => item.id === id)
        assert.ok(previous)
        const entry = previous.published ? { ...previous, ...previous.published, id: previous.key, revised: false } : null
        calendarEntries = calendarEntries.filter(item => item.id !== id)
        if (entry) calendarEntries.push(entry)
        body = { key: previous.key, entry }
      }
      return route.fulfill({ json: body })
    })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(base + '/super-admin/analytics')
    const quality = page.getByRole('region', { name: 'Forecast quality metrics', exact: true })
    const factorHeading = page.getByRole('heading', { name: 'Factor comparison', exact: true })
    await factorHeading.waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: 'Show forecast quality metrics', exact: true }).click()
    await quality.getByRole('heading', { name: 'Factor comparison', exact: true }).waitFor()
    await quality.getByRole('rowheader', { name: 'Baseline + lag 12' }).waitFor()
    await quality.getByRole('rowheader', { name: /Baseline \+ recent water activity/ }).getByText('Evaluation only').waitFor()
    await quality.getByRole('rowheader', { name: /Baseline \+ estimated headcount/ }).getByText('Evaluation only').waitFor()
    await quality.getByRole('rowheader', { name: /Baseline \+ academic vacation/ }).waitFor()
    await quality.getByText('Preferred inputs').waitFor()
    if (width === 1366) assert.ok(await quality.getByRole('region', { name: 'Forecast candidate comparisons' })
      .evaluate(region => region.scrollWidth <= region.clientWidth))
    await page.getByRole('button', { name: 'Evaluate factors' }).click()
    await page.getByText('Evaluation complete. The saved forecast is retained.').waitFor()
    assert.equal(evaluated, 1)
    await page.getByRole('button', { name: 'Hide forecast quality metrics', exact: true }).click()
    await factorHeading.waitFor({ state: 'hidden' })
    const results = page.getByRole('region', { name: 'Predicted versus actual results' })
    assert.deepEqual((await results.getByRole('columnheader').allTextContents()).map(label => label.trim()),
      ['Unit', 'Forecast month', 'Predicted', 'Actual', 'Absolute error', 'Status'])
    assert.equal(await results.getByText('baseline-test', { exact: true }).count(), 0)
    await page.getByRole('button', { name: 'Why this forecast?' }).click()
    const dialog = page.getByRole('dialog', { name: 'Forecast explanation for Unit 513' })
    await dialog.getByText('baseline-test').waitFor()
    await dialog.getByText(/Missing inputs for the preferred model include Same cycle last year/).waitFor()
    await dialog.getByRole('columnheader', { name: 'Contribution', exact: true }).waitFor()
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))

    await page.goto(base + '/settings')
    await page.getByRole('link', { name: 'Open Water Forecast Data', exact: true }).click()
    const forecastTabs = page.getByRole('tablist', { name: 'Water forecast data', exact: true })
    const weatherTab = forecastTabs.getByRole('tab', { name: 'Weather', exact: true })
    const calendarTab = forecastTabs.getByRole('tab', { name: 'Holiday Calendar', exact: true })
    await page.getByText('2521', { exact: true }).waitFor()
    assert.equal(await forecastTabs.getByRole('tab').count(), 4)
    assert.equal(await weatherTab.getAttribute('aria-selected'), 'true')
    assert.equal(await page.getByLabel('Date', { exact: true }).count(), 0)
    const weatherHistory = page.getByRole('region', { name: 'Monthly weather history', exact: true })
    const historyYear = page.getByRole('combobox', { name: 'Weather history year' })
    assert.equal(await historyYear.inputValue(), '2026')
    const recentMonth = weatherHistory.getByRole('row').filter({ hasText: 'November 2026' })
    await recentMonth.getByText('27.3 °C', { exact: true }).waitFor()
    assert.deepEqual(await recentMonth.getByRole('cell').allTextContents(), ['27.3 °C', '85.0 mm', '25 / 30', 'Partial2 provisional days'])
    await historyYear.selectOption('2025')
    await weatherHistory.getByRole('rowheader', { name: 'December 2025' }).waitFor()
    await weatherHistory.getByRole('cell', { name: 'Complete', exact: true }).waitFor()
    assert.equal(await recentMonth.count(), 0)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await page.getByRole('button', { name: 'Sync weather' }).click()
    await page.getByText('Weather sync requested.', { exact: true }).waitFor()
    await weatherTab.focus()
    await weatherTab.press('ArrowRight')
    await page.getByRole('tabpanel', { name: 'Holiday Calendar', exact: true }).waitFor()
    assert.equal(await calendarTab.getAttribute('aria-selected'), 'true')
    assert.equal(await page.getByRole('button', { name: 'Sync weather', exact: true }).count(), 0)
    const academic = page.getByRole('region', { name: 'Academic breaks', exact: true })
    await academic.getByRole('heading', { name: 'PUP Sta. Mesa', exact: true }).waitFor()
    await academic.getByText('Long vacation', { exact: true }).waitFor()
    await page.getByRole('combobox', { name: 'Holiday year' }).selectOption('2025')
    assert.ok(await academic.getByRole('heading', { name: 'PUP Sta. Mesa', exact: true }).isVisible())
    await academic.getByRole('button', { name: 'Edit Christmas vacation', exact: true }).click()
    const editor = page.getByRole('dialog', { name: 'Edit calendar entry' })
    assert.equal(await editor.getByLabel('Start date', { exact: true }).inputValue(), '2026-12-23')
    assert.equal(await editor.getByLabel('End date', { exact: true }).inputValue(), '2027-01-05')
    assert.equal(await editor.getByRole('combobox', { name: 'Type' }).isDisabled(), true)
    await editor.getByLabel('End date', { exact: true }).fill('2027-01-06')
    await editor.getByRole('button', { name: 'Save changes', exact: true }).click()
    await editor.waitFor({ state: 'hidden' })
    await academic.getByText('23 Dec 2026 – 6 Jan 2027', { exact: true }).waitFor()
    await academic.getByText(/Staff edit · Published dates 23 Dec 2026 – 5 Jan 2027/).waitFor()
    assert.equal(calendarWrites[0].id, 'pup-2026-christmas-vacation')
    assert.equal(calendarWrites[0].endDate, '2027-01-06')
    await page.getByRole('combobox', { name: 'Holiday year' }).selectOption('2026')
    await page.getByRole('button', { name: 'Edit Test long weekend', exact: true }).click()
    await editor.getByLabel('End date', { exact: true }).fill('2026-12-03')
    await editor.getByRole('button', { name: 'Save changes', exact: true }).click()
    await page.getByRole('region', { name: 'Holiday calendar', exact: true }).getByText('1 Dec 2026 – 3 Dec 2026').waitFor()
    assert.equal(calendarWrites[1].endDate, '2026-12-03')
    assert.ok(await academic.getByText('23 Dec 2026 – 6 Jan 2027', { exact: true }).isVisible())

    const addBreak = academic.getByRole('button', { name: 'Add academic break' })
    await addBreak.click()
    const addEditor = page.getByRole('dialog', { name: 'Add calendar entry' })
    await addEditor.getByLabel('Name', { exact: true }).fill('Another campus vacation')
    await addEditor.getByLabel('Start date', { exact: true }).fill('2026-12-15')
    await addEditor.getByLabel('End date', { exact: true }).fill('2026-12-18')
    await addEditor.getByLabel('Source link (optional)', { exact: true }).fill('https://example.org/term-calendar')
    await addEditor.getByRole('button', { name: 'Add entry', exact: true }).click()
    await academic.getByText('Another campus vacation', { exact: true }).waitFor()
    assert.equal(calendarWrites[2].sourceUrl, 'https://example.org/term-calendar')
    await addBreak.click()
    await addEditor.getByRole('button', { name: 'Cancel', exact: true }).click()
    await addEditor.waitFor({ state: 'hidden' })
    assert.equal(calendarWrites.length, 3)

    await page.getByRole('button', { name: 'Edit Test long weekend', exact: true }).click()
    await editor.getByRole('button', { name: 'Delete entry', exact: true }).click()
    const deletion = page.getByRole('dialog', { name: 'Delete calendar entry?', exact: true })
    await deletion.getByRole('button', { name: 'Keep entry', exact: true }).click()
    await editor.getByRole('button', { name: 'Delete entry', exact: true }).click()
    assert.equal(calendarDeletes.length, 0)
    await deletion.getByRole('button', { name: 'Delete entry', exact: true }).click()
    await page.getByText('Calendar entry deleted.', { exact: true }).waitFor()
    assert.equal(await page.getByRole('rowheader', { name: 'Test long weekend', exact: true }).count(), 0)
    assert.deepEqual(calendarDeletes, ['22'])

    await academic.getByRole('button', { name: 'Edit Christmas vacation', exact: true }).click()
    await editor.getByRole('button', { name: 'Reset to published dates', exact: true }).click()
    const reset = page.getByRole('dialog', { name: 'Restore published dates?', exact: true })
    await reset.getByRole('button', { name: 'Reset to published dates', exact: true }).click()
    await academic.getByText('23 Dec 2026 – 5 Jan 2027', { exact: true }).waitFor()
    assert.deepEqual(calendarDeletes, ['22', '21'])
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    assert.deepEqual(errors, [])
    await context.close()
    console.log(width + 'px: factor evaluation, forecast drawer, monthly weather history, and calendar editing passed')
  }

  const context = await browser.newContext()
  const admin = { ...user, role: 'ADMIN' }
  await context.addInitScript(person => {
    localStorage.setItem('condo_user', JSON.stringify(person))
    localStorage.setItem('condo_token', 'mock-only')
  }, admin)
  const restrictedCalls = []
  await context.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname
    if (path.startsWith('/api/occupancy-history') || path.startsWith('/api/analytics/imports')) restrictedCalls.push(path)
    const body = path === '/api/forecast-settings' ? { weather, calendar: { supported: true, entries: [] } }
      : path === '/api/notifications' ? { notifications: [], unreadCount: 0 } : { user: admin }
    await route.fulfill({ json: body })
  })
  const page = await context.newPage()
  await page.goto(base + '/admin/forecast-data?view=uploads')
  await page.getByRole('heading', { name: 'Weather archive', exact: true }).waitFor()
  const forecastTabs = page.getByRole('tablist', { name: 'Water forecast data', exact: true })
  assert.deepEqual(await forecastTabs.getByRole('tab').allTextContents(), ['Weather', 'Holiday Calendar'])
  assert.deepEqual(restrictedCalls, [])
  await context.close()
} finally {
  await browser.close()
}


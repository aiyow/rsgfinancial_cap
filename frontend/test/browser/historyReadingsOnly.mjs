import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import ExcelJS from '../../../backend/node_modules/exceljs/excel.js'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const directory = process.env.TEST_ARTIFACT_DIR || fileURLToPath(new URL('../../../artifacts/history-readings-only/', import.meta.url))
const base = process.env.TEST_BASE_URL || 'http://127.0.0.1:5173'
await mkdir(directory, { recursive: true })
const workbook = new ExcelJS.Workbook()
workbook.addWorksheet('Readings').addRows([['UNIT', 'PREVIOUS', 'CURRENT', 'WRATE'], ['101', 100, 110, 23], ['102', 200, 205, 23]])
const buffer = Buffer.from(await workbook.xlsx.writeBuffer())
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  for (const width of [1366, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } })
    const user = { id: 1, role: 'SUPER_ADMIN', fullName: 'History Import Tester', isActive: true, approvalStatus: 'APPROVED' }
    await context.addInitScript(user => { localStorage.setItem('condo_user', JSON.stringify(user)); localStorage.setItem('condo_token', 'mock-only') }, user)
    let imported = false, releaseImport, failImport = false, invalidPreview = true, stalePreview = false
    const mismatch = 'PREVIOUS is 100 m³. It must match the saved CURRENT of 101 m³ for August 2026.'
    const rows = [{ rowNumber: 2, unitId: 1, unitNumber: '101', previousReading: 100, currentReading: 110, consumption: 10, waterRate: 23, errors: [], warnings: [] },
      { rowNumber: 3, unitId: 2, unitNumber: '102', previousReading: 200, currentReading: 205, consumption: 5, waterRate: 23, errors: [], warnings: [] }]
    await context.route('**/api/**', async route => {
      const req = route.request(), path = new URL(req.url()).pathname
      if (path === '/api/auth/me') return route.fulfill({ json: { user } })
      if (path === '/api/notifications') return route.fulfill({ json: { notifications: [], unreadCount: 0 } })
      if (path === '/api/analytics/imports/preview') return route.fulfill({ json: {
        periodMonth: '2026-09', valid: !invalidPreview, rows: invalidPreview ? [{ ...rows[0], errors: [mismatch] }, rows[1]] : rows,
        errors: [], warnings: [], summary: { rowCount: 2, unitCount: 2, errorCount: Number(invalidPreview), warningCount: 0, continuityErrorCount: Number(invalidPreview) },
      } })
      if (path === '/api/analytics/imports') {
        if (req.method() === 'POST') {
          assert.equal(req.postDataBuffer().toString('latin1').includes('name="waterRatePerCubicM"'), false)
          await new Promise(resolve => { releaseImport = resolve })
          if (stalePreview) return route.fulfill({ status: 409, json: { code: 'METER_CONTINUITY_MISMATCH', message: 'Unit 101. ' + mismatch } })
          if (failImport) return route.fulfill({ status: 500, json: { message: 'Fixture import failed. Please try again.' } })
          imported = true
          return route.fulfill({ status: 201, json: { message: 'Imported 2 readings for September 2026.' } })
        }
        return route.fulfill({ json: { imports: imported ? [{ id: 1, periodMonth: '2026-09', readingCount: 2, flaggedCount: 0, readyForecastCount: 0 }] : [] } })
      }
      throw new Error('Unexpected fixture route: ' + path)
    })
    const page = await context.newPage()
    await page.goto(base + '/super-admin/history-import')
    await page.waitForURL('**/super-admin/forecast-data?view=uploads')
    await page.locator('input[type="month"]').fill('2026-09')
    await page.locator('input[type="file"]').setInputFiles({ name: 'september.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer })
    await page.getByRole('button', { name: 'Preview', exact: true }).click()
    const confirm = page.getByRole('button', { name: 'Confirm import', exact: true })
    await confirm.waitFor()
    assert.equal(await confirm.isDisabled(), true)
    await page.getByRole('alert').filter({ hasText: /Meter readings must match/ }).waitFor()
    await page.getByRole('row').filter({ hasText: '101' }).getByText(mismatch, { exact: true }).waitFor()
    invalidPreview = false
    await page.getByRole('button', { name: 'Preview', exact: true }).click()
    await page.getByText('Workbook is ready to import.', { exact: true }).waitFor()
    assert.equal(await confirm.isEnabled(), true)
    assert.equal(await page.getByRole('columnheader', { name: 'Current', exact: true }).count(), 1)
    assert.equal(await page.getByRole('columnheader', { name: /Water charge/i }).count(), 0)
    assert.equal(await page.getByRole('columnheader', { name: 'Water Rate (₱/m³)', exact: true }).count(), 1)
    assert.equal(await page.getByRole('cell', { name: '₱23.00', exact: true }).count(), 2)
    await page.getByRole('heading', { name: 'Preview readings', exact: true }).scrollIntoViewIfNeeded()
    await page.screenshot({ path: directory + '/' + width + 'px-preview.png' })
    await confirm.click()
    const importing = page.getByRole('button', { name: 'Importing readings…', exact: true })
    await importing.waitFor()
    assert.equal(await importing.isDisabled(), true)
    assert.equal(await importing.getAttribute('aria-busy'), 'true')
    assert.equal(await page.locator('input[type="month"]').isDisabled(), true)
    assert.equal(await page.locator('input[type="file"]').isDisabled(), true)
    await page.getByText('Processing 2 readings for September 2026…', { exact: true }).waitFor()
    assert.equal(await importing.locator('svg').evaluate(el => getComputedStyle(el).animationName), 'spin')
    await page.screenshot({ path: directory + '/' + width + 'px-importing.png' })
    releaseImport()
    await page.getByText('Imported 2 readings for September 2026.').waitFor()
    assert.equal(await importing.count(), 0)
    assert.equal(imported, true)
    failImport = true
    await page.locator('input[type="file"]').setInputFiles({ name: 'september.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer })
    await page.getByRole('button', { name: 'Preview', exact: true }).click()
    await confirm.click()
    await importing.waitFor()
    releaseImport()
    await page.getByText('Fixture import failed. Please try again.').waitFor()
    assert.equal(await importing.count(), 0)
    assert.equal(await confirm.isEnabled(), true)
    assert.equal(await page.locator('input[type="file"]').isEnabled(), true)
    stalePreview = true
    await confirm.click()
    await importing.waitFor()
    releaseImport()
    await page.getByText('Unit 101. ' + mismatch, { exact: true }).waitFor()
    assert.equal(await confirm.count(), 0)
    assert.equal(await page.getByRole('button', { name: 'Preview', exact: true }).isEnabled(), true)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await context.close()
    console.log(width + 'px: preview mismatch, successful confirmation, and stale confirmation passed')
  }
} finally { await browser.close() }

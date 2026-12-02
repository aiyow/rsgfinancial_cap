import assert from 'node:assert/strict'
import { join } from 'node:path'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const base = process.env.TEST_BASE_URL || 'http://127.0.0.1:5173'
const user = { id: 1, role: 'SUPER_ADMIN', fullName: 'Occupancy Tester', isActive: true, approvalStatus: 'APPROVED' }
const extraUnits = Array.from({ length: 5 }, (_, index) => ({ id: index + 3, unitNumber: String(813 + index), floor: '8' }))
const units = [{ id: 1, unitNumber: '513', floor: '5' }, { id: 2, unitNumber: '812', floor: '8' }, ...extraUnits]
const historyUrl = '/api/occupancy-history'
const recordedAt = '2026-11-30T08:00:00.000Z'
const first = { revisionId: '1', unitId: '1', unitNumber: '513', status: 'OCCUPIED', residentCount: 3,
  occupancyType: 'OWNER_OCCUPIED', recordedAt, effectiveDate: '2099-07-15', event: 'CHANGE', createdByName: user.fullName }
const baseline = { revisionId: '2', unitId: '2', unitNumber: '812', status: 'VACANT', residentCount: 0,
  occupancyType: 'UNDER_RENOVATION', recordedAt: '2025-04-05T00:00:00Z', effectiveDate: '2025-04-05',
  event: 'CHANGE', createdByName: user.fullName }
const extraBaselines = extraUnits.map(unit => ({
  ...baseline, revisionId: String(unit.id + 100), unitId: String(unit.id), unitNumber: unit.unitNumber,
}))

const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  for (const width of [1366, 390, 320]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' })
    await context.addInitScript(account => {
      localStorage.setItem('condo_token', 'mock-only')
      localStorage.setItem('condo_user', JSON.stringify(account))
    }, user)
    let entries = [{ ...first }, { ...baseline }]
    let activity = [...entries]
    let confirmedAt = null
    let nextId = 3
    let occupancyWrites = 0

    function addEntry(entry) {
      entries = [entry, ...entries.filter(item => item.unitId !== entry.unitId || item.effectiveDate !== entry.effectiveDate)]
        .sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate))
      activity = [entry, ...activity]
    }

    await context.route('**/api/**', async route => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      if (path.startsWith(historyUrl) && request.method() === 'POST') occupancyWrites++
      if (path === '/api/auth/me') return route.fulfill({ json: { user } })
      if (path === '/api/notifications') return route.fulfill({ json: { notifications: [], unreadCount: 0 } })
      if (path === '/api/units') return route.fulfill({ json: { units } })
      if (path === historyUrl) {
        return route.fulfill({ json: { history: [...entries, ...extraBaselines], activity, today: '2026-12-01',
          baselineDate: '2025-04-05', earliestImportedMonth: '2025-05-01', staleMonths: 6,
          current: { 2: { ...baseline, confirmedAt, stale: !confirmedAt, monthsSinceMoveIn: null } } } })
      }
      if (path === historyUrl + '/water-estimates') {
        assert.equal(request.method(), 'GET')
        const months = Array.from({ length: 7 }, (_, index) => ({
          month: '2025-' + String(index + 6).padStart(2, '0') + '-01',
          rows: [
            { unitId: 1, unitNumber: '513', cyclesObserved: index ? Math.min(index, 3) : 0, signal: index ? 'WATER_ACTIVITY' : 'INSUFFICIENT_DATA',
              headcount: index ? { litersPerDay: 300, range: { min: 2, max: 4 } } : null },
            { unitId: 2, unitNumber: '812', cyclesObserved: index ? Math.min(index, 3) : 0,
              signal: index === 1 ? 'WATER_ACTIVITY' : index ? 'NO_WATER_ACTIVITY' : 'INSUFFICIENT_DATA',
              headcount: index ? { litersPerDay: index === 1 ? 40 : 0, range: null } : null },
          ],
        }))
        return route.fulfill({ json: { months, reference: { low: 80, high: 150, sourceName: 'Metro Midsayap Water District guidance',
          sourceUrl: 'https://metromidsayap-water.gov.ph/wp-content/uploads/2023/03/URR-2023-March-2023.pdf#page=22' } } })
      }
      if (path === historyUrl + '/bulk/preview') {
        const invalid = request.postDataJSON().csv.includes('Bad unit')
        const row = { rowNumber: 2, unitNumber: invalid ? 'Bad unit' : '513', effectiveDate: '2025-04-05', status: 'Occupied',
          headcount: 'Unknown', errors: invalid ? ['Unit number was not found.'] : [], warnings: [] }
        return route.fulfill({ json: { rows: [row], valid: !invalid } })
      }
      if (path === historyUrl + '/bulk') {
        assert.match(request.postDataJSON().csv, /513/)
        addEntry({ ...first, revisionId: String(nextId++), effectiveDate: '2025-04-05', residentCount: null, event: 'CHANGE' })
        return route.fulfill({ status: 201, json: { importedCount: 1 } })
      }
      if (path.startsWith(historyUrl + '/')) {
        assert.equal(request.method(), 'POST')
        const [, unitId, action] = path.slice(historyUrl.length).split('/')
        const body = request.postDataJSON()
        if (action === 'void') {
          assert.equal(body.reason, 'Duplicate source record')
          const entry = entries.find(item => item.revisionId === body.revisionId)
          entries = entries.filter(item => item.revisionId !== body.revisionId)
          activity = activity.map(item => item.revisionId === entry.revisionId ? { ...item, superseded: true } : item)
          activity.unshift({ ...entry, revisionId: String(nextId++), event: 'VOID', status: 'REMOVED', voidReason: body.reason })
          return route.fulfill({ json: { entry: activity[0] } })
        }
        if (action === 'confirm') {
          assert.equal(body.revisionId, '2')
          confirmedAt = recordedAt
          activity.unshift({ ...baseline, event: 'CONFIRM', eventId: 'confirmed', recordedAt })
          return route.fulfill({ json: { confirmation: { recordedAt } } })
        }
        if (body.revisionId) {
          assert.equal(body.revisionId, '1')
          assert.equal(body.headcountUnknown, true)
          activity = activity.map(item => item.revisionId === body.revisionId ? { ...item, superseded: true } : item)
        }
        const unit = units.find(item => String(item.id) === unitId)
        const entry = { ...body, revisionId: String(nextId++), recordedAt, unitId, unitNumber: unit.unitNumber,
          event: body.revisionId ? 'CORRECTION' : 'CHANGE', createdByName: user.fullName }
        addEntry(entry)
        return route.fulfill({ json: { entry } })
      }
      throw new Error('Unexpected fixture route: ' + path)
    })

    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(base + '/super-admin/occupancy-history')
    await page.waitForURL('**/super-admin/forecast-data?view=occupancy')
    const record = page.getByRole('tab', { name: 'Record Change' })
    const history = page.getByRole('tab', { name: 'History', exact: true })
    await record.focus()
    await record.press('ArrowRight')
    const table = page.getByRole('region', { name: 'Occupancy history table' })
    await table.getByText('15 Jul 2099', { exact: true }).waitFor()
    assert.equal(await history.getAttribute('aria-selected'), 'true')
    await table.getByText('Scheduled', { exact: true }).waitFor()
    await table.getByRole('cell', { name: '0', exact: true }).waitFor()

    const unitFilter = page.getByRole('searchbox', { name: 'Unit number', exact: true })
    await unitFilter.fill('513')
    await page.getByText('1 matching entry', { exact: true }).waitFor()
    const startFilter = page.getByLabel('Effective from', { exact: true })
    const endFilter = page.getByLabel('Effective through', { exact: true })
    await startFilter.fill('2099-07-16')
    await page.getByText('No occupancy activity matches these filters.', { exact: true }).waitFor()
    await endFilter.fill('2099-07-15')
    await page.getByRole('alert').getByText('The end date must be on or after the start date.').waitFor()
    await startFilter.fill('2099-07-01')
    const exportButton = page.getByRole('button', { name: 'Export CSV' })
    const [csv] = await Promise.all([page.waitForEvent('download'), exportButton.click()])
    assert.equal(csv.suggestedFilename(), 'occupancy-history.csv')

    await table.getByRole('button', { name: /Edit change for Unit 513/ }).click()
    await page.getByRole('heading', { name: 'Edit occupancy change' }).waitFor()
    const headcount = page.getByRole('spinbutton', { name: 'Resident headcount' })
    await headcount.fill('')
    assert.equal(await headcount.evaluate(input => input.validity.valid), false)
    await page.getByRole('checkbox', { name: 'Headcount unknown', exact: true }).check()
    assert.equal(await headcount.isDisabled(), true)
    await page.getByRole('combobox', { name: 'Occupancy type' }).selectOption('LONG_TERM_TENANT')
    await page.getByRole('textbox', { name: /Note/ }).fill('Verified with property staff')
    await page.getByRole('button', { name: 'Save correction' }).click()
    await page.getByText('Occupancy change saved.', { exact: true }).waitFor()

    await history.click()
    await table.getByText('Verified with property staff', { exact: true }).waitFor()
    assert.equal(await table.evaluate(region => region.scrollLeft), 0)
    if (process.env.TEST_ARTIFACT_DIR) {
      await page.evaluate(() => window.scrollTo(0, 0))
      await page.screenshot({ path: join(process.env.TEST_ARTIFACT_DIR, 'phase-a-history-' + width + '.png') })
    }
    await table.getByRole('button', { name: /Void change for Unit 513/ }).click()
    const dialog = page.getByRole('dialog', { name: 'Void occupancy change?' })
    const voidButton = dialog.getByRole('button', { name: 'Void change', exact: true })
    assert.equal(await voidButton.isDisabled(), true)
    await dialog.getByRole('textbox', { name: 'Reason for voiding' }).fill('Duplicate source record')
    await voidButton.click()
    await table.getByText('Reason for void: Duplicate source record', { exact: true }).waitFor()
    assert.equal(await table.getByRole('button', { name: /Edit change for Unit 513/ }).count(), 0)

    await record.click()
    const unitPicker = page.getByRole('combobox', { name: 'Unit', exact: true })
    await unitPicker.click()
    const unitOptions = page.getByRole('listbox', { name: 'Units', exact: true })
    assert.equal(await unitOptions.getByRole('option').count(), 7)
    assert.ok(await unitOptions.evaluate(list => list.scrollHeight > list.clientHeight && list.clientHeight === 5 * list.firstElementChild.offsetHeight))
    await unitPicker.press('ArrowUp')
    assert.ok(await unitOptions.evaluate(list => list.scrollTop > 0))
    await unitPicker.fill('999')
    await page.getByText('No units match your search.', { exact: true }).waitFor()
    await unitPicker.fill('812')
    assert.equal(await unitOptions.getByRole('option').count(), 1)
    await unitPicker.press('Enter')
    assert.equal(await unitPicker.inputValue(), 'Unit 812')
    assert.equal(await unitPicker.getAttribute('aria-expanded'), 'false')
    await page.getByText(/Please confirm/).waitFor()
    await page.getByRole('button', { name: 'Confirm still accurate' }).click()
    await page.getByText('Current occupancy confirmed.', { exact: true }).waitFor()
    await page.getByRole('combobox', { name: 'Occupancy status' }).selectOption('VACANT')
    assert.equal(await headcount.inputValue(), '0')
    assert.equal(await headcount.isDisabled(), true)
    await page.getByLabel('Effective date').fill('2025-04-04')
    await page.getByText(/This date is before the first imported month/).waitFor()

    await history.click()
    assert.equal(await page.getByRole('tab', { name: 'Baselines', exact: true }).count(), 0)
    await page.getByText('Import verified baselines', { exact: true }).click()
    await page.getByText('1 unit needs a baseline', { exact: true }).waitFor()
    const input = page.getByLabel('Occupancy CSV', { exact: true })
    const header = 'UNIT,EFFECTIVE DATE,STATUS,HEADCOUNT,TYPE\n'
    await input.setInputFiles({ name: 'bad.csv', mimeType: 'text/csv', buffer: Buffer.from(header + 'Bad unit,2025-04-05,Occupied,Unknown,') })
    await page.getByRole('button', { name: 'Preview CSV' }).click()
    await page.getByText('Unit number was not found.', { exact: true }).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Confirm import' }).isDisabled(), true)
    await input.setInputFiles({ name: 'baseline.csv', mimeType: 'text/csv', buffer: Buffer.from(header + '513,2025-04-05,Occupied,Unknown,Owner-occupied') })
    await page.getByRole('button', { name: 'Preview CSV' }).click()
    await page.getByRole('button', { name: 'Confirm import' }).click()
    await page.getByText('Every unit has a verified baseline.', { exact: true }).waitFor()

    const writesBeforeEstimates = occupancyWrites
    await page.getByRole('button', { name: 'Water-based estimates', exact: true }).click()
    const estimateTable = page.getByRole('region', { name: 'Water-based occupancy estimates table', exact: true })
    await estimateTable.getByText('Possible occupancy', { exact: true }).waitFor()
    await estimateTable.getByText('Occupancy unknown · zero recorded use', { exact: true }).waitFor()
    await estimateTable.getByRole('columnheader', { name: 'Estimated headcount', exact: true }).waitFor()
    await estimateTable.getByRole('cell', { name: '2–4 people', exact: true }).waitFor()
    await estimateTable.getByRole('cell', { name: 'Unknown', exact: true }).waitFor()
    assert.match(await page.getByRole('link', { name: 'Metro Midsayap Water District guidance' }).getAttribute('href'), /^https:/)
    const monthPicker = page.getByRole('combobox', { name: 'Estimate month', exact: true })
    assert.equal(await monthPicker.inputValue(), '2025-12-01')
    assert.equal(await monthPicker.locator('option').count(), 7)
    await monthPicker.selectOption('2025-07-01')
    await estimateTable.getByRole('cell', { name: 'Below 1 full-time equivalent' }).waitFor()
    await monthPicker.selectOption('2025-06-01')
    assert.equal(await estimateTable.getByText('Occupancy unknown · insufficient readings', { exact: true }).count(), 2)
    await page.getByRole('searchbox', { name: 'Unit number', exact: true }).fill('513')
    assert.equal(await estimateTable.getByRole('rowheader').count(), 1)
    assert.equal(occupancyWrites, writesBeforeEstimates)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'No horizontal overflow outside the tables')
    assert.deepEqual(errors, [])
    await context.close()
    console.log(width + 'px: occupancy management, searchable units, optional import, and water-based estimates passed')
  }
} finally {
  await browser.close()
}


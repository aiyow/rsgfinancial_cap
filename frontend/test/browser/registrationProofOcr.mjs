// Use the built frontend and synthetic API responses. No real account or proof is used.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const dist = fileURLToPath(new URL('../../dist/', import.meta.url))
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }
const server = createServer(async (request, response) => {
  const pathname = new URL(request.url, 'http://localhost').pathname
  const filename = path.join(dist, pathname.startsWith('/assets/') ? pathname : 'index.html')
  try {
    response.setHeader('Content-Type', mime[path.extname(filename)] ?? 'application/octet-stream')
    response.end(await readFile(filename))
  } catch {
    response.writeHead(404).end()
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
let browser
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1024, height: 850 }, serviceWorkers: 'block' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => localStorage.setItem('condo_token', 'fixture-admin'))
  let reads = 0
  const firstScan = Promise.withResolvers()
  const firstRequested = Promise.withResolvers()
  const result = { proofType: 'ID', fields: { printedName: 'Synthetic OCR Name', idNumber: 'Z0000441' } }
  const applicant = {
    id: 11, userId: 2, fullName: 'Fixture Applicant', email: 'applicant@example.invalid',
    emailVerified: true, submittedAt: '2026-11-30T03:00:00Z', status: 'PENDING', isActive: true,
    requestedUnitId: 12, requestedUnitNumber: '305', proofType: 'ID', proofMimeType: 'image/jpeg',
    proofScanStatus: 'CLEAN', proofOcrAvailable: true,
  }
  const json = (route, body, status = 200) => route.fulfill({ status, json: body })
  await page.route('**/api/**', async route => {
    const endpoint = new URL(route.request().url()).pathname
    if (endpoint === '/api/auth/me') return json(route, {
      user: { id: 1, role: 'ADMIN', fullName: 'Fixture Admin', email: 'admin@example.invalid' },
    })
    if (endpoint === '/api/registration-requests') return json(route, { requests: [applicant] })
    if (endpoint === '/api/units') return json(route, { units: [{ id: 12, unitNumber: '305' }] })
    if (endpoint === '/api/registration-requests/11/proof/ocr') {
      assert.equal(route.request().method(), 'POST')
      reads++
      if (reads === 1) {
        firstRequested.resolve()
        await firstScan.promise
        return json(route, result).catch(() => {})
      }
      if (reads === 2) return json(route, { message: 'The OCR reader is busy.' }, 429)
      return json(route, result)
    }
    return json(route, { notifications: [], unreadCount: 0 })
  })

  await page.goto('http://127.0.0.1:' + server.address().port + '/admin/registration-requests')
  await page.getByRole('button', { name: 'Review Fixture Applicant' }).click()
  const review = page.getByRole('dialog', { name: 'Review registration' })
  const trigger = review.getByRole('button', { name: 'Show OCR extracted values' })
  const reviewed = review.getByRole('checkbox')
  await reviewed.check()
  const relationship = review.getByRole('combobox', { name: 'Relationship' })
  await relationship.click()
  await page.getByRole('option', { name: 'Tenant' }).click()

  await trigger.click()
  const popup = page.getByRole('dialog', { name: 'OCR extracted values' })
  await popup.getByRole('status').filter({ hasText: 'Reading proof' }).waitFor()
  await firstRequested.promise
  await page.keyboard.press('Escape')
  await popup.waitFor({ state: 'detached' })
  firstScan.resolve()
  assert.equal(await review.isVisible(), true)
  assert.equal(await trigger.evaluate(element => document.activeElement === element), true)
  assert.equal(await reviewed.isChecked(), true)
  assert.match(await relationship.innerText(), /Tenant/i)
  assert.equal(await page.getByText('Synthetic OCR Name').count(), 0)

  await trigger.click()
  await popup.getByRole('alert').filter({ hasText: 'The OCR reader is busy' }).waitFor()
  await popup.getByRole('button', { name: 'Try again' }).click()
  await popup.getByText('Synthetic OCR Name').waitFor()
  assert.equal(await popup.getByText('Unavailable', { exact: true }).count(), 6)
  assert.equal(await popup.getByRole('textbox').count(), 0)
  const columns = () => popup.locator('dl').evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length)
  assert.equal(await columns(), 2)
  await page.setViewportSize({ width: 375, height: 700 })
  assert.equal(await columns(), 1)
  assert.equal(await popup.evaluate(element => element.scrollWidth <= element.clientWidth), true)
  await popup.getByRole('button', { name: 'Close OCR extracted values' }).click()
  await popup.waitFor({ state: 'detached' })
  assert.equal(await reviewed.isChecked(), true)
  assert.equal(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }).includes('Synthetic OCR Name')), false)
  assert.deepEqual(errors, [])
  console.log('Registration OCR browser checks passed on desktop and mobile.')
} finally {
  await browser?.close()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}

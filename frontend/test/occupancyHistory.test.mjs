import assert from 'node:assert/strict'
import test from 'node:test'
import { formatOccupancyDate, occupancyCsv, occupancyHeadcount } from '../src/utils/occupancyHistory.js'

test('Manila displays calendar dates and distinguishes vacancy from unknown headcount', () => {
  assert.equal(formatOccupancyDate('2026-01-07'), '7 Jan 2026')
  assert.equal(formatOccupancyDate('2026-01-06T16:10:00Z'), '7 Jan 2026')
  assert.equal(occupancyHeadcount({ status: 'VACANT', residentCount: null }), '0')
  assert.equal(occupancyHeadcount({ status: 'OCCUPIED', residentCount: null }), 'Unknown')
})

test('CSV quotes text and neutralizes spreadsheet formula prefixes', () => {
  assert.equal(occupancyCsv([['UNIT', 'NOTE'], ['005', 'Text, "quoted"'], ['513', '=1+1']]),
    '"UNIT","NOTE"\r\n"005","Text, ""quoted"""\r\n"513","\'=1+1"\r\n')
})


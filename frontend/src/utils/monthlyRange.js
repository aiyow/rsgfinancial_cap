import { chartNumber } from './forecastChart.js'

export const DEFAULT_MONTH_RANGE = '12'
export const MONTH_RANGES = [3, 6, 12, 24]

export function monthKey(value) {
  const key = String(value ?? '').slice(0, 7)
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(key) ? key : null
}

function monthIndex(key) {
  const [year, month] = key.split('-').map(Number)
  return year * 12 + month - 1
}

function indexToMonth(index) {
  return `${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}`
}

export function monthlyRange(rows, value, { monthField = 'month', actualFields = [], isActual, projectionFields = [], fillGaps = true } = {}) {
  const byMonth = new Map()
  for (const row of rows) {
    const key = monthKey(row[monthField])
    if (key) byMonth.set(monthIndex(key), row)
  }
  const ordered = [...byMonth.keys()].sort((left, right) => left - right)
  const hasValues = (index, fields) => fields.some(field => chartNumber(byMonth.get(index)[field]) !== null)
  const actualMonths = ordered.filter(index => isActual ? isActual(byMonth.get(index))
    : !actualFields.length || hasValues(index, actualFields))
  const latestActual = actualMonths.at(-1)
  const projection = ordered.find(index => (latestActual === undefined || index > latestActual) && hasValues(index, projectionFields))
  if (latestActual === undefined) {
    return { rows: projection === undefined ? [] : [byMonth.get(projection)], historyMonths: 0 }
  }

  const first = actualMonths[0]
  const historyMonths = latestActual - first + 1
  const count = MONTH_RANGES.includes(Number(value)) ? Number(value) : Number(DEFAULT_MONTH_RANGE)
  const start = value === 'ALL' ? first : Math.max(first, latestActual - count + 1)
  const selected = []
  for (let index = start; index <= latestActual; index++) {
    if (byMonth.has(index)) selected.push(byMonth.get(index))
    else if (fillGaps) selected.push({ [monthField]: indexToMonth(index) + '-01' })
  }
  if (projection !== undefined) {
    for (let index = latestActual + 1; fillGaps && index < projection; index++) {
      selected.push({ [monthField]: indexToMonth(index) + '-01' })
    }
    selected.push(byMonth.get(projection))
  }
  return { rows: selected, historyMonths }
}

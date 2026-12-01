export const occupancyStatusLabels = { OCCUPIED: 'Occupied', VACANT: 'Vacant', UNKNOWN: 'Unknown', REMOVED: 'Voided' }
export const occupancyTypeLabels = {
  OWNER_OCCUPIED: 'Owner-occupied',
  LONG_TERM_TENANT: 'Long-term tenant',
  SHORT_TERM_RENTAL: 'Short-term rental',
  UNDER_RENOVATION: 'Under renovation',
}

const formatter = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Manila' })
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Manila' })

export function formatOccupancyDate(value) {
  return value ? formatter.format(new Date(value)) : '—'
}

export function formatOccupancyTime(value) {
  return value ? clock.format(new Date(value)) + ' PHT' : ''
}

export function occupancyHeadcount(entry) {
  if (entry.status === 'VACANT') return '0'
  if (entry.status === 'REMOVED') return '—'
  return entry.residentCount ?? 'Unknown'
}

export function occupancyCsv(rows) {
  return rows.map(row => row.map(value => {
    let text = String(value ?? '')
    if (/^\s*[=+@-]|^[\t\r\n]/.test(text)) text = "'" + text
    return '"' + text.replaceAll('"', '""') + '"'
  }).join(',')).join('\r\n') + '\r\n'
}

export function downloadOccupancyCsv(name, rows) {
  const url = URL.createObjectURL(new Blob(['\uFEFF', occupancyCsv(rows)], { type: 'text/csv;charset=utf-8;' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}


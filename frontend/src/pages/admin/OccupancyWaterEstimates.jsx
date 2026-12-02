import { useEffect, useState } from 'react'
import { EmptyRow, Panel } from '../../components/DashboardLayout'
import { apiRequest } from '../../services/api'

const formatMonth = new Intl.DateTimeFormat('en-PH', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const formatLiters = new Intl.NumberFormat('en-PH', { maximumFractionDigits: 1 })
const signals = {
  WATER_ACTIVITY: 'Possible occupancy',
  NO_WATER_ACTIVITY: 'Occupancy unknown · zero recorded use',
  INSUFFICIENT_DATA: 'Occupancy unknown · insufficient readings',
}
const field = 'w-full min-w-0 rounded-xl border border-[var(--border)] bg-white px-3 py-2.5 text-sm'
const cell = 'px-3 py-2.5'

function headcountLabel(headcount) {
  if (!headcount || headcount.litersPerDay === 0) return 'Unknown'
  if (!headcount.range) return 'Below 1 full-time equivalent'
  const { min, max } = headcount.range
  return min === max ? `About ${min} ${min === 1 ? 'person' : 'people'}` : `${min}–${max} people`
}

export default function OccupancyWaterEstimates({ active, token }) {
  const [result, setResult] = useState(null)
  const [month, setMonth] = useState('')
  const [search, setSearch] = useState('')

  useEffect(() => {
    if (!active) return
    let current = true
    apiRequest('/api/occupancy-history/water-estimates', { token }).then(data => {
      if (current) setResult(data)
    }).catch(error => {
      if (current) setResult({ error: error.message })
    })
    return () => { current = false }
  }, [active, token])

  const months = result?.months ?? []
  const reference = result?.reference
  const selected = months.find(item => item.month === month) ?? months.at(-1)
  const matches = selected?.rows.filter(row => String(row.unitNumber).toLowerCase().includes(search.trim().toLowerCase())) ?? []

  return (
    <Panel title="Water-based occupancy estimates" description="June–December 2025 estimates use up to three consecutive valid billing cycles before the selected month.">
      <div className="mb-4 rounded-lg bg-[var(--app-bg)] px-3 py-2.5 text-sm text-[var(--ink)]">
        <p>These are rough headcount estimates. Leaks and part-time stays can affect water use. With zero recorded use, occupancy is unknown.</p>
        {reference && <p className="mt-1 text-[var(--muted)]">Reference range {reference.low}–{reference.high} liters per person per day. <a className="font-semibold text-emerald-800 underline" href={reference.sourceUrl} target="_blank" rel="noreferrer">{reference.sourceName}</a></p>}
      </div>
      {result?.error && <p role="alert" className="text-sm text-red-700">{result.error}</p>}
      {!result && <p role="status" className="text-sm text-[var(--muted)]">Loading water-based estimates…</p>}
      {selected && (
        <>
          <div className="mb-4 grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1.5 text-sm font-semibold">Estimate month
              <select className={field} value={selected.month} onChange={event => setMonth(event.target.value)}>
                {months.slice().reverse().map(item => <option key={item.month} value={item.month}>{formatMonth.format(new Date(item.month))}</option>)}
              </select>
            </label>
            <label className="grid gap-1.5 text-sm font-semibold">Unit number
              <input type="search" className={field} placeholder="e.g. 513" value={search} onChange={event => setSearch(event.target.value)} />
            </label>
          </div>
          {matches.length ? (
            <div className="max-h-80 overflow-auto rounded-xl border border-[var(--border)]" role="region" aria-label="Water-based occupancy estimates table" tabIndex={0}>
              <table className="w-full min-w-[41rem] text-left text-sm">
                <thead className="sticky top-0 bg-[var(--app-bg)] text-xs">
                  <tr>
                    <th className={cell} scope="col">Unit</th>
                    <th className={cell} scope="col">Estimated status</th>
                    <th className={cell} scope="col">Estimated headcount</th>
                    <th className={cell + ' text-right'} scope="col">Average use (L/day)</th>
                    <th className={cell + ' text-right'} scope="col">Prior cycles</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {matches.map(row => (
                    <tr key={row.unitId}>
                      <th className={cell + ' whitespace-nowrap'} scope="row">Unit {row.unitNumber}</th>
                      <td className={cell}>{signals[row.signal]}</td>
                      <td className={cell + ' font-semibold'}>{headcountLabel(row.headcount)}</td>
                      <td className={cell + ' text-right tabular-nums'}>{Number.isFinite(row.headcount?.litersPerDay) ? formatLiters.format(row.headcount.litersPerDay) : '—'}</td>
                      <td className={cell + ' text-right tabular-nums'}>{row.cyclesObserved}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <EmptyRow message={search ? 'No units match this search.' : 'No units are available.'} />}
        </>
      )}
    </Panel>
  )
}

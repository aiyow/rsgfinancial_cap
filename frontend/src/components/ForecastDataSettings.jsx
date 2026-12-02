import { useEffect, useState } from 'react'
import { EmptyRow } from './DashboardLayout'
import ForecastCalendarManager from './ForecastCalendarManager'
import { apiRequest } from '../services/api'
import { formatOccupancyDate, formatOccupancyTime } from '../utils/occupancyHistory'

const field = 'min-h-10 w-full min-w-0 rounded-lg border border-[var(--border)] bg-white px-3 py-2 text-sm'
const action = 'min-h-10 rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-bold hover:bg-emerald-50 disabled:opacity-50'
const primary = 'min-h-10 rounded-lg bg-emerald-700 px-3 py-2 text-sm font-bold text-white hover:bg-emerald-800 disabled:opacity-50'
const weatherMonthFormat = new Intl.DateTimeFormat('en-PH', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const weatherNumberFormat = new Intl.NumberFormat('en-PH', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const weatherColumns = ['Month', 'Average temperature', 'Total rainfall', 'Days recorded', 'Status']

function WeatherMonthlyHistory({ rows }) {
  const [selectedYear, setSelectedYear] = useState('')
  const years = [...new Set(rows.map(row => row.month.slice(0, 4)))]
  const year = years.includes(selectedYear) ? selectedYear : years[0]
  const months = rows.filter(row => row.month.slice(0, 4) === year)

  return (
    <section className="mt-6">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="monthly-weather-heading" className="font-bold">Monthly weather history</h2>
          <p className="mt-1 text-sm text-[var(--muted)]">Calendar-month averages and totals use the days on file.</p>
        </div>
        {years.length > 0 && (
          <label className="grid gap-1 text-sm font-semibold">
            Year
            <select aria-label="Weather history year" className={field + ' min-w-24'} value={year} onChange={event => setSelectedYear(event.target.value)}>
              {years.map(option => <option key={option} value={option}>{option}</option>)}
            </select>
          </label>
        )}
      </div>
      {months.length > 0 ? (
        <div className="overflow-x-auto rounded-lg border border-[var(--border)]" role="region" aria-labelledby="monthly-weather-heading" tabIndex={0}>
          <table className="w-full min-w-[44rem] text-left text-sm">
            <thead className="bg-[var(--app-bg)]">
              <tr>{weatherColumns.map((label, index) => (
                <th key={label} scope="col" className={index > 0 && index < 4 ? 'px-3 py-2.5 text-right' : 'px-3 py-2.5'}>{label}</th>
              ))}</tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {months.map(row => {
                const partial = row.storedDays < row.daysInMonth
                const hasProvisionalDays = row.provisionalDays > 0
                const status = partial ? 'Partial' : hasProvisionalDays ? 'Provisional' : 'Complete'
                return (
                  <tr key={row.month}>
                    <th scope="row" className="whitespace-nowrap px-3 py-2.5 font-semibold">{weatherMonthFormat.format(new Date(row.month))}</th>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{weatherNumberFormat.format(row.averageTemperatureC)} °C</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{weatherNumberFormat.format(row.totalRainfallMm)} mm</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">{row.storedDays} / {row.daysInMonth}</td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      <span className={'rounded-full px-2 py-0.5 text-xs font-semibold ' + (status === 'Complete' ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900')}>{status}</span>
                      {hasProvisionalDays && <span className="ml-2 text-xs text-[var(--muted)]">{row.provisionalDays} provisional {row.provisionalDays === 1 ? 'day' : 'days'}</span>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : <EmptyRow message="No daily weather records are available yet." />}
    </section>
  )
}

export default function ForecastDataSettings({ token, section }) {
  const [data, setData] = useState(null)
  const [notice, setNotice] = useState(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let active = true
    apiRequest('/api/forecast-settings', { token }).then(result => {
      if (active) setData(result)
    }).catch(error => {
      if (active) setNotice({ error: true, text: error.message })
    })
    return () => { active = false }
  }, [token])

  async function syncWeather() {
    setBusy(true)
    setNotice(null)
    try {
      const result = await apiRequest('/api/forecast-settings/weather/refresh', { token, method: 'POST' })
      setNotice({ text: result.message })
      setData(await apiRequest('/api/forecast-settings', { token }))
    } catch (error) {
      setNotice({ error: true, text: error.message })
    } finally {
      setBusy(false)
    }
  }

  function updateCalendar(key, entry) {
    setData(previous => {
      const entries = previous.calendar.entries.filter(item => item.key !== key)
      if (entry) entries.push(entry)
      entries.sort((left, right) => left.date.localeCompare(right.date) || left.name.localeCompare(right.name))
      return { ...previous, calendar: { ...previous.calendar, entries } }
    })
  }

  async function saveCalendar(body) {
    const { entry } = await apiRequest('/api/forecast-settings/calendar', { token, method: 'POST', body })
    updateCalendar(entry.key, entry)
  }

  async function removeCalendar(id) {
    const { key, entry } = await apiRequest('/api/forecast-settings/calendar/' + id, { token, method: 'DELETE' })
    updateCalendar(key, entry)
  }

  const { weather, calendar } = data ?? {}

  return (
    <>
      {notice && <p role={notice.error ? 'alert' : 'status'} className={'mb-3 text-sm ' + (notice.error ? 'text-red-700' : 'text-emerald-800')}>{notice.text}</p>}
      {!data && !notice && <p role="status">Loading forecast data…</p>}
      {section === 'weather' && weather && (<>
        <div className="rounded-xl border border-[var(--border)] bg-[var(--app-bg)] p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><h2 className="font-bold">Weather archive</h2><p className="mt-1 text-sm text-[var(--muted)]">{weather.source ?? 'Open-Meteo historical archive'}</p></div>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={primary} disabled={busy || !weather.enabled} onClick={syncWeather}>Sync weather</button>
              <button type="button" className={action} disabled={busy} onClick={async () => {
                try { setData(await apiRequest('/api/forecast-settings', { token })) }
                catch (error) { setNotice({ error: true, text: error.message }) }
              }}>Check status</button>
            </div>
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
            <div className="rounded-lg border border-[var(--border)] bg-white p-2.5"><dt className="text-xs text-[var(--muted)]">Last sync</dt><dd className="mt-1 font-bold">{formatOccupancyDate(weather.succeededAt)}
              {weather.succeededAt && <span className="block text-xs font-normal">{formatOccupancyTime(weather.succeededAt)}</span>}</dd></div>
            <div className="rounded-lg border border-[var(--border)] bg-white p-2.5"><dt className="text-xs text-[var(--muted)]">Stored days</dt><dd className="mt-1 font-bold">{weather.rowCount ?? 0}</dd></div>
            <div className="rounded-lg border border-[var(--border)] bg-white p-2.5"><dt className="text-xs text-[var(--muted)]">Provisional days</dt><dd className="mt-1 font-bold">{weather.provisional ?? 0}</dd></div>
            <div className="rounded-lg border border-[var(--border)] bg-white p-2.5"><dt className="text-xs text-[var(--muted)]">Latest stored date</dt><dd className="mt-1 font-bold">{formatOccupancyDate(weather.last)}</dd></div>
          </dl>
          {weather.error && <p role="status" className="mt-2 text-sm text-amber-900">{weather.error}</p>}
          {!weather.enabled && <p className="mt-2 text-sm text-[var(--muted)]">Set the server’s weather access mode to enable sync.</p>}
          <p className="mt-2 text-xs text-[var(--muted)]">Weather data by <a className="underline" href="https://open-meteo.com/en/docs/historical-weather-api">Open-Meteo</a> under <a className="underline" href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>. ReSiDens aggregates daily ERA5 values.</p>
        </div>
        <WeatherMonthlyHistory rows={weather.monthlyHistory ?? []} />
      </>)}
      {section === 'calendar' && data && (calendar?.supported
        ? <ForecastCalendarManager calendar={calendar} onSave={saveCalendar} onRemove={removeCalendar} />
        : <EmptyRow message="Apply the forecast data migration to manage the calendar." />)}
    </>
  )
}


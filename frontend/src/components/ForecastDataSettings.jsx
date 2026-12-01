import { useEffect, useState } from 'react'
import { EmptyRow, Panel } from './DashboardLayout'
import { apiRequest } from '../services/api'
import { formatOccupancyDate, formatOccupancyTime } from '../utils/occupancyHistory'

const empty = { date: '', name: '', type: 'holiday' }
const field = 'w-full rounded-lg border border-[var(--border)] bg-white px-3 py-2 text-sm'
const action = 'rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-bold hover:bg-emerald-50 disabled:opacity-50'
const labels = { holiday: 'Non-working day', long_weekend: 'Long weekend', school_break: 'School break' }

export default function ForecastDataSettings({ token }) {
  const [data, setData] = useState(null)
  const [form, setForm] = useState(empty)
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

  async function submit(path, body) {
    setBusy(true)
    setNotice(null)
    try {
      const result = await apiRequest('/api/forecast-settings' + path, { token, method: 'POST', body })
      if (path === '/calendar') setForm(empty)
      setNotice({ text: result.message ?? 'Calendar entry saved.' })
      setData(await apiRequest('/api/forecast-settings', { token }))
    } catch (error) {
      setNotice({ error: true, text: error.message })
    } finally {
      setBusy(false)
    }
  }

  const { weather, calendar } = data ?? {}
  const entries = calendar?.entries ?? []
  return (
    <Panel title="Water forecast data" description="Manage the weather archive and calendar used for forecast evaluation.">
      {notice && <p role={notice.error ? 'alert' : 'status'} className={'mb-3 text-sm ' + (notice.error ? 'text-red-700' : 'text-emerald-800')}>{notice.text}</p>}
      {!data && !notice && <p role="status">Loading forecast data…</p>}
      {weather && (
        <div className="mb-6 rounded-xl border border-[var(--border)] bg-[var(--app-bg)] p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><h2 className="font-bold">Weather archive</h2><p className="mt-1 text-sm text-[var(--muted)]">{weather.source ?? 'Open-Meteo historical archive'}</p></div>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={action} disabled={busy || !weather.enabled} onClick={() => submit('/weather/refresh')}>Sync weather</button>
              <button type="button" className={action} disabled={busy} onClick={async () => {
                try { setData(await apiRequest('/api/forecast-settings', { token })) }
                catch (error) { setNotice({ error: true, text: error.message }) }
              }}>Check status</button>
            </div>
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
            <div><dt>Last successful sync</dt><dd className="font-bold">{formatOccupancyDate(weather.succeededAt)}
              {weather.succeededAt && <span className="block text-xs">{formatOccupancyTime(weather.succeededAt)}</span>}</dd></div>
            <div><dt>Stored days</dt><dd className="font-bold">{weather.rowCount ?? 0}</dd></div>
            <div><dt>Provisional days</dt><dd className="font-bold">{weather.provisional ?? 0}</dd></div>
            <div><dt>Latest stored date</dt><dd className="font-bold">{formatOccupancyDate(weather.last)}</dd></div>
          </dl>
          {weather.error && <p role="status" className="mt-2 text-sm text-amber-900">{weather.error}</p>}
          {!weather.enabled && <p className="mt-2 text-sm text-[var(--muted)]">Set the server’s weather access mode to enable sync.</p>}
          <p className="mt-2 text-xs text-[var(--muted)]">Weather data by <a className="underline" href="https://open-meteo.com/en/docs/historical-weather-api">Open-Meteo</a> under <a className="underline" href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>. ReSiDens aggregates daily ERA5 values.</p>
        </div>
      )}
      {calendar?.supported ? (
        <div>
          <h2 className="mb-2 font-bold">Holiday calendar</h2>
          <p className="mb-3 text-sm text-[var(--muted)]">Add school-break days, long weekends, or non-working days. Enter one calendar date per record.</p>
          <form className="mb-4 grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_2fr_1fr_auto]" onSubmit={event => { event.preventDefault(); submit('/calendar', form) }}>
            <label className="grid gap-1 text-sm font-semibold">Date<input className={field} required type="date" value={form.date} onChange={event => setForm({ ...form, date: event.target.value })} /></label>
            <label className="grid gap-1 text-sm font-semibold">Name<input className={field} required maxLength={120} value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} /></label>
            <div className="grid gap-1 text-sm font-semibold"><label htmlFor="forecast-calendar-type">Type</label><select id="forecast-calendar-type" className={field} value={form.type} onChange={event => setForm({ ...form, type: event.target.value })}>
              {Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select></div>
            <div className="flex flex-wrap gap-2">
              <button type="submit" className={action + ' bg-emerald-700 text-white hover:bg-emerald-800'} disabled={busy}>{form.id ? 'Save edit' : 'Add date'}</button>
              {form.id && <button type="button" className={action} onClick={() => setForm(empty)}>Cancel</button>}
            </div>
          </form>
          {entries.length ? <div className="max-h-72 overflow-auto rounded-lg border border-[var(--border)]" role="region" aria-label="Holiday calendar" tabIndex={0}>
            <table className="w-full min-w-[32rem] text-left text-sm">
              <thead className="sticky top-0 bg-[var(--app-bg)]"><tr>{['Date', 'Name', 'Type', 'Source', 'Actions'].map(label => <th key={label} scope="col" className="p-2">{label}</th>)}</tr></thead>
              <tbody className="divide-y divide-[var(--border)]">{entries.map(entry => <tr key={entry.id}>
                <td className="whitespace-nowrap p-2">{formatOccupancyDate(entry.date)}</td><th className="p-2" scope="row">{entry.name}</th><td className="p-2">{labels[entry.type]}</td>
                <td className="p-2 text-[var(--muted)]">{entry.editable ? 'Staff' : entry.source}</td><td className="p-2">{entry.editable && <button type="button" className={action} onClick={() => setForm({ id: String(entry.id), date: entry.date, name: entry.name, type: entry.type })}>Edit</button>}</td>
              </tr>)}</tbody>
            </table>
          </div> : <EmptyRow message="No calendar dates have been recorded." />}
        </div>
      ) : data && <EmptyRow message="Apply the forecast data migration to manage the calendar." />}
    </Panel>
  )
}


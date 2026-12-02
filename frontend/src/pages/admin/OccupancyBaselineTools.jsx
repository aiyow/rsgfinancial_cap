import { useRef, useState } from 'react'
import { Download, Upload } from 'lucide-react'
import { EmptyRow, Panel } from '../../components/DashboardLayout'
import { apiRequest } from '../../services/api'
import { downloadOccupancyCsv, formatOccupancyDate } from '../../utils/occupancyHistory'

const headers = ['UNIT', 'EFFECTIVE DATE', 'STATUS', 'HEADCOUNT', 'TYPE']
const buttonClass = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-[var(--border)] px-3 py-2 text-sm font-bold disabled:opacity-50'
const cellClass = 'px-3 py-2.5'

export default function OccupancyBaselineTools({ token, baselineDate, missing, loading, onRecord, onImported }) {
  const input = useRef(null)
  const [file, setFile] = useState(null)
  const [csv, setCsv] = useState('')
  const [preview, setPreview] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function previewCsv() {
    setBusy(true)
    setPreview(null)
    setError('')
    try {
      if (file.size > 80_000) throw new Error('Choose a CSV smaller than 80 KB.')
      const text = await file.text()
      const result = await apiRequest('/api/occupancy-history/bulk/preview', { method: 'POST', token, body: { csv: text } })
      setCsv(text)
      setPreview(result)
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  async function importCsv() {
    setBusy(true)
    setError('')
    try {
      const result = await apiRequest('/api/occupancy-history/bulk', { method: 'POST', token, body: { csv } })
      setPreview(null)
      setCsv('')
      setFile(null)
      input.current.value = ''
      await onImported(result.importedCount)
    } catch (requestError) {
      if (requestError.data?.rows) setPreview(requestError.data)
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
      <Panel title="Import occupancy baselines" description="A baseline is a unit’s verified occupancy at the start of the first imported billing cycle.">
        <div className="mb-4 rounded-lg bg-[var(--app-bg)] px-3 py-3 text-sm text-[var(--ink)]">
          <p>{baselineDate ? 'Use records that establish the unit’s status as of ' + formatOccupancyDate(baselineDate) + '.' : 'The first imported water cycle will set the baseline date.'} Check dated lease, move-in, or vacancy records.</p>
          <p className="mt-2">If the old status is unknown, leave the baseline blank. Use <strong>Record Change</strong> when you have a verified status and effective date.</p>
        </div>
        <p className="mb-3 text-sm text-[var(--muted)]">
          Use YYYY-MM-DD dates. For occupied units, enter a whole headcount or write <strong>UNKNOWN</strong> in HEADCOUNT.
          For vacant units, use 0. TYPE can be Owner-occupied, Long-term tenant, Short-term rental, Under renovation, or blank.
        </p>
        <button type="button" className={buttonClass} onClick={() => downloadOccupancyCsv('occupancy-baseline-template.csv', [
          headers, ...(missing?.map(unit => [unit.unitNumber, baselineDate ?? '', '', '', '']) ?? []),
        ])}><Download size={16} aria-hidden="true" />Download CSV template</button>

        <div className="mt-4 flex flex-wrap items-end gap-3">
          <label className="grid min-w-0 flex-1 gap-1 text-sm font-semibold">Occupancy CSV
            <input ref={input} type="file" accept=".csv,text/csv" disabled={busy}
              className="w-full min-w-0 rounded-lg border border-[var(--border)] p-2 text-sm file:mr-2 file:rounded file:border-0 file:bg-emerald-50 file:px-2 file:py-1"
              onChange={event => { setFile(event.target.files[0] ?? null); setPreview(null); setError('') }} />
          </label>
          <button type="button" disabled={!file || busy} className={buttonClass} onClick={previewCsv}>Preview CSV</button>
        </div>
        {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
        {preview && (
          <div className="mt-4 border-t border-[var(--border)] pt-4">
            <p role="status" className="mb-2 text-sm font-semibold">
              {preview.rows.length} {preview.rows.length === 1 ? 'row' : 'rows'} · {preview.rows.filter(row => row.errors.length).length} with errors
            </p>
            <div className="max-h-72 overflow-auto rounded-xl border border-[var(--border)]" role="region" aria-label="Occupancy CSV preview" tabIndex={0}>
              <table className="w-full min-w-[35rem] text-left text-sm">
                <thead className="sticky top-0 bg-[var(--app-bg)] text-xs">
                  <tr>{['Row', 'Unit', 'Effective date', 'Status', 'Headcount', 'Result'].map(label => <th scope="col" className={cellClass} key={label}>{label}</th>)}</tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {preview.rows.map(row => <tr key={row.rowNumber} className={row.errors.length ? 'bg-red-50' : ''}>
                    <td className={cellClass}>{row.rowNumber}</td><td className={cellClass}>{row.unitNumber || '—'}</td>
                    <td className={cellClass}>{row.effectiveDate || '—'}</td><td className={cellClass}>{row.status || '—'}</td>
                    <td className={cellClass}>{row.entry?.residentCount ?? (row.headcount || '—')}</td>
                    <td className={cellClass}>
                      {row.errors.map((message, index) => <p className="text-red-800" key={index}>{message}</p>)}
                      {row.warnings.map(message => <p className="text-amber-800" key={message}>{message}</p>)}
                      {!row.errors.length && !row.warnings.length && <span className="text-emerald-800">Ready</span>}
                    </td>
                  </tr>)}
                </tbody>
              </table>
            </div>
            <button type="button" className={buttonClass + ' mt-3 border-emerald-700 bg-emerald-700 text-white'} disabled={busy || !preview.valid} onClick={importCsv}>
              <Upload size={16} aria-hidden="true" />{busy ? 'Working…' : 'Confirm import'}
            </button>
          </div>
        )}
      </Panel>
      <Panel title="Units without an occupancy baseline" description={baselineDate
        ? 'Baseline date · ' + formatOccupancyDate(baselineDate)
        : 'The first historical water import sets the baseline date. The list shows units with no saved record.'}>
        {loading && <p role="status" className="text-sm text-[var(--muted)]">Checking units…</p>}
        {missing?.length > 0 && <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900">
          <p className="font-bold">{missing.length} {missing.length === 1 ? 'unit needs' : 'units need'} a baseline</p>
          <p>{missing.filter(unit => !unit.hasRecord).length} with no occupancy record</p>
        </div>}
        {missing?.length === 0 && <EmptyRow message="Every unit has a verified baseline." />}
        {missing?.length > 0 && <div className="max-h-72 overflow-auto rounded-lg border border-[var(--border)]" role="region" aria-label="Units missing a baseline" tabIndex={0}>
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 bg-[var(--app-bg)] text-xs"><tr><th scope="col" className={cellClass}>Unit</th><th scope="col" className={cellClass}>Action</th></tr></thead>
            <tbody className="divide-y divide-[var(--border)]">
              {missing.map(unit => <tr key={unit.id}><th scope="row" className={cellClass}>Unit {unit.unitNumber}</th>
                <td className={cellClass}><button type="button" className="font-bold text-emerald-800 hover:underline" onClick={() => onRecord(unit)}>Record baseline</button></td></tr>)}
            </tbody>
          </table>
        </div>}
      </Panel>
    </div>
  )
}


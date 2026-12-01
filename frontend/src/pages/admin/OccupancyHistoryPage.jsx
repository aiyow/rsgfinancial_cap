import { useEffect, useRef, useState } from 'react'
import { ClipboardList, History, Plus, Upload } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import DashboardLayout, { EmptyRow, Panel } from '../../components/DashboardLayout'
import useAuth from '../../hooks/useAuth'
import { apiRequest } from '../../services/api'
import { formatOccupancyDate, occupancyHeadcount, occupancyStatusLabels, occupancyTypeLabels } from '../../utils/occupancyHistory'
import OccupancyBaselineTools from './OccupancyBaselineTools'
import OccupancyHistoryTable, { OccupancyStatus } from './OccupancyHistoryTable'

const historyUrl = '/api/occupancy-history'
const inputClass = 'w-full min-w-0 rounded-xl border border-[var(--border)] bg-white px-3 py-2.5 text-sm text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-emerald-600 disabled:bg-slate-100'
const labelClass = 'grid min-w-0 gap-1.5 text-sm font-semibold text-[var(--ink)]'
const primaryClass = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 py-2 text-sm font-bold text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50'
const secondaryClass = 'inline-flex min-h-10 items-center justify-center gap-1 rounded-xl border border-[var(--border)] bg-white px-3 py-2 text-sm font-semibold text-[var(--ink)] hover:bg-[var(--app-bg)] disabled:opacity-40'
const tabs = [
  { key: 'record', label: 'Record Change', icon: ClipboardList },
  { key: 'history', label: 'History', icon: History },
  { key: 'baselines', label: 'Baselines', icon: Upload },
]
const dayFormatter = new Intl.DateTimeFormat('en', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Manila' })

function manilaToday() {
  const { year, month, day } = Object.fromEntries(dayFormatter.formatToParts().map(({ type, value }) => [type, value]))
  return year + '-' + month + '-' + day
}

const blankForm = (unitId = '', effectiveDate = manilaToday()) => ({
  unitId, effectiveDate, status: '', residentCount: '', headcountUnknown: false,
  occupancyType: '', note: '', isMoveIn: false, revisionId: null,
})

export default function OccupancyHistoryPage() {
  const { token } = useAuth()
  const [params, setParams] = useSearchParams()
  const tab = tabs.find(item => item.key === params.get('tab'))?.key ?? 'record'
  const unitId = params.get('unit') ?? ''
  const [units, setUnits] = useState(null)
  const [data, setData] = useState(null)
  const [unitSearch, setUnitSearch] = useState('')
  const [draft, setDraft] = useState(blankForm)
  const [unitsError, setUnitsError] = useState('')
  const [historyError, setHistoryError] = useState('')
  const [feedback, setFeedback] = useState(null)
  const [voidTarget, setVoidTarget] = useState(null)
  const [voidReason, setVoidReason] = useState('')
  const [voidError, setVoidError] = useState('')
  const [busy, setBusy] = useState(false)
  const dialogRef = useRef(null)
  const statusRef = useRef(null)

  useEffect(() => {
    let active = true
    apiRequest('/api/units', { token }).then(result => {
      if (active) setUnits(result.units)
    }).catch(error => {
      if (active) setUnitsError(error.message)
    })
    apiRequest(historyUrl, { token }).then(result => {
      if (active) setData(result)
    }).catch(error => {
      if (active) setHistoryError(error.message)
    })
    return () => { active = false }
  }, [token])

  useEffect(() => {
    const dialog = dialogRef.current
    if (voidTarget && !dialog.open) dialog.showModal()
    if (!voidTarget && dialog.open) dialog.close()
  }, [voidTarget])

  const form = draft.unitId === unitId ? draft : blankForm(unitId)
  const editing = Boolean(form.revisionId)
  const unit = units?.find(item => String(item.id) === unitId)
  useEffect(() => {
    if (tab === 'record' && editing && unit) statusRef.current?.focus()
  }, [tab, editing, unit])

  const today = data?.today ?? manilaToday()
  const current = data?.current?.[unitId]
  const unitEntries = data?.history.filter(entry => String(entry.unitId) === unitId) ?? []
  const scheduled = unitEntries.filter(entry => entry.effectiveDate > today).sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate))
  const duplicate = unitEntries.find(entry => entry.effectiveDate === form.effectiveDate)
  const dateBeforeFirstImport = data?.earliestImportedMonth && form.effectiveDate && form.effectiveDate < data.earliestImportedMonth
  const matchingUnits = units?.filter(item => String(item.unitNumber).toLowerCase().includes(unitSearch.trim().toLowerCase()))
  const availableUnits = unit && !matchingUnits.includes(unit) ? [unit, ...matchingUnits] : matchingUnits ?? []
  let missing = null
  if (data && units) {
    const baseline = new Map()
    const unitsWithRecords = new Set()
    for (const entry of data.history) {
      unitsWithRecords.add(String(entry.unitId))
      if ((!data.baselineDate || entry.effectiveDate <= data.baselineDate) && !baseline.has(String(entry.unitId))) {
        baseline.set(String(entry.unitId), entry.status)
      }
    }
    missing = units.filter(item => !baseline.has(String(item.id)) || (data.baselineDate && baseline.get(String(item.id)) === 'UNKNOWN'))
      .map(item => ({ ...item, hasRecord: unitsWithRecords.has(String(item.id)) }))
  }

  function changeTab(next) {
    const updated = new URLSearchParams(params)
    if (next === 'record') updated.delete('tab')
    else updated.set('tab', next)
    setParams(updated)
  }

  function navigateTabs(event) {
    let index = tabs.findIndex(item => item.key === tab)
    if (event.key === 'Home') index = 0
    else if (event.key === 'End') index = tabs.length - 1
    else if (event.key === 'ArrowLeft') index = (index - 1 + tabs.length) % tabs.length
    else if (event.key === 'ArrowRight') index = (index + 1) % tabs.length
    else return
    event.preventDefault()
    changeTab(tabs[index].key)
    document.getElementById('occupancy-tab-' + tabs[index].key)?.focus()
  }

  function selectUnit(id) {
    setFeedback(null)
    setDraft(blankForm(id))
    setParams(id ? { unit: id } : {})
  }

  function editEntry(entry) {
    setFeedback(null)
    setUnitSearch('')
    setDraft({
      unitId: String(entry.unitId), effectiveDate: entry.effectiveDate, status: entry.status,
      residentCount: entry.residentCount === null ? '' : String(entry.residentCount),
      headcountUnknown: entry.status === 'OCCUPIED' && entry.residentCount === null,
      occupancyType: entry.occupancyType ?? '', note: entry.note ?? '', isMoveIn: entry.isMoveIn ?? false,
      revisionId: String(entry.revisionId),
    })
    setParams({ unit: String(entry.unitId) })
  }

  function addBaseline(item) {
    const id = String(item.id)
    setUnitSearch('')
    setFeedback(null)
    setDraft(blankForm(id, data?.baselineDate ?? manilaToday()))
    setParams({ unit: id })
  }

  function startVoid(entry) {
    setVoidReason('')
    setVoidError('')
    setVoidTarget(entry)
  }

  async function refreshAfterWrite(message) {
    setFeedback({ text: message })
    try {
      setData(await apiRequest(historyUrl, { token }))
      setHistoryError('')
    } catch {
      setHistoryError('The change was saved. Reload the page to see the latest occupancy history.')
    }
  }

  async function saveChange(event) {
    event.preventDefault()
    if (!unit || busy || (!editing && duplicate)) return
    setBusy(true)
    setFeedback(null)
    try {
      let count = null
      if (form.status === 'VACANT') count = 0
      if (form.status === 'OCCUPIED' && !form.headcountUnknown) count = Number(form.residentCount)
      await apiRequest(historyUrl + '/' + unitId, { token, method: 'POST', body: {
        effectiveDate: form.effectiveDate, status: form.status, residentCount: count,
        headcountUnknown: form.headcountUnknown, occupancyType: form.occupancyType || null,
        note: form.note, isMoveIn: form.isMoveIn, revisionId: form.revisionId ?? undefined,
      } })
      setDraft(blankForm(unitId))
      await refreshAfterWrite('Occupancy change saved.')
    } catch (error) {
      setFeedback({ error: true, text: error.message })
    } finally {
      setBusy(false)
    }
  }

  async function confirmCurrent() {
    if (busy || !current) return
    setBusy(true)
    setFeedback(null)
    try {
      await apiRequest(historyUrl + '/' + unitId + '/confirm', {
        token, method: 'POST', body: { revisionId: current.revisionId },
      })
      await refreshAfterWrite('Current occupancy confirmed.')
    } catch (error) {
      setFeedback({ error: true, text: error.message })
    } finally {
      setBusy(false)
    }
  }

  async function voidChange(event) {
    event.preventDefault()
    if (busy || !voidTarget || !voidReason.trim()) return
    setBusy(true)
    setFeedback(null)
    setVoidError('')
    try {
      await apiRequest(historyUrl + '/' + voidTarget.unitId + '/void', { token, method: 'POST',
        body: { revisionId: voidTarget.revisionId, reason: voidReason.trim() } })
      setVoidTarget(null)
      await refreshAfterWrite('Occupancy change voided.')
    } catch (error) {
      setVoidError(error.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <DashboardLayout title="Occupancy History">
      <header className="mb-5">
        <h1 className="text-2xl font-bold tracking-tight text-[var(--ink)] sm:text-3xl">Occupancy History</h1>
        <p className="mt-1 text-sm text-[var(--muted)]">Record move-ins, move-outs, and changes in resident headcount.</p>
      </header>

      <div role="tablist" aria-label="Occupancy history sections" onKeyDown={navigateTabs} className="mb-5 flex w-full gap-1 rounded-xl border border-[var(--border)] bg-white p-1 sm:w-fit">
        {tabs.map(({ key, label, icon: Icon }) => (
          <button key={key} type="button" role="tab" id={'occupancy-tab-' + key} aria-controls={'occupancy-panel-' + key}
            aria-selected={tab === key} tabIndex={tab === key ? 0 : -1} onClick={() => changeTab(key)}
            className={'inline-flex min-h-10 flex-1 items-center justify-center gap-2 rounded-lg px-2 text-sm font-bold focus-visible:outline-2 focus-visible:outline-emerald-600 sm:flex-none sm:px-4 '
              + (tab === key ? 'bg-emerald-700 text-white' : 'text-[var(--muted)] hover:bg-[var(--app-bg)]')}>
            <Icon size={16} className="hidden sm:block" aria-hidden="true" />{label}
          </button>
        ))}
      </div>

      {feedback && <p role={feedback.error ? 'alert' : 'status'} className={'mb-5 rounded-xl border px-4 py-3 text-sm '
        + (feedback.error ? 'border-red-200 bg-red-50 text-red-800' : 'border-emerald-200 bg-emerald-50 text-emerald-900')}>{feedback.text}</p>}
      {historyError && <p role="alert" className="mb-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{historyError}</p>}

      <section role="tabpanel" id="occupancy-panel-record" aria-labelledby="occupancy-tab-record" hidden={tab !== 'record'} tabIndex={0}>
        <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <Panel title={editing ? 'Edit occupancy change' : 'Record occupancy'} description="Choose a unit and use the date the change takes effect.">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className={labelClass}>Search unit number
                <input type="search" className={inputClass} value={unitSearch} onChange={event => setUnitSearch(event.target.value)} placeholder="e.g. 513" disabled={!units || busy} />
              </label>
              <label className={labelClass}>Unit
                <select className={inputClass} value={unitId} onChange={event => selectUnit(event.target.value)} disabled={!units || busy}>
                  <option value="">{units ? 'Select a unit' : 'Loading units…'}</option>
                  {availableUnits.map(item => <option value={item.id} key={item.id}>Unit {item.unitNumber}{item.floor ? ' · Floor ' + item.floor : ''}</option>)}
                </select>
              </label>
            </div>
            {unitsError && <p role="alert" className="mt-3 text-sm text-red-700">{unitsError}</p>}
            {unitSearch.trim() && matchingUnits?.length === 0 && <p className="mt-3 text-sm text-[var(--muted)]">No units match that number.</p>}
            {unitId && units && !unit && <p className="mt-3 text-sm text-red-700">Unit not found. Choose a unit from the list.</p>}

            {unit && (
              <form onSubmit={saveChange} className="mt-5 border-t border-[var(--border)] pt-5">
                <fieldset className="grid gap-4" disabled={!data || busy || Boolean(historyError)}>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <label className={labelClass}>Effective date
                      <input className={inputClass} type="date" required value={form.effectiveDate} readOnly={editing}
                        onChange={event => setDraft({ ...form, effectiveDate: event.target.value })} />
                    </label>
                    <label className={labelClass}>Occupancy status
                      <select ref={statusRef} className={inputClass} required value={form.status}
                        onChange={event => setDraft({ ...form, status: event.target.value, residentCount: '', headcountUnknown: false, isMoveIn: false })}>
                        <option value="">Select a status</option>
                        {Object.entries(occupancyStatusLabels).filter(([key]) => key !== 'REMOVED').map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                      </select>
                    </label>
                  </div>
                  {dateBeforeFirstImport && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
                    This date is before the first imported month ({formatOccupancyDate(data.earliestImportedMonth)}). Verify the effective date before saving.
                  </p>}
                  {duplicate && !editing && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
                    This unit already has an entry for that date. <button type="button" onClick={() => editEntry(duplicate)} className="font-bold underline">Edit saved entry</button>
                  </p>}
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <label className={labelClass}>Resident headcount
                        <input className={inputClass} type="number" min="1" max="2147483647" step="1"
                          required={form.status === 'OCCUPIED' && !form.headcountUnknown}
                          disabled={form.status !== 'OCCUPIED' || form.headcountUnknown}
                          value={form.status === 'VACANT' ? '0' : form.residentCount}
                          onChange={event => setDraft({ ...form, residentCount: event.target.value })} />
                      </label>
                      {form.status === 'OCCUPIED' && <label className="mt-2 flex cursor-pointer items-center gap-2 text-sm text-[var(--ink)]">
                        <input type="checkbox" checked={form.headcountUnknown} onChange={event =>
                          setDraft({ ...form, headcountUnknown: event.target.checked, residentCount: '' })} />Headcount unknown
                      </label>}
                    </div>
                    <label className={labelClass + ' content-start'}>Occupancy type
                      <select className={inputClass} value={form.occupancyType} onChange={event => setDraft({ ...form, occupancyType: event.target.value })}>
                        <option value="">Unspecified</option>
                        {Object.entries(occupancyTypeLabels).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
                      </select>
                    </label>
                  </div>
                  {form.status === 'OCCUPIED' && <label className="flex cursor-pointer items-center gap-2 text-sm text-[var(--ink)]">
                    <input type="checkbox" checked={form.isMoveIn} onChange={event => setDraft({ ...form, isMoveIn: event.target.checked })} />
                    This date is a verified move-in
                  </label>}
                  <label className={labelClass}>Note <span className="sr-only">(optional)</span>
                    <textarea className={inputClass} rows={2} maxLength={500} value={form.note} onChange={event => setDraft({ ...form, note: event.target.value })} />
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <button type="submit" className={primaryClass} disabled={Boolean(duplicate && !editing)}>
                      <Plus size={16} aria-hidden="true" />{busy ? 'Saving…' : editing ? 'Save correction' : 'Save change'}
                    </button>
                    {editing && <button type="button" className={secondaryClass} onClick={() => {
                      setDraft(blankForm(unitId))
                      changeTab('history')
                    }}>Cancel edit</button>}
                  </div>
                </fieldset>
              </form>
            )}
          </Panel>

          <Panel title={unit ? 'Unit ' + unit.unitNumber : 'Current occupancy'}>
            {!unit && <EmptyRow message="Select a unit to see its current occupancy and scheduled changes." />}
            {unit && !data && !historyError && <p role="status" className="text-sm text-[var(--muted)]">Loading occupancy history…</p>}
            {unit && data && (
              <>
                {current ? (
                  <>
                    {current.stale && <p className="mb-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-900">Please confirm · {data.staleMonths}+ months since this record was last verified.</p>}
                    <dl className="divide-y divide-[var(--border)] text-sm">
                      <div className="flex items-center justify-between gap-3 py-2"><dt>Current status</dt><dd><OccupancyStatus status={current.status} /></dd></div>
                      <div className="flex items-center justify-between gap-3 py-2"><dt>Resident headcount</dt><dd className="font-semibold tabular-nums">{occupancyHeadcount(current)}</dd></div>
                      <div className="flex items-center justify-between gap-3 py-2"><dt>Effective since</dt><dd><time dateTime={current.effectiveDate}>{formatOccupancyDate(current.effectiveDate)}</time></dd></div>
                      <div className="flex items-center justify-between gap-3 py-2"><dt>Occupancy type</dt><dd className="text-right">{occupancyTypeLabels[current.occupancyType] ?? 'Unspecified'}</dd></div>
                      <div className="flex items-center justify-between gap-3 py-2"><dt>Months since move-in</dt><dd>{current.monthsSinceMoveIn ?? 'Unknown'}</dd></div>
                      {current.confirmedAt && <div className="flex items-center justify-between gap-3 py-2"><dt>Last confirmed</dt><dd>{formatOccupancyDate(current.confirmedAt)}</dd></div>}
                    </dl>
                    <button type="button" className={secondaryClass + ' mt-2'} disabled={busy || Boolean(historyError)} onClick={confirmCurrent}>Confirm still accurate</button>
                  </>
                ) : <EmptyRow message="No occupancy change has taken effect for this unit yet." />}
                <h3 className="mt-4 border-t border-[var(--border)] pt-3 text-sm font-bold">Scheduled changes</h3>
                {scheduled.length ? <ul className="mt-1 divide-y divide-[var(--border)] text-sm">
                  {scheduled.map(entry => <li key={entry.revisionId} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <time dateTime={entry.effectiveDate}>{formatOccupancyDate(entry.effectiveDate)}</time>
                    <span className="flex items-center gap-2"><OccupancyStatus status={entry.status} />{entry.status === 'OCCUPIED' && occupancyHeadcount(entry)}</span>
                  </li>)}
                </ul> : <p className="mt-1 text-sm text-[var(--muted)]">No scheduled changes.</p>}
              </>
            )}
            <details className="mt-4 border-t border-[var(--border)] pt-3 text-sm">
              <summary className="cursor-pointer font-bold text-[var(--ink)]">How occupancy affects forecasts</summary>
              <p className="mt-2 leading-relaxed text-[var(--muted)]">A change applies from its effective date through the next change. Ridge tests occupied days and cycle-average residents. It uses records entered before the cycle opens in Manila, including scheduled changes already on file, and can use meter history when occupancy information is missing.</p>
            </details>
          </Panel>
        </div>
      </section>

      <section role="tabpanel" id="occupancy-panel-history" aria-labelledby="occupancy-tab-history" hidden={tab !== 'history'} tabIndex={0}>
        <OccupancyHistoryTable entries={data?.activity} loading={!data && !historyError} active={tab === 'history'} today={today}
          busy={busy} onEdit={editEntry} onVoid={startVoid} />
      </section>

      <section role="tabpanel" id="occupancy-panel-baselines" aria-labelledby="occupancy-tab-baselines" hidden={tab !== 'baselines'} tabIndex={0}>
        <OccupancyBaselineTools token={token} baselineDate={data?.baselineDate} missing={missing}
          loading={!missing && !historyError && !unitsError} onRecord={addBaseline}
          onImported={count => refreshAfterWrite('Imported ' + count + (count === 1 ? ' occupancy entry.' : ' occupancy entries.'))} />
      </section>

      <dialog ref={dialogRef} aria-labelledby="void-occupancy-title" aria-describedby="void-occupancy-description"
        onCancel={event => { event.preventDefault(); if (!busy) setVoidTarget(null) }}
        className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl border border-[var(--border)] bg-white p-5 text-[var(--ink)] shadow-xl backdrop:bg-slate-950/45 sm:p-6">
        <form onSubmit={voidChange}>
          <h2 id="void-occupancy-title" className="text-lg font-bold">Void occupancy change?</h2>
          {voidTarget && <p id="void-occupancy-description" className="mt-2 text-sm text-[var(--muted)]">
            Unit {voidTarget.unitNumber} · {formatOccupancyDate(voidTarget.effectiveDate)}. The original entry and your reason will stay in History.
          </p>}
          <label className={labelClass + ' mt-4'}>Reason for voiding
            <textarea className={inputClass} required maxLength={500} value={voidReason} onChange={event => setVoidReason(event.target.value)} />
          </label>
          {voidError && <p role="alert" className="mt-3 text-sm text-red-700">{voidError}</p>}
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" className={secondaryClass} onClick={() => setVoidTarget(null)} disabled={busy}>Cancel</button>
            <button type="submit" className="rounded-xl bg-red-700 px-4 py-2 text-sm font-bold text-white hover:bg-red-800 disabled:opacity-50" disabled={busy || !voidReason.trim()}>{busy ? 'Voiding…' : 'Void change'}</button>
          </div>
        </form>
      </dialog>
    </DashboardLayout>
  )
}


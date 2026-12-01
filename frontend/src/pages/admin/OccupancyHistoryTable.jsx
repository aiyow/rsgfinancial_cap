import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Download } from 'lucide-react'
import { EmptyRow, Panel } from '../../components/DashboardLayout'
import {
  downloadOccupancyCsv, formatOccupancyDate, formatOccupancyTime, occupancyHeadcount, occupancyStatusLabels, occupancyTypeLabels,
} from '../../utils/occupancyHistory'

const events = { CHANGE: 'Recorded', CORRECTION: 'Corrected', CONFIRM: 'Confirmed', VOID: 'Voided' }
const rowsPerPage = 12
const filterClass = 'w-full min-w-0 rounded-xl border border-[var(--border)] bg-white px-3 py-2.5 text-sm'
const buttonClass = 'inline-flex min-h-10 items-center justify-center gap-1 rounded-xl border border-[var(--border)] bg-white px-3 text-sm font-semibold hover:bg-[var(--app-bg)] disabled:opacity-40'

function changeSummary(entry) {
  const status = occupancyStatusLabels[entry.status] ?? '—'
  const type = occupancyTypeLabels[entry.occupancyType]
  return [status, occupancyHeadcount(entry), type, entry.isMoveIn && 'Move-in', entry.note].filter(Boolean).join(' · ')
}

function exportHistory(matches) {
  downloadOccupancyCsv('occupancy-history.csv', [
    ['UNIT', 'EFFECTIVE DATE', 'STATUS', 'HEADCOUNT', 'TYPE', 'EVENT', 'RECORDED AT (UTC)', 'RECORDED BY', 'NOTE', 'VOID REASON', 'PREVIOUS VALUES', 'SUPERSEDED'],
    ...matches.map(entry => [
      entry.unitNumber, entry.effectiveDate, occupancyStatusLabels[entry.status], occupancyHeadcount(entry),
      occupancyTypeLabels[entry.occupancyType], events[entry.event], entry.recordedAt,
      entry.createdByName, entry.note, entry.voidReason, entry.previous ? changeSummary(entry.previous) : '', entry.superseded ? 'Yes' : '',
    ]),
  ])
}

export function OccupancyStatus({ status }) {
  const color = status === 'OCCUPIED' ? 'bg-emerald-100 text-emerald-900'
    : status === 'VACANT' ? 'bg-slate-100 text-slate-700' : 'bg-amber-100 text-amber-900'
  return <span className={'inline-flex rounded-full px-2.5 py-1 text-xs font-bold ' + color}>{occupancyStatusLabels[status]}</span>
}

export default function OccupancyHistoryTable({ entries, loading, active, today, busy, onEdit, onVoid }) {
  const [filters, setFilters] = useState({ search: '', status: '', from: '', to: '' })
  const [page, setPage] = useState(1)
  const scrollRef = useRef(null)
  useEffect(() => {
    if (active && scrollRef.current) scrollRef.current.scrollLeft = 0
  }, [active])

  const search = filters.search.trim().toLowerCase()
  const invalidRange = filters.from && filters.to && filters.from > filters.to
  const matches = entries?.filter(entry => !invalidRange &&
    String(entry.unitNumber).toLowerCase().includes(search) &&
    (!filters.status || entry.status === filters.status) &&
    (!filters.from || entry.effectiveDate >= filters.from) &&
    (!filters.to || entry.effectiveDate <= filters.to)) ?? []
  const pageCount = Math.ceil(matches.length / rowsPerPage)
  const currentPage = Math.min(page, pageCount || 1)
  const firstIndex = (currentPage - 1) * rowsPerPage
  const visible = matches.slice(firstIndex, firstIndex + rowsPerPage)

  function setFilter(key, value) {
    setFilters(previous => ({ ...previous, [key]: value }))
    setPage(1)
  }

  return (
    <Panel title="Occupancy activity" description="Review entries, corrections, voids, and confirmations across all units.">
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <label className="grid min-w-0 gap-1.5 text-sm font-semibold">Unit number
          <input type="search" className={filterClass} placeholder="e.g. 513" value={filters.search} onChange={event => setFilter('search', event.target.value)} />
        </label>
        <label className="grid min-w-0 gap-1.5 text-sm font-semibold">Status
          <select className={filterClass} value={filters.status} onChange={event => setFilter('status', event.target.value)}>
            <option value="">All statuses</option>
            {Object.entries(occupancyStatusLabels).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
          </select>
        </label>
        <label className="grid min-w-0 gap-1.5 text-sm font-semibold">Effective from
          <input type="date" className={filterClass} value={filters.from} onChange={event => setFilter('from', event.target.value)} />
        </label>
        <label className="grid min-w-0 gap-1.5 text-sm font-semibold">Effective through
          <input type="date" className={filterClass} value={filters.to} onChange={event => setFilter('to', event.target.value)} />
        </label>
      </div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-[var(--muted)]" aria-live="polite">
          {matches.length ? matches.length + (matches.length === 1 ? ' matching entry' : ' matching entries') : ''}
        </p>
        <button type="button" className={buttonClass} disabled={!matches.length} onClick={() => exportHistory(matches)}><Download size={16} aria-hidden="true" />Export CSV</button>
      </div>
      {invalidRange && <p role="alert" className="text-sm text-red-700">The end date must be on or after the start date.</p>}
      {loading && <p role="status" className="text-sm text-[var(--muted)]">Loading occupancy history…</p>}
      {entries && !invalidRange && !matches.length && <EmptyRow message={entries.length ? 'No occupancy activity matches these filters.' : 'No occupancy changes have been recorded yet.'} />}
      {visible.length > 0 && (
        <>
          <p className="mb-2 text-xs text-[var(--muted)] lg:hidden">Scroll horizontally to see all columns.</p>
          <div ref={scrollRef} className="overflow-x-auto rounded-xl border border-[var(--border)]" role="region" aria-label="Occupancy history table" tabIndex={0}>
            <table className="w-full min-w-[55rem] text-left text-sm">
              <thead className="border-b border-[var(--border)] bg-[var(--app-bg)] text-xs text-[var(--muted)]">
                <tr>{['Unit', 'Effective date', 'Status', 'Headcount', 'Type and notes', 'Activity', 'Actions'].map(label => (
                  <th key={label} scope="col" className={'whitespace-nowrap px-3 py-3 ' + (label === 'Actions' || label === 'Headcount' ? 'text-right' : '')}>{label}</th>
                ))}</tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {visible.map(entry => {
                  const actionable = !entry.superseded && (entry.event === 'CHANGE' || entry.event === 'CORRECTION')
                  return (
                    <tr key={entry.eventId ? 'confirmation-' + entry.eventId : 'revision-' + entry.revisionId} className="align-top hover:bg-[var(--app-bg)]/60">
                      <th scope="row" className="whitespace-nowrap px-3 py-3 font-bold">Unit {entry.unitNumber}</th>
                      <td className="whitespace-nowrap px-3 py-3">
                        <time dateTime={entry.effectiveDate}>{formatOccupancyDate(entry.effectiveDate)}</time>
                        {actionable && entry.effectiveDate > today && <span className="block text-xs text-[var(--muted)]">Scheduled</span>}
                      </td>
                      <td className="px-3 py-3"><OccupancyStatus status={entry.status} /></td>
                      <td className="px-3 py-3 text-right tabular-nums">{occupancyHeadcount(entry)}</td>
                      <td className="min-w-[12rem] max-w-64 px-3 py-3 [overflow-wrap:anywhere]">
                        <span className="font-semibold">{occupancyTypeLabels[entry.occupancyType] ?? '—'}</span>
                        {entry.isMoveIn && <span className="ml-2 text-xs text-[var(--muted)]">Move-in</span>}
                        {entry.note && <p className="mt-1 whitespace-pre-wrap text-xs text-[var(--muted)]">{entry.note}</p>}
                        {entry.voidReason && <p className="mt-1 text-xs text-[var(--muted)]">Reason for void: {entry.voidReason}</p>}
                        {entry.previous && <p className="mt-1 text-xs text-[var(--muted)]">Previously: {changeSummary(entry.previous)}</p>}
                      </td>
                      <td className="min-w-36 px-3 py-3">
                        <span className="font-semibold">{events[entry.event]}</span>
                        {entry.superseded && <span className="ml-1 text-xs text-[var(--muted)]">· Superseded</span>}
                        <span className="block text-xs text-[var(--muted)]">{entry.createdByName ?? 'Recorder unavailable'}</span>
                        <time dateTime={entry.recordedAt} className="block whitespace-nowrap text-xs text-[var(--muted)]">{formatOccupancyDate(entry.recordedAt)} · {formatOccupancyTime(entry.recordedAt)}</time>
                      </td>
                      <td className="px-3 py-2 text-right">
                        {actionable && <div className="flex justify-end gap-1">
                          <button type="button" disabled={busy} className="min-h-9 rounded-lg px-2 font-semibold text-emerald-800 hover:bg-emerald-50 disabled:opacity-40"
                            aria-label={'Edit change for Unit ' + entry.unitNumber + ' on ' + formatOccupancyDate(entry.effectiveDate)} onClick={() => onEdit(entry)}>Edit</button>
                          <button type="button" disabled={busy} className="min-h-9 rounded-lg px-2 font-semibold text-red-700 hover:bg-red-50 disabled:opacity-40"
                            aria-label={'Void change for Unit ' + entry.unitNumber + ' on ' + formatOccupancyDate(entry.effectiveDate)} onClick={() => onVoid(entry)}>Void</button>
                        </div>}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {pageCount > 1 && <nav aria-label="Occupancy history pagination" className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm">
            <button type="button" className={buttonClass} disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}><ChevronLeft size={16} aria-hidden="true" />Previous</button>
            <span>Page {currentPage} of {pageCount}</span>
            <button type="button" className={buttonClass} disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)}>Next<ChevronRight size={16} aria-hidden="true" /></button>
          </nav>}
        </>
      )}
    </Panel>
  )
}


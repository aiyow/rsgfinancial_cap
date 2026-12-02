import { useEffect, useRef, useState } from 'react'
import { CalendarRange, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { EmptyRow } from './DashboardLayout'
import { formatOccupancyDate } from '../utils/occupancyHistory'

const labels = { holiday: 'Non-working day', long_weekend: 'Long weekend', school_break: 'Academic break' }
const field = 'min-h-11 w-full min-w-0 rounded-lg border border-[var(--border)] bg-white px-3 py-2 text-sm'
const label = 'grid min-w-0 gap-1.5 text-sm font-semibold'
const button = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50'
const secondary = button + ' border border-[var(--border)] bg-white hover:bg-emerald-50'
const primary = button + ' bg-emerald-700 text-white hover:bg-emerald-800'
const manilaYear = new Intl.DateTimeFormat('en-PH', { year: 'numeric', timeZone: 'Asia/Manila' })

function dateRange(entry) {
  const first = formatOccupancyDate(entry.date)
  return entry.endDate && entry.endDate !== entry.date ? first + ' – ' + formatOccupancyDate(entry.endDate) : first
}

export default function ForecastCalendarManager({ calendar, onSave, onRemove }) {
  const dialog = useRef(null)
  const keepEntry = useRef(null)
  const [draft, setDraft] = useState(null)
  const [selectedYear, setSelectedYear] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmRemoval, setConfirmRemoval] = useState(false)
  const editorOpen = Boolean(draft)

  useEffect(() => {
    if (editorOpen && !dialog.current?.open) dialog.current?.showModal()
  }, [editorOpen])
  useEffect(() => {
    if (confirmRemoval) keepEntry.current?.focus()
  }, [confirmRemoval])

  const academic = calendar.entries.filter(entry => entry.type === 'school_break')
  const published = academic.filter(entry => entry.published)
  const otherBreaks = academic.filter(entry => !entry.published)
  const holidays = calendar.entries.filter(entry => entry.type !== 'school_break')
  const years = [...new Set(holidays.flatMap(entry => [entry.date.slice(0, 4), (entry.endDate ?? entry.date).slice(0, 4)]))].sort().reverse()
  const currentYear = manilaYear.format(new Date())
  const year = selectedYear || (years.includes(currentYear) ? currentYear : years[0]) || 'all'
  const shownHolidays = holidays.filter(entry => year === 'all' ||
    (entry.date.slice(0, 4) <= year && (entry.endDate ?? entry.date).slice(0, 4) >= year))

  function openEditor(type, entry) {
    setNotice('')
    setError('')
    setDraft({
      id: entry ? String(entry.id) : undefined,
      savedName: entry?.name,
      revised: entry?.revised,
      published: entry?.published,
      type,
      date: entry?.date ?? '',
      endDate: entry?.endDate && entry.endDate !== entry.date ? entry.endDate : '',
      name: entry?.name ?? '',
      sourceUrl: entry?.sourceUrl ?? '',
    })
  }

  async function save(event) {
    event.preventDefault()
    const { date, endDate, id, name, sourceUrl, type } = draft
    const entry = { id, name: name.trim(), date, type }
    if (type === 'school_break' || (endDate && endDate !== date)) entry.endDate = endDate || date
    if (sourceUrl.trim()) entry.sourceUrl = sourceUrl.trim()
    setBusy(true)
    setError('')
    try {
      await onSave(entry)
      if (type !== 'school_break') setSelectedYear(date.slice(0, 4))
      setNotice(id ? 'Calendar entry updated.' : 'Calendar entry added.')
      dialog.current.close()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    setBusy(true)
    setError('')
    try {
      await onRemove(draft.id)
      setNotice(draft.published ? 'Published dates restored.' : 'Calendar entry deleted.')
      dialog.current.close()
    } catch (requestError) {
      setError(requestError.message)
    } finally {
      setBusy(false)
    }
  }

  const canSave = calendar.rangeSupported !== false || (draft && !draft.published && draft.type !== 'school_break' &&
    !draft.sourceUrl.trim() && (!draft.endDate || draft.endDate === draft.date))
  const canRemove = draft?.id && (!draft.published || draft.revised)
  const resetPublished = Boolean(draft?.published)
  const removeLabel = resetPublished ? 'Reset to published dates' : 'Delete entry'

  return (
    <div className="space-y-6">
      {notice && <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900">{notice}</p>}
      <section aria-labelledby="forecast-academic-heading">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 id="forecast-academic-heading" className="font-bold">Academic breaks</h2>
          <button type="button" className={secondary} onClick={() => openEditor('school_break')}><Plus size={16} aria-hidden="true" /> Add academic break</button>
        </div>
        {published.length > 0 && (
          <div className="rounded-xl border border-[var(--border)] bg-[var(--app-bg)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 font-bold"><CalendarRange size={17} className="text-emerald-800" aria-hidden="true" /> PUP Sta. Mesa</h3>
              <a className="text-sm font-semibold text-emerald-800 underline" href={published[0].published.sourceUrl} target="_blank" rel="noreferrer">Published calendar</a>
            </div>
            <ul className="mt-3 grid gap-2 md:grid-cols-2">
              {published.map(entry => (
                <li key={entry.key} className="flex min-w-0 flex-wrap items-start justify-between gap-2 rounded-lg border border-[var(--border)] bg-white p-3">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-semibold">{entry.name}</p>
                    <p className="mt-1 text-sm text-[var(--muted)]">{dateRange(entry)}</p>
                    {entry.revised && <p className="mt-1 text-xs text-[var(--muted)]">Staff edit · Published dates {dateRange(entry.published)}</p>}
                  </div>
                  <button type="button" className={secondary} aria-label={'Edit ' + entry.name} onClick={() => openEditor(entry.type, entry)}>
                    <Pencil size={14} aria-hidden="true" /> Edit
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {otherBreaks.length > 0 && (
          <ul className="mt-3 divide-y divide-[var(--border)] rounded-xl border border-[var(--border)]">
            {otherBreaks.map(entry => (
              <li key={entry.key} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                <div className="min-w-0"><p className="break-words text-sm font-semibold">{entry.name}</p>
                  <p className="text-sm text-[var(--muted)]">{dateRange(entry)} {entry.sourceUrl && <a className="ml-1 text-emerald-800 underline" href={entry.sourceUrl} target="_blank" rel="noreferrer">Source</a>}</p></div>
                {entry.editable && <button type="button" className={secondary} aria-label={'Edit ' + entry.name} onClick={() => openEditor(entry.type, entry)}>Edit</button>}
              </li>
            ))}
          </ul>
        )}
        {!academic.length && <EmptyRow message="No academic breaks are on file." />}
      </section>
      <section aria-labelledby="forecast-holiday-heading">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <h2 id="forecast-holiday-heading" className="font-bold">Holidays and long weekends</h2>
          <div className="flex flex-wrap items-end gap-2">
            <label className="grid gap-1 text-xs font-semibold">Year
              <select aria-label="Holiday year" className={field} value={year} onChange={event => setSelectedYear(event.target.value)}>
                <option value="all">All years</option>{years.map(item => <option key={item} value={item}>{item}</option>)}
              </select>
            </label>
            <button type="button" className={secondary} onClick={() => openEditor('holiday')}><Plus size={16} aria-hidden="true" /> Add holiday</button>
          </div>
        </div>
        {shownHolidays.length ? <div className="max-h-96 overflow-auto rounded-lg border border-[var(--border)]" role="region" aria-label="Holiday calendar" tabIndex={0}>
          <table className="w-full min-w-[34rem] text-left text-sm">
            <thead className="sticky top-0 bg-[var(--app-bg)]"><tr>{['Date', 'Name', 'Type', 'Source', 'Actions'].map(title => <th key={title} scope="col" className="px-3 py-2">{title}</th>)}</tr></thead>
            <tbody className="divide-y divide-[var(--border)]">{shownHolidays.map(entry => (
              <tr key={entry.key}>
                <td className="px-3 py-2 tabular-nums">{dateRange(entry)}</td><th className="px-3 py-2" scope="row">{entry.name}</th><td className="px-3 py-2">{labels[entry.type]}</td>
                <td className="px-3 py-2 text-[var(--muted)]">{entry.sourceUrl ? <a className="text-emerald-800 underline" href={entry.sourceUrl} target="_blank" rel="noreferrer">Source</a> : entry.editable ? 'Staff' : entry.source}</td>
                <td className="px-3 py-2">{entry.editable && <button type="button" className={secondary} aria-label={'Edit ' + entry.name} onClick={() => openEditor(entry.type, entry)}>Edit</button>}</td>
              </tr>
            ))}</tbody>
          </table>
        </div> : <EmptyRow message="No holidays or long weekends for this year." />}
      </section>
      <dialog ref={dialog} aria-labelledby="forecast-calendar-editor-heading"
        onClose={() => { setDraft(null); setConfirmRemoval(false) }}
        onCancel={event => {
          if (busy || confirmRemoval) event.preventDefault()
          if (!busy && confirmRemoval) { setConfirmRemoval(false); setError('') }
        }}
        className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-xl overflow-y-auto rounded-2xl border border-[var(--border)] bg-white p-0 text-[var(--ink)] shadow-xl backdrop:bg-slate-950/45">
        {draft && (confirmRemoval ? (
          <>
            <div className="space-y-3 p-5">
              <h2 id="forecast-calendar-editor-heading" className="text-lg font-bold">{resetPublished ? 'Restore published dates?' : 'Delete calendar entry?'}</h2>
              <p className="text-sm text-[var(--muted)]">
                {resetPublished
                  ? <>Restore <strong>{draft.savedName}</strong> to {dateRange(draft.published)} from the published PUP calendar.</>
                  : <>Remove <strong>{draft.savedName}</strong> from the current calendar. Older billing cycles can still use the dates on file when they opened.</>}
              </p>
              {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
            </div>
            <footer className="flex flex-wrap justify-end gap-2 border-t border-[var(--border)] px-5 py-3">
              <button ref={keepEntry} type="button" className={secondary} disabled={busy}
                onClick={() => { setConfirmRemoval(false); setError('') }}>Keep entry</button>
              <button type="button" className={button + (resetPublished ? ' bg-emerald-700 text-white hover:bg-emerald-800' : ' bg-red-700 text-white hover:bg-red-800')}
                disabled={busy} onClick={remove}>{busy ? 'Saving…' : removeLabel}</button>
            </footer>
          </>
        ) : (
          <form onSubmit={save}>
            <header className="border-b border-[var(--border)] bg-[var(--app-bg)] px-5 py-4">
              <h2 id="forecast-calendar-editor-heading" className="text-lg font-bold">{draft.id ? 'Edit calendar entry' : 'Add calendar entry'}</h2>
              {draft.published && <p className="mt-1 text-sm text-[var(--muted)]">PUP Sta. Mesa published dates · {dateRange(draft.published)}</p>}
            </header>
            <div className="grid gap-4 p-5 sm:grid-cols-2">
              <label className={label + ' sm:col-span-2'}>Name
                <input className={field} required maxLength={120} value={draft.name} onChange={event => setDraft({ ...draft, name: event.target.value })} />
              </label>
              <label className={label + ' sm:col-span-2'} htmlFor="forecast-calendar-editor-type">Type
                <select className={field} id="forecast-calendar-editor-type" aria-label="Type" value={draft.type} disabled={Boolean(draft.published)}
                  onChange={event => setDraft({ ...draft, type: event.target.value })}>
                  {Object.entries(labels).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
                </select>
              </label>
              <label className={label}>Start date
                <input className={field} required type="date" value={draft.date}
                  onChange={event => setDraft({ ...draft, date: event.target.value })} />
              </label>
              <label className={label}>End date
                <input className={field} type="date" min={draft.date || undefined} value={draft.endDate}
                  onChange={event => setDraft({ ...draft, endDate: event.target.value })} />
              </label>
              <p className="-mt-2 text-xs text-[var(--muted)] sm:col-span-2">Leave the end date blank for a one-day entry.</p>
              <label className={label + ' sm:col-span-2'}>Source link (optional)
                <input className={field} type="url" placeholder="https://" maxLength={500} value={draft.sourceUrl}
                  onChange={event => setDraft({ ...draft, sourceUrl: event.target.value })} />
              </label>
              {!canSave && <p className="text-sm text-amber-900 sm:col-span-2">Apply the calendar range migration to save these changes.</p>}
              {canRemove && calendar.deletionSupported === false && <p className="text-sm text-amber-900 sm:col-span-2">Apply the calendar removal migration to enable this action.</p>}
              {error && <p role="alert" className="text-sm text-red-700 sm:col-span-2">{error}</p>}
            </div>
            <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] px-5 py-3">
              {canRemove && <button type="button" className={button + (resetPublished ? ' text-emerald-800 hover:bg-emerald-50' : ' text-red-700 hover:bg-red-50')}
                disabled={busy || calendar.deletionSupported === false}
                onClick={() => { setError(''); setConfirmRemoval(true) }}>
                {resetPublished ? <RotateCcw size={15} aria-hidden="true" /> : <Trash2 size={15} aria-hidden="true" />}{removeLabel}
              </button>}
              <div className="ml-auto flex gap-2">
                <button type="button" className={secondary} disabled={busy} onClick={() => dialog.current.close()}>Cancel</button>
                <button type="submit" className={primary} disabled={busy || !canSave}>{busy ? 'Saving…' : draft.id ? 'Save changes' : 'Add entry'}</button>
              </div>
            </footer>
          </form>
        ))}
      </dialog>
    </div>
  )
}

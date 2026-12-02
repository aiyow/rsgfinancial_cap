import { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ChevronDown, Download, LoaderCircle, Mail, RotateCcw, TriangleAlert } from 'lucide-react'
import DashboardLayout, { EmptyRow, Panel } from '../../components/DashboardLayout'
import NoticeToast from '../../components/NoticeToast'
import UnpublishBatchModal from '../../components/UnpublishBatchModal'
import useAuth from '../../hooks/useAuth'
import { apiFile, apiRequest } from '../../services/api'

function emailSummaryMessage(summary) {
  if (!summary) return ''
  const parts = []
  if (summary.queued) parts.push(`${summary.queued} email${summary.queued === 1 ? '' : 's'} queued`)
  if (summary.sent) parts.push(`${summary.sent} email${summary.sent === 1 ? '' : 's'} sent`)
  if (summary.failed) parts.push(`${summary.failed} failed`)
  if (summary.skipped) parts.push(`${summary.skipped} SOA${summary.skipped === 1 ? '' : 's'} had no active email recipient`)
  return parts.length ? ` Email delivery: ${parts.join(', ')}.` : ''
}

function deliveryLabel(delivery) {
  if (!delivery) return 'Not sent'
  const sent = Number(delivery.sent || 0)
  const failed = Number(delivery.failed || 0)
  const pending = Number(delivery.pending || 0)
  if (failed) return `${sent} sent, ${failed} failed`
  if (pending) return `${pending} pending`
  if (sent) return `${sent} sent`
  return 'No active recipients'
}

function deliveryMatches(delivery, filter) {
  const sent = Number(delivery?.sent || 0)
  const failed = Number(delivery?.failed || 0)
  const pending = Number(delivery?.pending || 0)
  if (filter === 'SENT') return sent > 0
  if (filter === 'FAILED') return failed > 0
  if (filter === 'PENDING') return pending > 0
  if (filter === 'NO_RECIPIENTS') return sent + failed + pending === 0
  return true
}

const unitNumberCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const SOAS_PER_PAGE = 10
const peso = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' })
const dueDateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const batchColumns = [
  ['Select', 'w-14'], ['Unit', 'w-[5.5rem]'], ['Payer'], ['Due date', 'w-28'],
  ['Publish status', 'w-24'], ['Email delivery', 'w-[7.5rem]'], ['Total', 'w-[7.75rem]', 'text-right'],
  ['Actions', 'w-52', 'text-right'],
]
const cellClass = 'block min-w-0 @min-[55rem]:table-cell @min-[55rem]:px-2.5 @min-[55rem]:py-2.5'
const mobileLabel = 'mb-1 block text-xs font-semibold text-slate-500 @min-[55rem]:hidden'
const rowAction = 'inline-flex min-h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-xs font-bold transition disabled:opacity-50'

function formatDueDate(value) {
  const date = new Date(`${String(value ?? '').slice(0, 10)}T00:00:00Z`)
  return Number.isNaN(date.getTime()) ? '—' : dueDateFormat.format(date)
}

function BatchSoaTable({ bills, selectedIds, busy, onSelect, onUnpublish, onRetry, onResend }) {
  return (
    <div className="@container">
      <div className="@min-[55rem]:overflow-hidden @min-[55rem]:rounded-xl @min-[55rem]:border @min-[55rem]:border-[var(--border)]">
        <table role="table" aria-label="Statements of account" className="block w-full text-left text-sm @min-[55rem]:table @min-[55rem]:table-fixed">
          <colgroup className="hidden @min-[55rem]:table-column-group">
            {batchColumns.map(([label, width]) => <col key={label} className={width} />)}
          </colgroup>
          <thead role="rowgroup" className="sr-only bg-slate-50 text-xs text-slate-600 @min-[55rem]:not-sr-only">
            <tr role="row">{batchColumns.map(([label, , alignment]) => (
              <th key={label} scope="col" role="columnheader" className={`px-2.5 py-3 ${alignment ?? ''}`}>{label}</th>
            ))}</tr>
          </thead>
          <tbody role="rowgroup" className="grid gap-3 @min-[55rem]:table-row-group @min-[55rem]:divide-y @min-[55rem]:divide-[var(--border)]">
            {bills.map(bill => {
              const failed = Number(bill.emailDelivery?.failed || 0)
              const sent = Number(bill.emailDelivery?.sent || 0)
              const published = Boolean(bill.publishedAt)
              return (
                <tr key={bill.id} role="row" className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-x-3 gap-y-2 rounded-xl border border-[var(--border)] p-3 @min-[55rem]:table-row @min-[55rem]:border-0 @min-[55rem]:p-0 @min-[55rem]:hover:bg-slate-50">
                  <td role="cell" className={`${cellClass} col-start-2 row-start-1 justify-self-end @min-[55rem]:p-0 @min-[55rem]:text-center`}>
                    <label className="inline-grid size-11 cursor-pointer place-items-center rounded-lg hover:bg-emerald-50">
                      <input type="checkbox" className="size-5 cursor-pointer accent-emerald-700 disabled:cursor-not-allowed" checked={selectedIds.includes(bill.id)} disabled={busy} aria-label={`Select SOA for Unit ${bill.unitNumber}`} onChange={() => onSelect(bill.id)} />
                    </label>
                  </td>
                  <th role="rowheader" scope="row" className={`${cellClass} col-start-1 row-start-1 font-black [overflow-wrap:anywhere]`}>Unit {bill.unitNumber}</th>
                  <td role="cell" className={`${cellClass} col-span-2 row-start-2 [overflow-wrap:anywhere]`}>{bill.payerName || 'Unassigned'}</td>
                  <td role="cell" className={`${cellClass} col-start-1 row-start-3 whitespace-nowrap`}>
                    <span aria-hidden="true" className={mobileLabel}>Due date</span>
                    {formatDueDate(bill.dueDate)}
                  </td>
                  <td role="cell" className={`${cellClass} col-start-1 row-start-4 self-start @min-[55rem]:align-middle`}>
                    <span aria-hidden="true" className={mobileLabel}>Publish status</span>
                    <span className={`inline-block rounded-full px-2.5 py-1 text-xs font-bold leading-tight ${published ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>{published ? 'Published' : 'Hidden'}</span>
                  </td>
                  <td role="cell" className={`${cellClass} col-start-2 row-start-4 self-start @min-[55rem]:align-middle`}>
                    <span aria-hidden="true" className={mobileLabel}>Email delivery</span>
                    {published ? (
                      <span className={`inline-block rounded-lg px-2.5 py-1 text-xs font-bold leading-tight ${failed ? 'bg-rose-50 text-rose-700' : 'bg-sky-50 text-sky-700'}`}>{deliveryLabel(bill.emailDelivery)}</span>
                    ) : '—'}
                  </td>
                  <td role="cell" className={`${cellClass} col-start-2 row-start-3 text-right font-black tabular-nums [overflow-wrap:anywhere]`}>
                    <span aria-hidden="true" className={mobileLabel}>Total</span>
                    {bill.totalAmount == null || !Number.isFinite(Number(bill.totalAmount)) ? '—' : peso.format(bill.totalAmount)}
                  </td>
                  <td role="cell" className={`${cellClass} col-span-2 row-start-5 border-t border-[var(--border)] pt-2.5 @min-[55rem]:border-0`}>
                    <div className="flex flex-wrap items-center gap-1.5 @min-[55rem]:justify-end">
                      <Link className={`${rowAction} border-slate-300 bg-white text-slate-700 hover:bg-slate-50`} to={`/admin/soa/bills/${bill.id}`}>{published ? 'Open SOA' : 'Review / Publish'}</Link>
                      {published && <button type="button" disabled={busy} onClick={() => onUnpublish(bill)} className={`${rowAction} border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100`}>Unpublish</button>}
                      {published && failed > 0 && <button type="button" disabled={busy} onClick={() => onRetry(bill)} className={`${rowAction} border-rose-300 bg-rose-50 text-rose-700 hover:bg-rose-100`}><RotateCcw size={14} aria-hidden="true" />Retry email</button>}
                      {published && sent + failed > 0 && <button type="button" disabled={busy} onClick={() => onResend(bill)} className={`${rowAction} border-indigo-300 bg-indigo-50 text-indigo-800 hover:bg-indigo-100`}><Mail size={14} aria-hidden="true" />Resend SOA</button>}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function FilterPopover({ label, onSelect, onToggle, open, options, value }) {
  const selected = options.find((option) => option.value === value) || options[0]

  return (
    <div className="relative min-w-0">
      <p className="mb-1 text-xs font-bold text-slate-600">{label}</p>
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex h-[42px] w-full min-w-0 items-center justify-between gap-3 overflow-hidden rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-left text-sm text-slate-700 outline-none transition hover:border-[#2f8f5b]">
        <span className="min-w-0 truncate">{selected.label}</span>
        <ChevronDown size={17} className={`shrink-0 text-slate-500 transition ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open && (
        <div className="absolute inset-x-0 top-[calc(100%+8px)] z-30 max-h-60 overflow-y-auto rounded-xl border border-[#d7eadc] bg-white p-3 shadow-xl">
          <div className="grid gap-1">
            {options.map((option) => <button key={option.value} type="button" onClick={() => onSelect(option.value)} className={`rounded-lg px-2.5 py-2 text-left text-xs font-bold transition ${value === option.value ? 'bg-[#2f8f5b] text-white' : 'text-[#466653] hover:bg-[#effaf2] hover:text-[#2f8f5b]'}`}>{option.label}</button>)}
          </div>
        </div>
      )}
    </div>
  )
}

export default function AdminSoaBatchPage() {
  const { periodId } = useParams()
  const { token } = useAuth()
  const [bills, setBills] = useState([])
  const [selectedIds, setSelectedIds] = useState([])
  const [search, setSearch] = useState('')
  const [publishFilter, setPublishFilter] = useState('ALL')
  const [deliveryFilter, setDeliveryFilter] = useState('ALL')
  const [publishMenuOpen, setPublishMenuOpen] = useState(false)
  const [deliveryMenuOpen, setDeliveryMenuOpen] = useState(false)
  const [page, setPage] = useState(1)
  const [busy, setBusy] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [notice, setNotice] = useState({ error: '', message: '' })
  const [publishConfirmation, setPublishConfirmation] = useState(null)
  const [actionConfirmation, setActionConfirmation] = useState(null)
  const [unpublishConfirmation, setUnpublishConfirmation] = useState(null)

  const publishedCount = useMemo(() => bills.filter((bill) => bill.publishedAt).length, [bills])
  const unpublished = useMemo(() => bills.filter((bill) => !bill.publishedAt), [bills])
  const allPublished = bills.length > 0 && publishedCount === bills.length
  const selectedHiddenIds = useMemo(() => bills.filter(bill => !bill.publishedAt && selectedIds.includes(bill.id)).map(bill => bill.id), [bills, selectedIds])
  const selectedPublishedIds = useMemo(() => bills.filter(bill => bill.publishedAt && selectedIds.includes(bill.id)).map(bill => bill.id), [bills, selectedIds])
  const publishSelectedDisabled = busy || selectedHiddenIds.length === 0
  const filteredBills = useMemo(() => {
    const term = search.trim().toLowerCase()
    return bills
      .filter((bill) => (!term || `${bill.unitNumber} ${bill.payerName || ''}`.toLowerCase().includes(term))
        && (publishFilter === 'ALL' || (publishFilter === 'PUBLISHED' ? Boolean(bill.publishedAt) : !bill.publishedAt))
        && (deliveryFilter === 'ALL' || (bill.publishedAt && deliveryMatches(bill.emailDelivery, deliveryFilter))))
      .sort((left, right) => unitNumberCollator.compare(String(left.unitNumber), String(right.unitNumber)))
  }, [bills, deliveryFilter, publishFilter, search])
  const totalPages = Math.max(1, Math.ceil(filteredBills.length / SOAS_PER_PAGE))
  const currentPage = Math.min(page, totalPages)
  const firstBillIndex = (currentPage - 1) * SOAS_PER_PAGE
  const visibleBills = filteredBills.slice(firstBillIndex, firstBillIndex + SOAS_PER_PAGE)
  const lastBillIndex = Math.min(firstBillIndex + SOAS_PER_PAGE, filteredBills.length)
  const pageSelected = visibleBills.length > 0 && visibleBills.every(bill => selectedIds.includes(bill.id))

  useEffect(() => {
    let active = true
    async function load() {
      try {
        const data = await apiRequest(`/api/bills?billingPeriodId=${periodId}`, { token })
        if (!active) return
        setBills(data.bills)
        setSelectedIds((current) => current.filter((id) => data.bills.some((bill) => bill.id === id)))
      } catch (requestError) {
        if (active) setNotice({ error: requestError.message, message: '' })
      }
    }
    load()
    return () => { active = false }
  }, [periodId, token])

  async function downloadBatch() {
    if (downloading || !bills.length) return
    setDownloading(true)
    setNotice({ error: '', message: '' })
    try {
      const blob = await apiFile(`/api/billing-periods/${periodId}/soa-batch.pdf`, { token, cache: 'no-store' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `billing-batch-${periodId}.pdf`
      document.body.appendChild(link)
      link.click()
      link.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (error) {
      setNotice({ error: error.message, message: '' })
    } finally {
      setDownloading(false)
    }
  }

  function toggleSelection(billId) {
    if (busy) return
    setSelectedIds((current) => current.includes(billId) ? current.filter((id) => id !== billId) : [...current, billId])
  }

  function togglePageSelection() {
    if (busy) return
    const pageIds = new Set(visibleBills.map(bill => bill.id))
    setSelectedIds(current => pageSelected ? current.filter(id => !pageIds.has(id)) : [...new Set([...current, ...pageIds])])
  }

  async function publish(body, successMessage) {
    setBusy(true)
    setNotice({ error: '', message: '' })
    try {
      const data = await apiRequest(`/api/billing-periods/${periodId}/publish`, { method: 'POST', token, body })
      const refreshed = await apiRequest(`/api/bills?billingPeriodId=${periodId}`, { token })
      setBills(refreshed.bills)
      setSelectedIds([])
      const deliveryMessage = data.emailsSending
        ? ` ${data.emailQueuedCount} email${data.emailQueuedCount === 1 ? '' : 's'} are sending in the background.`
        : body.sendEmails === false
          ? ' Published without sending email.'
          : ''
      setNotice({ error: '', message: `${data.message || successMessage}${deliveryMessage}${emailSummaryMessage(data.emailSummary)}` })
    } catch (error) {
      setNotice({ error: error.message, message: '' })
    } finally {
      setBusy(false)
    }
  }

  function requestPublishAll() {
    setPublishConfirmation({
      body: {}, count: unpublished.length, title: 'Publish all remaining SOAs?',
      message: 'Each resident with an active email recipient will be notified and can view their Statement of Account.',
      successMessage: 'Published every unpublished SOA in this batch.',
    })
  }

  function requestPublishSelected() {
    if (busy || !selectedHiddenIds.length) return
    setPublishConfirmation({
      body: { billIds: selectedHiddenIds }, count: selectedHiddenIds.length, title: 'Publish selected SOAs?',
      message: 'Only the selected residents will receive and be able to view these Statements of Account.',
      successMessage: 'Published the selected SOAs.',
    })
  }

  async function confirmPublish(sendEmails) {
    if (!publishConfirmation) return
    const request = publishConfirmation
    setPublishConfirmation(null)
    await publish({ ...request.body, sendEmails }, request.successMessage)
  }

  async function retryEmail(bill) {
    setBusy(true)
    setNotice({ error: '', message: '' })
    try {
      const data = await apiRequest(`/api/billing-periods/${periodId}/bills/${bill.id}/email-deliveries/retry`, { method: 'POST', token })
      const refreshed = await apiRequest(`/api/bills?billingPeriodId=${periodId}`, { token })
      setBills(refreshed.bills)
      setNotice({ error: '', message: `${data.message}${emailSummaryMessage(data.emailSummary)}` })
    } catch (error) {
      setNotice({ error: error.message, message: '' })
    } finally {
      setBusy(false)
    }
  }

  function requestResendEmail(bill) {
    setActionConfirmation({ action: 'RESEND', bill })
  }

  async function resendEmail(bill) {
    setBusy(true)
    setNotice({ error: '', message: '' })
    try {
      const data = await apiRequest(`/api/billing-periods/${periodId}/bills/${bill.id}/email-deliveries/resend`, { method: 'POST', token })
      const refreshed = await apiRequest(`/api/bills?billingPeriodId=${periodId}`, { token })
      setBills(refreshed.bills)
      setNotice({ error: '', message: `${data.message}${emailSummaryMessage(data.emailSummary)}` })
    } catch (error) {
      setNotice({ error: error.message, message: '' })
    } finally {
      setBusy(false)
    }
  }

  function requestUnpublish(bill) {
    setActionConfirmation({ action: 'UNPUBLISH', bill })
  }

  async function unpublishBill(bill) {
    setBusy(true)
    setNotice({ error: '', message: '' })
    try {
      const data = await apiRequest(`/api/billing-periods/${periodId}/bills/${bill.id}/unpublish`, { method: 'POST', token })
      const refreshed = await apiRequest(`/api/bills?billingPeriodId=${periodId}`, { token })
      setBills(refreshed.bills)
      setNotice({ error: '', message: data.message })
    } catch (error) {
      setNotice({ error: error.message, message: '' })
    } finally {
      setBusy(false)
    }
  }

  async function unpublishBatch(currentPassword) {
    if (busy || !unpublishConfirmation) return
    const selected = unpublishConfirmation.mode === 'SELECTED'
    const billIds = selected ? unpublishConfirmation.billIds : bills.map(bill => bill.id)
    const affected = new Set(billIds)
    setBusy(true)
    setNotice({ error: '', message: '' })
    try {
      const data = await apiRequest(`/api/billing-periods/${periodId}/${selected ? 'unpublish-selected' : 'unpublish'}`, { method: 'POST', token, body: { currentPassword, ...(selected ? { billIds } : {}) } })
      setBills(current => current.map(bill => affected.has(bill.id) ? { ...bill, publishedAt: null, publishedBy: null, emailDelivery: null } : bill))
      setSelectedIds(current => current.filter(id => !affected.has(id)))
      if (!selected) {
        setPublishFilter('ALL')
        setDeliveryFilter('ALL')
        setPage(1)
      }
      setUnpublishConfirmation(null)
      setNotice({ error: '', message: data.message })
      try {
        const refreshed = await apiRequest(`/api/bills?billingPeriodId=${periodId}`, { token })
        setBills(refreshed.bills)
      } catch {
        setNotice({ error: 'The SOAs were unpublished, but the list could not refresh. Reload this page.', message: '' })
      }
    } finally { setBusy(false) }
  }

  async function confirmAction() {
    if (!actionConfirmation) return
    const confirmation = actionConfirmation
    setActionConfirmation(null)
    if (confirmation.action === 'UNPUBLISH') await unpublishBill(confirmation.bill)
    else await resendEmail(confirmation.bill)
  }

  return (
    <DashboardLayout title="Forwarded billing batch" description="Open any read-only Statement of Account in this batch.">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link to="/admin/soa" className="inline-flex min-h-11 items-center rounded-lg border border-slate-300 px-4 py-2 text-sm font-bold">Back to forwarded batches</Link>
        <button type="button" disabled={!bills.length || downloading} aria-busy={downloading} onClick={downloadBatch}
          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-bold !text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50">
          {downloading ? <LoaderCircle size={17} aria-hidden="true" className="motion-safe:animate-spin" /> : <Download size={17} aria-hidden="true" />}
          {downloading ? 'Preparing PDF…' : 'Download batch PDF'}
        </button>
      </div>
      <NoticeToast key={notice.error || notice.message || 'empty'} error={notice.error} message={notice.message} />
      <Panel title={`${bills.length} Statements of Account`} description={`${publishedCount} published to Residents | ${unpublished.length} still hidden`}>
        <div className="mb-5 flex flex-wrap gap-3">
          {allPublished && <button type="button" disabled={busy} onClick={() => setUnpublishConfirmation({ mode: 'ALL' })} className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-bold text-amber-900 transition hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50">Unpublish all</button>}
          <button disabled={busy || unpublished.length === 0} onClick={requestPublishAll} className="rounded-lg border border-[#75ba8e] bg-white px-4 py-2 text-sm font-bold text-[#237a4a] shadow-sm transition hover:border-[#237a4a] hover:bg-[#2f8f5b] hover:text-white hover:shadow-md focus:bg-[#2f8f5b] focus:text-white focus:outline-none focus:ring-2 focus:ring-[#2f8f5b] focus:ring-offset-2 active:scale-[0.98] disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-white disabled:text-slate-400 disabled:shadow-none">Publish all remaining</button>
          <button type="button" disabled={publishSelectedDisabled} aria-disabled={publishSelectedDisabled} title={publishSelectedDisabled ? 'Select at least one hidden SOA to publish.' : 'Publish the selected SOAs.'} onClick={requestPublishSelected} className={`rounded-lg border px-4 py-2 text-sm font-bold shadow-sm transition focus:outline-none focus:ring-2 focus:ring-[#2f8f5b] focus:ring-offset-2 ${publishSelectedDisabled ? 'cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400 shadow-none' : 'border-[#75ba8e] bg-white text-[#237a4a] hover:border-[#237a4a] hover:bg-[#2f8f5b] hover:text-white hover:shadow-md focus:bg-[#2f8f5b] focus:text-white active:scale-[0.98]'}`}>Publish selected{selectedHiddenIds.length ? ` (${selectedHiddenIds.length})` : ''}</button>
          <button type="button" disabled={busy || selectedPublishedIds.length === 0} title={selectedPublishedIds.length ? 'Unpublish the selected published SOAs.' : 'Select at least one published SOA to unpublish.'} onClick={() => setUnpublishConfirmation({ mode: 'SELECTED', billIds: [...selectedPublishedIds] })} className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-bold text-amber-900 transition hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50">Unpublish selected{selectedPublishedIds.length ? ` (${selectedPublishedIds.length})` : ''}</button>
        </div>
        <div className="mb-4 rounded-xl border border-slate-100 bg-slate-50 p-4"><p className="mb-3 text-sm font-black text-slate-800">Filter Statements of Account</p><div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_170px_180px]"><label className="text-xs font-bold text-slate-600">Search unit or payer<input value={search} onChange={(event) => { setSearch(event.target.value); setPage(1) }} placeholder="e.g. 401 or owner name" className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-normal" /></label><FilterPopover label="Publication" value={publishFilter} open={publishMenuOpen} onToggle={() => { setPublishMenuOpen((current) => !current); setDeliveryMenuOpen(false) }} onSelect={(value) => { setPublishFilter(value); setPage(1); setPublishMenuOpen(false) }} options={[{ value: 'ALL', label: 'All SOAs' }, { value: 'PUBLISHED', label: 'Published' }, { value: 'HIDDEN', label: 'Hidden' }]} /><FilterPopover label="Email delivery" value={deliveryFilter} open={deliveryMenuOpen} onToggle={() => { setDeliveryMenuOpen((current) => !current); setPublishMenuOpen(false) }} onSelect={(value) => { setDeliveryFilter(value); setPage(1); setDeliveryMenuOpen(false) }} options={[{ value: 'ALL', label: 'All statuses' }, { value: 'SENT', label: 'Sent' }, { value: 'FAILED', label: 'Failed' }, { value: 'PENDING', label: 'Pending' }, { value: 'NO_RECIPIENTS', label: 'No recipients' }]} /></div></div>
        {busy && <p role="status" className="mb-3 flex items-center gap-2 text-sm text-emerald-800"><LoaderCircle size={17} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />Updating statements of account. Selection will be available when this finishes.</p>}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-slate-500">Showing {filteredBills.length ? `${firstBillIndex + 1}-${lastBillIndex}` : 0} of {filteredBills.length} matching SOAs ({bills.length} total), sorted by unit number.</p>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={busy || visibleBills.length === 0} onClick={togglePageSelection} className="min-h-11 rounded-lg border border-emerald-200 bg-white px-3 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-50">{pageSelected ? 'Deselect page' : 'Select page'}</button>
            {selectedIds.length > 0 && <button type="button" disabled={busy} onClick={() => setSelectedIds([])} className="min-h-11 rounded-lg px-3 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50">Clear selection ({selectedIds.length})</button>}
          </div>
        </div>
        {visibleBills.length > 0 && <BatchSoaTable bills={visibleBills} selectedIds={selectedIds} busy={busy}
          onSelect={toggleSelection} onUnpublish={requestUnpublish} onRetry={retryEmail} onResend={requestResendEmail} />}
        {filteredBills.length > 0 && <div className="mt-4 flex flex-wrap items-center justify-between gap-3"><p className="text-sm text-slate-500">Page {currentPage} of {totalPages}</p><div className="flex gap-2"><button type="button" disabled={currentPage === 1} onClick={() => setPage((current) => Math.max(1, current - 1))} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold disabled:cursor-not-allowed disabled:opacity-50">Previous</button><button type="button" disabled={currentPage === totalPages} onClick={() => setPage((current) => Math.min(totalPages, current + 1))} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold disabled:cursor-not-allowed disabled:opacity-50">Next</button></div></div>}
        {bills.length === 0 && <EmptyRow message="No forwarded SOAs found for this batch." />}
        {bills.length > 0 && filteredBills.length === 0 && <EmptyRow message="No SOAs match the selected filters." />}
      </Panel>
      {unpublishConfirmation && <UnpublishBatchModal selected={unpublishConfirmation.mode === 'SELECTED'} count={unpublishConfirmation.mode === 'SELECTED' ? unpublishConfirmation.billIds.length : bills.length} unitNumbers={unpublishConfirmation.mode === 'SELECTED' ? bills.filter(bill => unpublishConfirmation.billIds.includes(bill.id)).map(bill => bill.unitNumber) : []} busy={busy} onCancel={() => setUnpublishConfirmation(null)} onConfirm={unpublishBatch} />}
      {publishConfirmation && <PublishConfirmationModal confirmation={publishConfirmation} busy={busy} onCancel={() => setPublishConfirmation(null)} onPublishOnly={() => confirmPublish(false)} onPublishAndSend={() => confirmPublish(true)} />}
      {actionConfirmation && <ActionConfirmationModal confirmation={actionConfirmation} busy={busy} onCancel={() => setActionConfirmation(null)} onConfirm={confirmAction} />}
    </DashboardLayout>
  )
}

function ActionConfirmationModal({ busy, confirmation, onCancel, onConfirm }) {
  const unpublishing = confirmation.action === 'UNPUBLISH'
  const unitNumber = confirmation.bill.unitNumber
  const title = unpublishing ? `Unpublish Unit ${unitNumber} SOA?` : `Resend Unit ${unitNumber} SOA?`
  const message = unpublishing
    ? 'The resident will no longer be able to open this Statement of Account. Any email already sent cannot be recalled, and you can publish the SOA again after making corrections.'
    : 'This sends the current Statement of Account again to all saved email recipients for this unit.'

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/45 p-4 backdrop-blur-[1px]" role="presentation" onMouseDown={busy ? undefined : onCancel}>
      <section role="dialog" aria-modal="true" aria-labelledby="action-confirmation-title" className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl sm:p-6" onMouseDown={(event) => event.stopPropagation()}>
        <div className={`grid size-11 place-items-center rounded-xl ${unpublishing ? 'bg-amber-100 text-amber-800' : 'bg-indigo-100 text-indigo-700'}`}><TriangleAlert size={22} /></div>
        <h2 id="action-confirmation-title" className="mt-4 text-xl font-black text-slate-900">{title}</h2>
        <p className="mt-2 text-sm leading-6 text-slate-600">{message}</p>
        <div className={`mt-4 rounded-lg border p-3 text-sm ${unpublishing ? 'border-amber-200 bg-amber-50 text-amber-950' : 'border-indigo-200 bg-indigo-50 text-indigo-950'}`}>{unpublishing ? 'This changes resident visibility immediately.' : 'This action may send another email notification.'}</div>
        <div className="mt-5 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end"><button type="button" disabled={busy} onClick={onCancel} className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-bold text-slate-700 disabled:opacity-50">Cancel</button><button type="button" disabled={busy} onClick={onConfirm} className={`rounded-lg px-4 py-2.5 text-sm font-bold text-white shadow-sm transition disabled:opacity-50 ${unpublishing ? 'bg-amber-600 hover:bg-amber-700' : 'bg-indigo-600 hover:bg-indigo-700'}`}>{busy ? (unpublishing ? 'Unpublishing...' : 'Sending...') : (unpublishing ? 'Unpublish SOA' : 'Resend SOA')}</button></div>
      </section>
    </div>
  )
}

function PublishConfirmationModal({ busy, confirmation, onCancel, onPublishOnly, onPublishAndSend }) {
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/35 p-4" role="presentation" onMouseDown={busy ? undefined : onCancel}>
      <section role="dialog" aria-modal="true" aria-labelledby="publish-confirmation-title" className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl sm:p-6" onMouseDown={(event) => event.stopPropagation()}>
        <h2 id="publish-confirmation-title" className="text-xl font-black text-slate-900">{confirmation.title}</h2>
        <p className="mt-2 text-sm text-slate-600">You are about to publish <strong>{confirmation.count}</strong> Statement{confirmation.count === 1 ? '' : 's'} of Account.</p>
        <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{confirmation.message}</p>
        <div className="mt-5 flex flex-wrap justify-end gap-3"><button type="button" disabled={busy} onClick={onCancel} className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-bold text-slate-700 disabled:opacity-50">Cancel</button><button type="button" disabled={busy} onClick={onPublishOnly} className="rounded-lg border border-[#75ba8e] bg-white px-4 py-2.5 text-sm font-bold text-[#237a4a] transition hover:bg-[#effaf2] disabled:opacity-50">{busy ? 'Publishing...' : 'Publish only'}</button><button type="button" disabled={busy} onClick={onPublishAndSend} className="rounded-lg bg-[#2f8f5b] px-4 py-2.5 text-sm font-bold text-white shadow-sm transition hover:bg-[#237a4a] disabled:opacity-50">{busy ? 'Publishing...' : 'Publish & send emails'}</button></div>
      </section>
    </div>
  )
}

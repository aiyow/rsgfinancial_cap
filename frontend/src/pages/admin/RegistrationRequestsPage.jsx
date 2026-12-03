import { useCallback, useEffect, useId, useRef, useState } from 'react'
import {
  ArrowLeft, ArrowRight, Building2, CircleAlert, CircleCheck, ClipboardList,
  Inbox, MailCheck, RefreshCw, Search, X,
} from 'lucide-react'
import DashboardLayout from '../../components/DashboardLayout'
import NoticeToast from '../../components/NoticeToast'
import RegistrationDropdown from '../../components/RegistrationDropdown'
import ResidentProof from '../../components/ResidentProof'
import useAuth from '../../hooks/useAuth'
import { apiRequest } from '../../services/api'

const endpoint = '/api/registration-requests'
const date = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'Asia/Manila' })
const button = 'inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-3.5 text-sm font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 disabled:cursor-not-allowed disabled:opacity-50'
const secondary = button + ' border border-[var(--border)] bg-white text-[var(--ink)] hover:bg-emerald-50'
const primary = button + ' bg-emerald-800 text-white hover:bg-emerald-900'
const input = 'mt-1.5 block min-h-11 w-full rounded-lg border border-[var(--border)] bg-white px-3 py-2 font-normal text-[var(--ink)] focus:border-emerald-600 focus:outline-2 focus:outline-emerald-600'
const columns = 'md:grid-cols-[minmax(0,1.6fr)_minmax(6rem,0.8fr)_minmax(6rem,0.75fr)_minmax(8rem,0.9fr)_5.75rem]'
const relationshipOptions = [
  { value: 'OWNER', label: 'Owner' },
  { value: 'TENANT', label: 'Tenant' },
]

function ApplicantIdentity({ request }) {
  const initials = request.fullName.trim().split(/\s+/).slice(0, 2).map(name => name[0]).join('').toUpperCase()
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-xl bg-emerald-100/80 text-xs font-black text-emerald-900">{initials}</span>
      <div className="min-w-0">
        <p className="break-words text-sm font-bold text-[var(--ink)]">{request.fullName}</p>
        <p className="mt-0.5 break-all text-xs leading-5 text-[var(--muted)]">{request.email}</p>
      </div>
    </div>
  )
}

function EmailStatus({ verified }) {
  const Icon = verified ? MailCheck : CircleAlert
  return (
    <span className={`inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${verified ? 'bg-emerald-50 text-emerald-900' : 'bg-amber-50 text-amber-900'}`}>
      <Icon size={14} className="shrink-0" aria-hidden="true" />
      {verified ? 'Email verified' : 'Email unverified'}
    </span>
  )
}

export default function RegistrationRequestsPage() {
  const { token } = useAuth()
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [status, setStatus] = useState(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [reviewError, setReviewError] = useState('')
  const [selectedId, setSelectedId] = useState(null)
  const [query, setQuery] = useState('')
  const scanning = data?.requests.some(item => item.proofScanStatus === 'PENDING')
  const queueHeading = useRef(null)
  const opener = useRef(null)

  const load = useCallback(async signal => {
    const [queue, directory] = await Promise.all([
      apiRequest(endpoint, { token, signal }),
      apiRequest('/api/units', { token, signal }),
    ])
    if (!signal?.aborted) setData({ requests: queue.requests, units: directory.units })
    return queue.requests
  }, [token])

  useEffect(() => {
    const controller = new AbortController()
    queueMicrotask(() => {
      if (controller.signal.aborted) return
      load(controller.signal)
        .catch(error => { if (!controller.signal.aborted) setError(error.message) })
        .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    })
    return () => controller.abort()
  }, [load])

  useEffect(() => {
    if (!scanning || loading || busy) return
    const controller = new AbortController()
    let checking = false
    const timer = setInterval(async () => {
      if (checking) return
      checking = true
      try {
        const { requests } = await apiRequest(endpoint, { token, signal: controller.signal })
        if (!controller.signal.aborted) setData(current => ({ ...current, requests }))
      } catch {
        // Refresh remains available if a background update fails.
      } finally {
        checking = false
      }
    }, 5000)
    return () => { clearInterval(timer); controller.abort() }
  }, [scanning, loading, busy, token])

  async function refresh() {
    setLoading(true)
    setError('')
    setStatus(null)
    try {
      await load()
    } catch (error) {
      setError(error.message)
    } finally {
      setLoading(false)
    }
  }

  function review(item, event) {
    opener.current = event.currentTarget
    setError('')
    setReviewError('')
    setSelectedId(item.id)
  }

  async function save(action, body) {
    if (busy || !selectedId) return
    setBusy(true)
    setReviewError('')
    setStatus(null)
    try {
      const result = await apiRequest(`${endpoint}/${selectedId}/${action}`, { method: 'POST', token, body })
      setData(current => ({ ...current, requests: current.requests.filter(item => item.id !== selectedId) }))
      setSelectedId(null)
      setStatus({ action, message: result.message, requestId: selectedId })
    } catch (error) {
      setReviewError(error.message)
      if (error.status === 409 || error.status === 404) {
        try {
          const requests = await load()
          if (!requests.some(item => item.id === selectedId)) {
            setSelectedId(null)
            setError(error.message)
          }
        } catch (refreshError) {
          setReviewError(`${error.message} ${refreshError.message}`)
        }
      }
    } finally {
      setBusy(false)
    }
  }

  const request = data?.requests.find(item => item.id === selectedId)
  const needle = query.trim().toLowerCase()
  const requests = data?.requests.filter(item => !needle || [
    item.fullName, item.email, item.requestedUnitNumber ? `Unit ${item.requestedUnitNumber}` : 'No unit requested',
  ].some(value => value.toLowerCase().includes(needle)))

  return (
    <DashboardLayout title="Registration Requests">
      {status?.action === 'reject' && <NoticeToast key={status.requestId} message={status.message} />}
      <div className="space-y-5">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3.5 sm:items-center">
            <span className="grid size-11 shrink-0 place-items-center rounded-xl border border-emerald-200/70 bg-emerald-100/60 text-emerald-800 sm:size-13" aria-hidden="true">
              <ClipboardList size={23} strokeWidth={1.8} />
            </span>
            <div>
              <h1 className="text-2xl font-black tracking-tight text-[var(--ink)] sm:text-3xl">Registration Requests</h1>
              <p className="mt-1 text-sm leading-5 text-[var(--muted)]">Review resident applications and confirm their unit assignments.</p>
            </div>
          </div>
          <button type="button" disabled={busy || loading} className={secondary + ' shrink-0 shadow-sm'} onClick={refresh}>
            <RefreshCw size={16} className={loading ? 'motion-safe:animate-spin' : ''} aria-hidden="true" />
            Refresh
          </button>
        </header>

        {status?.action === 'approve' && <p role="status" className="flex items-start gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-semibold text-emerald-900">
          <CircleCheck size={18} className="shrink-0" aria-hidden="true" />{status.message}
        </p>}
        {error && <p role="alert" className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <CircleAlert size={18} className="shrink-0" aria-hidden="true" />{error}
        </p>}

        <section aria-labelledby="pending-requests-title" aria-busy={loading} className="overflow-hidden rounded-2xl border border-[var(--border)] bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-4 py-4 sm:px-5">
            <div className="flex items-center gap-2.5">
              <h2 id="pending-requests-title" ref={queueHeading} tabIndex={-1} className="text-base font-black text-[var(--ink)] outline-none">Pending requests</h2>
              {data && <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-bold tabular-nums text-emerald-900" aria-label={`${data.requests.length} pending`}>{data.requests.length}</span>}
            </div>
            {(Boolean(data?.requests.length) || Boolean(query)) && (
              <label className="relative block w-full sm:max-w-66">
                <span className="sr-only">Search requests</span>
                <Search size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true" />
                <input type="search" value={query} onChange={event => setQuery(event.target.value)}
                  placeholder="Search name, email, or unit" className="min-h-10 w-full rounded-lg border border-[var(--border)] bg-white py-2 pr-3 pl-9 text-sm text-[var(--ink)] placeholder:text-slate-500 focus:border-emerald-600 focus:outline-2 focus:outline-emerald-600" />
              </label>
            )}
          </div>

          {!data && loading && <p role="status" className="px-4 py-10 text-center text-sm text-[var(--muted)]">Loading registration requests…</p>}
          {requests?.length > 0 && (
            <>
              <div aria-hidden="true" className={`hidden items-center gap-4 border-b border-[var(--border)] bg-[var(--app-bg)] px-5 py-2.5 text-xs font-bold text-[var(--muted)] md:grid ${columns}`}>
                <span>Applicant</span><span>Requested unit</span><span>Submitted</span><span>Email status</span>
              </div>
              <ul className="divide-y divide-[var(--border)]">
                {requests.map(item => (
                  <li key={item.id} className={`grid grid-cols-2 items-center gap-x-4 gap-y-3 px-4 py-4 transition-colors hover:bg-emerald-50/30 sm:px-5 ${columns}`}>
                    <div className="col-span-2 md:col-span-1"><ApplicantIdentity request={item} /></div>
                    <div>
                      <p className="mb-1 text-xs font-semibold text-[var(--muted)] md:sr-only">Requested unit</p>
                      <p className="flex items-center gap-1.5 text-sm font-semibold text-[var(--ink)]">
                        <Building2 size={15} className="shrink-0 text-emerald-700" aria-hidden="true" />
                        {item.requestedUnitNumber ? `Unit ${item.requestedUnitNumber}` : 'No unit requested'}
                      </p>
                    </div>
                    <div>
                      <p className="mb-1 text-xs font-semibold text-[var(--muted)] md:sr-only">Submitted</p>
                      <time dateTime={item.submittedAt} className="text-sm text-[var(--muted)]">{date.format(new Date(item.submittedAt))}</time>
                    </div>
                    <div><EmailStatus verified={item.emailVerified} /></div>
                    <button type="button" disabled={busy || loading} onClick={event => review(item, event)}
                      aria-label={`Review ${item.fullName}`} className={primary + ' w-fit justify-self-end'}>
                      Review <ArrowRight size={15} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {data && requests.length === 0 && (
            <div className="flex flex-col items-center px-4 py-10 text-center sm:py-12">
              <span className="grid size-12 place-items-center rounded-2xl bg-emerald-50 text-emerald-800" aria-hidden="true">
                {data.requests.length && needle ? <Search size={22} /> : <Inbox size={22} />}
              </span>
              <p className="mt-3 text-sm font-bold text-[var(--ink)]">{data.requests.length && needle ? 'No matching requests' : 'No pending registration requests'}</p>
              {Boolean(data.requests.length && needle) && <button type="button" className={secondary + ' mt-3'} onClick={() => setQuery('')}>Clear search</button>}
            </div>
          )}
        </section>

        {request && <RegistrationReview key={request.id} request={request} units={data.units} token={token} busy={busy} error={reviewError}
          onSave={save} onDismiss={() => setSelectedId(null)} onSwitch={() => setReviewError('')}
          opener={opener} fallbackFocus={queueHeading} />}
      </div>
    </DashboardLayout>
  )
}

function RegistrationReview({ request, units, token, busy, error, onSave, onDismiss, onSwitch, opener, fallbackFocus }) {
  const dialog = useRef(null)
  const title = useRef(null)
  const unitFieldId = useId()
  const relationshipFieldId = useId()
  const [rejecting, setRejecting] = useState(false)
  const [unitId, setUnitId] = useState(String(request.requestedUnitId ?? ''))
  const [relationship, setRelationship] = useState('')
  const [proofReviewed, setProofReviewed] = useState(false)
  const proofBlocked = request.proofScanStatus === 'PENDING' || request.proofScanStatus === 'FAILED'
  const [missingField, setMissingField] = useState('')
  const unitOptions = units.map(unit => ({
    value: String(unit.id), label: `Unit ${unit.unitNumber}`, searchText: String(unit.unitNumber),
  }))

  useEffect(() => {
    const element = dialog.current
    const previousFocus = opener.current
    const fallback = fallbackFocus.current
    element.showModal()
    return () => {
      element.close()
      if (previousFocus?.isConnected) previousFocus.focus()
      else fallback?.focus()
    }
  }, [opener, fallbackFocus])

  useEffect(() => { title.current?.focus() }, [rejecting])

  function changeDecision(next) {
    onSwitch()
    setMissingField('')
    setRejecting(next)
  }

  function submit(event, action) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    if (action === 'reject') {
      void onSave(action, { reason: form.get('reason').trim() })
      return
    }

    const missing = !unitOptions.some(option => option.value === unitId) ? 'unit' : !relationship ? 'relationship' : ''
    setMissingField(missing)
    if (missing) {
      document.getElementById(missing === 'unit' ? unitFieldId : relationshipFieldId)?.focus()
      return
    }
    void onSave(action, {
      unitId: Number(unitId), relationshipType: relationship,
      ...(request.proofType && { proofReviewed }),
    })
  }

  return (
    <dialog ref={dialog} aria-labelledby="registration-review-title"
      onCancel={event => { event.preventDefault(); if (!busy) onDismiss() }}
      className="fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-xl overflow-y-auto overscroll-contain rounded-2xl border border-[var(--border)] bg-white text-[var(--ink)] shadow-2xl backdrop:bg-emerald-950/45">
      <div className="flex items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--app-bg)] px-4 py-4 sm:px-6">
        <h2 ref={title} id="registration-review-title" tabIndex={-1} className="text-xl font-black tracking-tight outline-none">
          {rejecting ? 'Reject registration' : 'Review registration'}
        </h2>
        <button type="button" onClick={onDismiss} disabled={busy} aria-label="Close review"
          className="grid size-10 shrink-0 place-items-center rounded-full text-red-700 transition-colors enabled:hover:bg-black/5 enabled:hover:text-red-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-700 disabled:cursor-not-allowed disabled:opacity-50">
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      <div className="space-y-5 px-4 py-5 sm:px-6">
        <div className="space-y-3 rounded-xl border border-[var(--border)] bg-white p-3.5">
          <ApplicantIdentity request={request} />
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-[var(--muted)]">
            <span className="inline-flex items-center gap-1.5 font-semibold">
              <Building2 size={15} aria-hidden="true" />
              {request.requestedUnitNumber ? `Requested Unit ${request.requestedUnitNumber}` : 'No unit requested'}
            </span>
            <EmailStatus verified={request.emailVerified} />
          </div>
        </div>

        <section aria-label="Verification proof" className="rounded-xl border border-[var(--border)] bg-[var(--app-bg)] p-3.5">
          {request.proofScanStatus === 'PENDING' ? <p role="status" className="flex items-center gap-2 text-sm text-amber-900">
            <RefreshCw size={15} aria-hidden="true" className="motion-safe:animate-spin" /> Preparing uploaded proof
          </p> : request.proofScanStatus === 'FAILED' ? <p role="alert" className="text-sm text-red-800">
            The file failed verification. Reject the request so the resident can reapply.
          </p> : <ResidentProof requestId={request.id} proofType={request.proofType} mimeType={request.proofMimeType}
            token={token} ocrAvailable={request.proofOcrAvailable} />}
        </section>

        {error && <p role="alert" className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-800">
          <CircleAlert size={17} className="shrink-0" aria-hidden="true" />{error}
        </p>}

        <form hidden={rejecting} onSubmit={event => submit(event, 'approve')}>
          <h3 className="font-black">Unit assignment</h3>
          <p className="mt-1 text-sm leading-5 text-[var(--muted)]">Check the assignment details against the condo’s records.</p>
          {(!request.emailVerified || !request.isActive) && <div className="mt-3 space-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-950">
            {!request.emailVerified && <p>This applicant must verify their email before approval.</p>}
            {!request.isActive && <p>This account is inactive. Contact User Management to resolve it.</p>}
          </div>}
          <fieldset disabled={busy} className="mt-4 grid min-w-0 items-start gap-3 sm:grid-cols-2">
            <RegistrationDropdown id={unitFieldId} label="Approved unit" placeholder="Choose a unit"
              options={unitOptions} value={unitId} disabled={busy} invalid={missingField === 'unit'}
              onChange={value => { setUnitId(value); if (missingField === 'unit') setMissingField('') }} />
            <RegistrationDropdown id={relationshipFieldId} label="Relationship" placeholder="Choose a relationship"
              options={relationshipOptions} value={relationship} disabled={busy} invalid={missingField === 'relationship'}
              onChange={value => { setRelationship(value); if (missingField === 'relationship') setMissingField('') }} />
          </fieldset>
          {missingField && <p role="alert" className="mt-2 text-sm text-red-800">
            {missingField === 'unit' ? 'Choose the approved unit.' : 'Choose Owner or Tenant.'}
          </p>}
          {request.proofType && !proofBlocked && <label className="mt-4 flex items-start gap-2.5 text-sm leading-5">
            <input type="checkbox" required disabled={busy} checked={proofReviewed}
              onChange={event => setProofReviewed(event.target.checked)} className="mt-0.5 size-4 shrink-0 accent-emerald-800" />
            <span>I reviewed the proof and confirmed the applicant’s identity and unit connection against condo records.</span>
          </label>}
          <div className="mt-5 flex flex-wrap items-center justify-between gap-2.5 border-t border-[var(--border)] pt-4">
            <button type="button" disabled={busy} onClick={() => changeDecision(true)}
              className={button + ' border border-red-300 bg-red-50 text-red-800 hover:border-red-400 hover:bg-red-100 focus-visible:outline-red-700'}>
              Reject
            </button>
            <button disabled={busy || proofBlocked || !request.emailVerified || !request.isActive || (request.proofType && !proofReviewed)} className={primary}>
              <CircleCheck size={17} aria-hidden="true" />{busy ? 'Approving…' : 'Approve and assign'}
            </button>
          </div>
        </form>

        {rejecting && <form onSubmit={event => submit(event, 'reject')}>
          <p className="mb-3 text-sm leading-5 text-[var(--muted)]">This deletes the pending account and uploaded proof. The rejection reason stays in the Activity Log. The applicant can register again with the same email.</p>
          <label className="block text-sm font-semibold">Internal rejection reason
            <textarea name="reason" required maxLength={500} disabled={busy} className={input + ' resize-y'} rows={4} />
          </label>
          <div className="mt-5 flex flex-wrap items-center justify-between gap-2.5 border-t border-[var(--border)] pt-4">
            <button type="button" disabled={busy} onClick={() => changeDecision(false)} className={secondary}>
              <ArrowLeft size={16} aria-hidden="true" /> Back to review
            </button>
            <button disabled={busy} className={button + ' bg-red-800 text-white hover:bg-red-900'}>
              {busy ? 'Rejecting…' : 'Confirm rejection'}
            </button>
          </div>
        </form>}
      </div>
    </dialog>
  )
}

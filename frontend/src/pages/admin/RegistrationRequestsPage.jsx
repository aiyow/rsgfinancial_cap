import { useCallback, useEffect, useState } from 'react'
import DashboardLayout from '../../components/DashboardLayout'
import { useAuth } from '../../context/AuthContext'
import { apiRequest } from '../../services/api'

const endpoint = '/api/registration-requests'
const input = 'mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900'
const button = 'min-h-10 rounded-lg px-4 text-sm font-bold disabled:opacity-50'
const date = new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'Asia/Manila' })

export default function RegistrationRequestsPage() {
  const { token } = useAuth()
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState(null)

  const load = useCallback(async signal => {
    const [queue, directory] = await Promise.all([
      apiRequest(endpoint, { token, signal }),
      apiRequest('/api/units', { token, signal }),
    ])
    setData({ requests: queue.requests, units: directory.units })
  }, [token])

  useEffect(() => {
    const controller = new AbortController()
    load(controller.signal).catch(error => { if (!controller.signal.aborted) setError(error.message) })
    return () => controller.abort()
  }, [load])

  async function save(event, action) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    setStatus('')
    const form = new FormData(event.currentTarget)
    const body = action === 'approve'
      ? { unitId: Number(form.get('unitId')), relationshipType: form.get('relationshipType'), effectiveDate: form.get('effectiveDate') }
      : { reason: form.get('reason').trim() }
    try {
      const result = await apiRequest(`${endpoint}/${selected.id}/${action}`, { method: 'POST', token, body })
      setData(current => ({ ...current, requests: current.requests.filter(request => request.id !== selected.id) }))
      setSelected(null)
      setStatus(result.message)
    } catch (error) {
      setError(error.message)
      if (error.status === 409 || error.status === 404) {
        await load().catch(refreshError => setError(`${error.message} ${refreshError.message}`))
      }
    } finally {
      setBusy(false)
    }
  }

  const request = data?.requests.find(item => item.id === selected?.id)
  return (
    <DashboardLayout title="Registration Requests" description="Review pending resident applications and confirm their unit assignments.">
      <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-xl font-bold text-slate-900">Pending registration requests</h1>
          <button type="button" disabled={busy} className={`${button} bg-slate-100`} onClick={() => { setError(''); void load().catch(error => setError(error.message)) }}>Refresh</button>
        </div>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        {status && <p role="status" className="text-sm text-emerald-800">{status}</p>}
        {!data && !error && <p role="status">Loading registration requests…</p>}
        {data?.requests.length === 0 && <p className="text-sm text-slate-600">No pending registration requests.</p>}
        <ul className="divide-y divide-slate-200">
          {data?.requests.map(item => (
            <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0 text-sm">
                <p className="font-bold">{item.fullName}</p>
                <p className="break-all">{item.email} · {item.emailVerified ? 'Email verified' : 'Email unverified'}</p>
                <p className="text-slate-600">{item.requestedUnitNumber ? `Requested Unit ${item.requestedUnitNumber}` : 'No unit requested'} · {date.format(new Date(item.submittedAt))}</p>
              </div>
              <button type="button" disabled={busy} className={`${button} bg-emerald-800 text-white`} onClick={() => { setError(''); setSelected({ id: item.id, action: 'approve' }) }}>Review</button>
            </li>
          ))}
        </ul>
        {request && (
          <section key={request.id} aria-labelledby="registration-review-title" className="max-w-xl space-y-4 rounded-lg border border-slate-200 bg-slate-50 p-4">
            <h2 id="registration-review-title" className="font-bold">Review {request.fullName}</h2>
            {selected.action === 'approve' ? (
              <form onSubmit={event => save(event, 'approve')} className="space-y-4">
                <p className="text-sm text-slate-700">Confirm the unit, relationship, and effective date against the condo’s records.</p>
                {!request.emailVerified && <p className="text-sm text-amber-800">This applicant must verify their email before approval.</p>}
                {!request.isActive && <p className="text-sm text-amber-800">This account is inactive. Contact User Management to resolve it.</p>}
                <label className="block text-sm font-semibold">Approved unit
                  <select name="unitId" required defaultValue={request.requestedUnitId || ''} className={input}>
                    <option value="">Choose a unit</option>
                    {data.units.map(unit => <option key={unit.id} value={unit.id}>{unit.unitNumber}</option>)}
                  </select>
                </label>
                <label className="block text-sm font-semibold">Relationship
                  <select name="relationshipType" required defaultValue="" className={input}>
                    <option value="">Choose a relationship</option><option value="OWNER">Owner</option><option value="TENANT">Tenant</option>
                  </select>
                </label>
                <label className="block text-sm font-semibold">Effective date<input name="effectiveDate" type="date" required className={input} /></label>
                <div className="flex flex-wrap gap-2">
                  <button disabled={busy || !request.emailVerified || !request.isActive} className={`${button} bg-emerald-800 text-white`}>Approve and assign</button>
                  <button type="button" disabled={busy} onClick={() => setSelected({ id: request.id, action: 'reject' })} className={`${button} bg-red-50 text-red-800`}>Reject request</button>
                  <button type="button" disabled={busy} onClick={() => setSelected(null)} className={`${button} bg-white`}>Cancel</button>
                </div>
              </form>
            ) : (
              <form onSubmit={event => save(event, 'reject')} className="space-y-4">
                <label className="block text-sm font-semibold">Internal rejection reason<textarea name="reason" required maxLength={500} className={input} rows={3} /></label>
                <button disabled={busy} className={`${button} bg-red-800 text-white`}>Confirm rejection</button>
                <button type="button" disabled={busy} onClick={() => setSelected({ id: request.id, action: 'approve' })} className={`${button} ml-2 bg-white`}>Back</button>
              </form>
            )}
          </section>
        )}
      </section>
    </DashboardLayout>
  )
}

import { useCallback, useEffect, useState } from 'react'
import { apiRequest } from '../services/api'
import { formatLabel } from '../utils/formatText'

const api = '/api/registration-links'
const input = 'mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm'
const button = 'min-h-10 rounded-lg border border-slate-300 px-3 text-sm font-bold disabled:opacity-50'
const expiration = new Intl.DateTimeFormat('en-PH', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Manila',
})

export default function UnitRegistrationLinks({ unitId, token }) {
  const [invitations, setInvitations] = useState(null)
  const [formOpen, setFormOpen] = useState(false)
  const [issued, setIssued] = useState(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async signal => {
    const result = await apiRequest(`${api}/units/${unitId}`, { token, signal })
    setInvitations(result.invitations)
    setIssued(current => result.invitations.some(item => item.id === current?.id && item.status === 'AVAILABLE') ? current : null)
  }, [token, unitId])

  useEffect(() => {
    const controller = new AbortController()
    load(controller.signal).catch(error => { if (!controller.signal.aborted) setError(error.message) })
    return () => controller.abort()
  }, [load])

  async function generate(event) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const { invitation, link } = await apiRequest(`${api}/units/${unitId}`, {
        method: 'POST', token,
        body: { relationshipType: data.get('relationshipType'), effectiveDate: data.get('effectiveDate') },
      })
      setInvitations(current => [invitation, ...current])
      setIssued({ id: invitation.id, link })
      setFormOpen(false)
    } catch (error) {
      setError(error.message)
    } finally {
      setBusy(false)
    }
  }

  async function revoke(id) {
    if (busy) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const { invitation } = await apiRequest(`${api}/${id}/revoke`, { method: 'POST', token })
      setInvitations(current => current.map(item => item.id === id ? invitation : item))
      setIssued(current => current?.id === id ? null : current)
      setMessage('Registration link revoked.')
    } catch (error) {
      setError(error.message)
      if (error.status === 409) await load().catch(() => {})
    } finally {
      setBusy(false)
    }
  }

  async function copy() {
    setError('')
    setMessage('')
    try {
      await navigator.clipboard.writeText(issued.link)
      setMessage('Registration link copied.')
    } catch {
      setMessage('Select the link and copy it manually.')
    }
  }

  return (
    <section aria-label="Unit registration links" className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-bold">Registration links</h3>
        <button type="button" disabled={busy || !invitations} className={button} onClick={() => setFormOpen(open => !open)}>
          {formOpen ? 'Cancel' : 'Generate Registration Link'}
        </button>
      </div>
      {(formOpen || issued) && <p className="text-sm text-slate-700">The first person with this link who verifies a new email can register for this unit. Share it privately.</p>}
      {formOpen && (
        <form onSubmit={generate} className="grid gap-3 rounded-lg bg-slate-50 p-3 sm:grid-cols-2">
          <label className="text-sm font-semibold">Relationship
            <select required name="relationshipType" defaultValue="" className={input}>
              <option value="">Choose a relationship</option><option value="OWNER">Owner</option><option value="TENANT">Tenant</option>
            </select>
          </label>
          <label className="text-sm font-semibold">Effective start date<input required name="effectiveDate" type="date" className={input} /></label>
          <div className="sm:col-span-2">
            <button disabled={busy} className={`${button} border-emerald-800 bg-emerald-800 text-white`}>
              {busy ? 'Generating…' : 'Generate link'}
            </button>
          </div>
        </form>
      )}
      {issued && (
        <div className="space-y-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3">
          <label className="block text-sm font-semibold">One-time registration link
            <input value={issued.link} readOnly onFocus={event => event.target.select()} className={input} />
          </label>
          <button type="button" className={button} onClick={copy}>Copy Link</button>
        </div>
      )}
      {message && <p role="status" className="text-sm text-emerald-800">{message}</p>}
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
      {!invitations && (
        error ? <button type="button" className={button} onClick={() => {
          setError('')
          load().catch(error => setError(error.message))
        }}>Retry loading links</button> : <p role="status" className="text-sm">Loading registration links…</p>
      )}
      {invitations?.length === 0 && <p className="text-sm text-slate-600">No registration links for this unit.</p>}
      {invitations?.length > 0 && <ul className="divide-y divide-slate-200">
        {invitations.map(invitation => (
          <li key={invitation.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <div>
              <p className="font-semibold">{formatLabel(invitation.status)} · {formatLabel(invitation.relationshipType)}</p>
              <p className="text-slate-600">Starts {invitation.effectiveDate} · Expires {expiration.format(new Date(invitation.expiresAt))}</p>
            </div>
            {invitation.status === 'AVAILABLE' && (
              <button type="button" disabled={busy} className={`${button} text-red-800`} onClick={() => revoke(invitation.id)}>Revoke</button>
            )}
          </li>
        ))}
      </ul>}
    </section>
  )
}

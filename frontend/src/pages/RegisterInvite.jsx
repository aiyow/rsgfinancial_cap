import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import BrandMark from '../components/BrandMark'
import { apiRequest } from '../services/api'
import Register from './Register'

const tokenPattern = /^[A-Za-z0-9_-]{43}$/

export default function RegisterInvite() {
  const { hash } = useLocation()
  const token = new URLSearchParams(hash.slice(1)).get('token') || ''
  return <InvitationSignup key={token} token={token} />
}

function InvitationSignup({ token }) {
  const [invitation, setInvitation] = useState(null)
  const [error, setError] = useState(null)
  const [attempt, setAttempt] = useState(0)
  const validToken = tokenPattern.test(token)

  useEffect(() => {
    if (!validToken) return
    const controller = new AbortController()
    apiRequest('/api/registration-links/preview', {
      method: 'POST', body: { invitationToken: token }, signal: controller.signal,
    }).then(result => {
      if (!controller.signal.aborted) setInvitation(result.invitation)
    }).catch(error => {
      if (!controller.signal.aborted) setError(error)
    })
    return () => controller.abort()
  }, [token, validToken, attempt])

  if (invitation) return <Register invitation={{ ...invitation, token }} />

  return (
    <main className="auth-green-shell grid min-h-screen place-items-center px-5 py-8">
      <section className="auth-form-card w-full max-w-lg space-y-4 rounded-2xl border border-white/70 bg-white p-6 shadow-xl sm:p-9">
        <BrandMark size="lg" />
        <h1 className="text-2xl font-bold text-slate-900">Unit registration</h1>
        {!validToken ? <p role="alert" className="text-sm text-red-800">Open the full registration link from the condo office.</p>
          : error ? <p role="alert" className="text-sm text-red-800">{error.message}</p>
            : <p role="status" className="text-sm text-slate-600">Checking your registration link…</p>}
        {error && error.status !== 410 && <button type="button" className="block text-sm font-bold text-emerald-800 underline"
          onClick={() => { setError(null); setAttempt(value => value + 1) }}>Try again</button>}
        <Link to="/login" className="inline-block text-sm font-bold text-emerald-800 underline">Go to sign in</Link>
      </section>
    </main>
  )
}

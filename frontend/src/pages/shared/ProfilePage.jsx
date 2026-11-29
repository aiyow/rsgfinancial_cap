import { useState } from 'react'
import { KeyRound, Pencil } from 'lucide-react'
import { Link } from 'react-router-dom'
import DashboardLayout, { Panel } from '../../components/DashboardLayout'
import useAuth from '../../hooks/useAuth'
import { apiRequest } from '../../services/api'
import PasswordField from '../../components/PasswordInput'
import { passwordError } from '../../utils/passwordPolicy'

const roleLabel = (role) => ({ SUPER_ADMIN: 'Super Admin', ADMIN: 'Admin', COLLECTOR: 'Billing Associate', RESIDENT: 'Resident' }[role] || role)

export default function ProfilePage() {
  const { user, token, replaceToken, offline } = useAuth()
  const isResident = user.role === 'RESIDENT'
  const [form, setForm] = useState({ currentPassword: '', newPassword: '', confirmation: '' })
  const [notice, setNotice] = useState({ error: '', message: '' })
  const [submitting, setSubmitting] = useState(false)

  function updateField(field, value) {
    setForm((current) => ({ ...current, [field]: value }))
  }

  async function changePassword(event) {
    event.preventDefault()
    setNotice({ error: '', message: '' })

    const validationError = passwordError(form.newPassword, form.confirmation)
    if (validationError) {
      setNotice({ error: validationError, message: '' })
      return
    }

    setSubmitting(true)
    try {
      const result = await apiRequest('/api/auth/change-password', {
        method: 'POST',
        token,
        body: { currentPassword: form.currentPassword, newPassword: form.newPassword },
      })
      replaceToken(result.token)
      setForm({ currentPassword: '', newPassword: '', confirmation: '' })
      setNotice({ error: '', message: result.message })
    } catch (error) {
      setNotice({ error: error.message, message: '' })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <DashboardLayout title="Profile" description={isResident ? 'View your account information and manage your password.' : 'View your account information and role access.'}>
      <div className={`grid gap-6 ${isResident ? 'max-w-3xl' : 'lg:grid-cols-[1.2fr_0.8fr]'}`}>
        <Panel title="Account information" description="Your current The ResiDens account details.">
          <dl className="divide-y divide-[var(--border)]">
            <div className="flex items-center justify-between gap-4 py-3">
              <dt className="text-sm text-[var(--muted)]">Full name</dt>
              <dd className="text-right text-sm font-semibold text-[var(--ink)]">{user.fullName}</dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-3">
              <dt className="text-sm text-[var(--muted)]">Email address</dt>
              <dd className="text-right text-sm font-semibold text-[var(--ink)]">{user.email}</dd>
            </div>
            <div className="flex items-center justify-between gap-4 py-3">
              <dt className="text-sm text-[var(--muted)]">Role</dt>
              <dd className="rounded-full bg-[var(--active-bg)] px-2.5 py-1 text-xs font-bold text-[var(--primary)]">{roleLabel(user.role)}</dd>
            </div>
          </dl>
          {!isResident && <div className="mt-4 flex justify-end border-t border-[var(--border)] pt-4"><Link to="/settings#account-profile" className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[var(--primary)] px-4 py-2.5 text-sm font-bold text-white transition hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700"><Pencil size={16} aria-hidden="true" />Edit profile</Link></div>}
        </Panel>

        {!isResident && <Panel title="Access summary" description="Your available workspace is based on your assigned role.">
          <div className="rounded-lg bg-[var(--app-bg)] p-4 text-sm leading-6 text-[var(--sidebar-ink)]">
            You are signed in to the <span className="font-bold">{roleLabel(user.role).toLowerCase()}</span> workspace. Use the sidebar to view the pages available to your account.
          </div>
        </Panel>}
      </div>

      {isResident && (
        <div className="mt-6 max-w-3xl">
          <Panel title="Password" description="Change your password without changing your account details.">
            <form onSubmit={changePassword} className="space-y-4">
              {notice.error && <p role="alert" className="rounded-lg border border-red-100 bg-red-50 p-3 text-sm text-red-700">{notice.error}</p>}
              {notice.message && <p role="status" className="rounded-lg border border-emerald-100 bg-emerald-50 p-3 text-sm text-emerald-800">{notice.message}</p>}
              <PasswordField label="Current password" value={form.currentPassword} onChange={(event) => updateField('currentPassword', event.target.value)} current />
              <PasswordField label="New password" value={form.newPassword} onChange={(event) => updateField('newPassword', event.target.value)} />
              <PasswordField confirmationFor={form.newPassword} label="Confirm new password" value={form.confirmation} onChange={(event) => updateField('confirmation', event.target.value)} />
              <div className="flex justify-end"><button disabled={submitting || offline} className="inline-flex items-center gap-2 rounded-lg bg-[var(--primary)] px-4 py-2.5 text-sm font-bold text-white transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-60"><KeyRound size={17} />{submitting ? 'Changing password...' : 'Change password'}</button></div>
            </form>
          </Panel>
        </div>
      )}
    </DashboardLayout>
  )
}

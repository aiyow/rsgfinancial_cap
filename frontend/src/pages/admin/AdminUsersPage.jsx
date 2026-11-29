import { useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronDown, Plus, Search, X } from 'lucide-react'
import DashboardLayout, { EmptyRow } from '../../components/DashboardLayout'
import NoticeToast from '../../components/NoticeToast'
import useAuth from '../../hooks/useAuth'
import { apiRequest } from '../../services/api'
import PasswordField from '../../components/PasswordInput'
import AccountActionModal from '../../components/AccountActionModal'
import { passwordError } from '../../utils/passwordPolicy'

const blankUser = { firstName: '', middleInitial: '', lastName: '', email: '', password: '', confirmPassword: '', role: 'RESIDENT' }
const inputClass = 'mt-1.5 w-full rounded-lg border border-[var(--border)] bg-white px-3 py-2 text-sm text-[var(--ink)] outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--active-bg)]'
const actionClass = 'rounded-md border border-[var(--border)] bg-white px-2.5 py-1.5 text-xs font-bold text-[var(--ink)] transition hover:border-[var(--primary)] hover:bg-[var(--app-bg)]'

function splitName(fullName = '') {
  const parts = fullName.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return { firstName: '', middleInitial: '', lastName: '' }
  if (parts.length === 1) return { firstName: parts[0], middleInitial: '', lastName: '' }
  return { firstName: parts[0], middleInitial: parts.slice(1, -1).join(' '), lastName: parts.at(-1) }
}

function fullName({ firstName, middleInitial, lastName }) {
  return [firstName, middleInitial, lastName].map((value) => value.trim()).filter(Boolean).join(' ')
}

function roleLabel(role) {
  return { SUPER_ADMIN: 'Super Admin', ADMIN: 'Admin', COLLECTOR: 'Billing Associate', RESIDENT: 'Resident' }[role] || role
}

function Field({ label, children }) {
  return <label className="block text-xs font-bold text-[var(--muted)]">{label}{children}</label>
}

export default function AdminUsersPage() {
  const { token, user: currentUser } = useAuth()
  const [users, setUsers] = useState([])
  const [form, setForm] = useState(blankUser)
  const [editingId, setEditingId] = useState(null)
  const [modalOpen, setModalOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [roleFilter, setRoleFilter] = useState('ALL')
  const [statusFilter, setStatusFilter] = useState('ALL')
  const [roleMenuOpen, setRoleMenuOpen] = useState(false)
  const [statusMenuOpen, setStatusMenuOpen] = useState(false)
  const [deactivateTarget, setDeactivateTarget] = useState(null)
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [notice, setNotice] = useState({ error: '', message: '' })
  const editingSelf = Number(editingId) === Number(currentUser.id)

  const loadUsers = useCallback(async () => {
    const data = await apiRequest('/api/users', { token })
    setUsers(data.users)
  }, [token])

  useEffect(() => {
    let active = true
    apiRequest('/api/users', { token })
      .then((data) => { if (active) setUsers(data.users) })
      .catch((error) => { if (active) setNotice({ error: error.message, message: '' }) })
    return () => { active = false }
  }, [token])

  const filteredUsers = useMemo(() => {
    const term = search.trim().toLowerCase()
    return users.filter((user) => {
      const matchesSearch = !term || `${user.fullName} ${user.email}`.toLowerCase().includes(term)
      const matchesRole = roleFilter === 'ALL' || user.role === roleFilter
      const matchesStatus = statusFilter === 'ALL'
        || (statusFilter === 'ACTIVE' && user.isActive)
        || (statusFilter === 'INACTIVE' && !user.isActive)
        || (statusFilter === 'PENDING' && user.approvalStatus === 'PENDING')
        || (statusFilter === 'REJECTED' && user.approvalStatus === 'REJECTED')
      return matchesSearch && matchesRole && matchesStatus
    })
  }, [roleFilter, search, statusFilter, users])

  async function runAction(action, message) {
    setNotice({ error: '', message: '' })
    try {
      await action()
      await loadUsers()
      setNotice({ error: '', message })
      return true
    } catch (error) {
      setNotice({ error: error.message, message: '' })
      return false
    }
  }

  function openCreate() {
    setEditingId(null)
    setForm(blankUser)
    setModalOpen(true)
  }

  function startEdit(user) {
    setEditingId(user.id)
    setForm({ ...splitName(user.fullName), email: user.email, password: '', confirmPassword: '', role: user.role })
    setModalOpen(true)
  }

  function closeModal() {
    setEditingId(null)
    setForm(blankUser)
    setModalOpen(false)
  }

  async function saveUser(event) {
    event.preventDefault()
    const validationError = (!editingId || form.password) ? passwordError(form.password, form.confirmPassword) : ''
    if (validationError) {
      setNotice({ error: validationError, message: '' })
      return
    }
    const body = {
      fullName: fullName(form),
      email: form.email,
      role: form.role,
      ...(form.password ? { password: form.password } : {}),
    }
    const saved = await runAction(
      () => apiRequest(editingId ? `/api/users/${editingId}` : '/api/users', { method: editingId ? 'PATCH' : 'POST', token, body }),
      editingId ? 'User updated.' : 'User created. They can sign in immediately.',
    )
    if (saved) closeModal()
  }

  async function completeAccountAction(request, message, close) {
    await request()
    close()
    setNotice({ error: '', message })
    try { await loadUsers() }
    catch { setNotice({ error: `${message} Refresh the page to reload the user list.`, message: '' }) }
  }

  function deleteUser(user, currentPassword) {
    return completeAccountAction(
      () => apiRequest(`/api/users/${user.id}`, { method: 'DELETE', token, body: currentPassword ? { currentPassword } : {} }),
      'User and their linked billing-error reports deleted.', () => setDeleteTarget(null),
    )
  }

  function requestDelete(user) { setDeleteTarget(user) }

  function deactivateUser(user) {
    return completeAccountAction(
      () => apiRequest(`/api/users/${user.id}`, { method: 'PATCH', token, body: { isActive: false } }),
      'Account deactivated.', () => setDeactivateTarget(null),
    )
  }

  return (
    <DashboardLayout title="User management" description="Manage Admin, Billing Associate, and Resident accounts.">
      <NoticeToast key={notice.error || notice.message || 'empty'} error={notice.error} message={notice.message} />

      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div><h1 className="text-2xl font-black tracking-tight text-[var(--ink)]">User management</h1><p className="mt-1 text-sm text-[var(--muted)]">{users.length} accounts · {users.filter((user) => user.isActive).length} active · {users.filter((user) => user.approvalStatus === 'PENDING').length} awaiting approval</p></div>
        <button type="button" onClick={openCreate} className="inline-flex items-center justify-center gap-2 rounded-lg bg-[var(--primary)] px-4 py-2.5 text-sm font-bold text-white shadow-sm transition hover:brightness-95"><Plus size={17} /> Add user</button>
      </div>

      <section className="overflow-visible rounded-2xl border border-[var(--border)] bg-white shadow-sm">
        <div className="grid gap-3 border-b border-[var(--border)] p-4 md:grid-cols-[minmax(260px,1fr)_180px_180px_auto] md:items-center">
          <label className="relative"><Search size={18} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)]" /><input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search name or email..." className="w-full rounded-lg border border-[var(--border)] bg-white py-2.5 pl-10 pr-3 text-sm outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--active-bg)]" /></label>
          <FilterPopover label="Role" value={roleFilter} open={roleMenuOpen} onToggle={() => { setRoleMenuOpen((current) => !current); setStatusMenuOpen(false) }} onSelect={(value) => { setRoleFilter(value); setRoleMenuOpen(false) }} options={[{ value: 'ALL', label: 'Role: all' }, { value: 'SUPER_ADMIN', label: 'Super Admin' }, { value: 'ADMIN', label: 'Admin' }, { value: 'COLLECTOR', label: 'Billing Associate' }, { value: 'RESIDENT', label: 'Resident' }]} />
          <FilterPopover label="Status" value={statusFilter} open={statusMenuOpen} onToggle={() => { setStatusMenuOpen((current) => !current); setRoleMenuOpen(false) }} onSelect={(value) => { setStatusFilter(value); setStatusMenuOpen(false) }} options={[{ value: 'ALL', label: 'Status: all' }, { value: 'PENDING', label: 'Awaiting approval' }, { value: 'REJECTED', label: 'Rejected' }, { value: 'ACTIVE', label: 'Active' }, { value: 'INACTIVE', label: 'Inactive' }]} />
          <p className="text-right text-xs font-bold text-[var(--muted)]">{filteredUsers.length} of {users.length}</p>
        </div>
        <div className="max-h-[665px] overflow-auto">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="sticky top-0 z-10 bg-[var(--app-bg)] text-[11px] capitalize tracking-[0.08em] text-[var(--muted)] shadow-sm"><tr><th className="px-4 py-3 font-bold">User</th><th className="px-4 py-3 font-bold">Email</th><th className="px-4 py-3 font-bold">Role</th><th className="px-4 py-3 font-bold">Status</th><th className="px-4 py-3 text-right font-bold">Actions</th></tr></thead>
            <tbody className="divide-y divide-slate-300">
              {filteredUsers.map((user) => (
                <tr key={user.id} className="transition hover:bg-[var(--app-bg)]">
                  <td className="px-4 py-3 font-bold text-[var(--ink)]">{user.fullName}</td>
                  <td className="px-4 py-3 text-[var(--muted)]">{user.email}</td>
                  <td className="px-4 py-3"><span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-700">{roleLabel(user.role)}</span></td>
                  <td className="px-4 py-3">
                    {user.approvalStatus === 'PENDING' ? <span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-bold text-amber-700">Awaiting approval</span>
                      : user.approvalStatus === 'REJECTED' ? <span className="rounded-full bg-rose-50 px-2.5 py-1 text-xs font-bold text-rose-800">Rejected</span>
                        : <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${user.isActive ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>{user.isActive ? 'Active' : 'Inactive'}</span>}
                  </td>
                  <td className="px-4 py-3">
                    {user.role === 'SUPER_ADMIN' ? <p className="text-right text-xs text-slate-600">Provisioned separately</p> : <div className="flex justify-end gap-2">
                      {user.approvalStatus === 'APPROVED' && <button type="button" className={actionClass} onClick={() => startEdit(user)}>Edit</button>}
                      {user.approvalStatus !== 'REJECTED' && <button type="button" className={actionClass} onClick={() => user.isActive ? setDeactivateTarget(user) : runAction(() => apiRequest(`/api/users/${user.id}`, { method: 'PATCH', token, body: { isActive: true } }), 'Account activated.')}>{user.isActive ? 'Deactivate' : 'Activate'}</button>}
                      <button type="button" className={`${actionClass} text-red-600`} onClick={() => requestDelete(user)}>Delete</button>
                    </div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {filteredUsers.length === 0 && <div className="p-4"><EmptyRow message={users.length ? 'No users match the current filters.' : 'No users found.'} /></div>}
      </section>

      {modalOpen && <UserModal editingSelf={editingSelf} editing={Boolean(editingId)} form={form} onChange={(field, value) => setForm((current) => ({ ...current, [field]: value }))} onClose={closeModal} onSave={saveUser} />}
      {deactivateTarget && <AccountActionModal key={`deactivate:${deactivateTarget.id}`} action="deactivate" user={deactivateTarget} onCancel={() => setDeactivateTarget(null)} onConfirm={() => deactivateUser(deactivateTarget)} />}
      {deleteTarget && <AccountActionModal key={`delete:${deleteTarget.id}`} action="delete" user={deleteTarget} onCancel={() => setDeleteTarget(null)} onConfirm={(password) => deleteUser(deleteTarget, password)} />}
    </DashboardLayout>
  )
}

function FilterPopover({ disabled = false, label, onSelect, onToggle, open, options, value }) {
  const selected = options.find((option) => option.value === value) || options[0]

  return (
    <div className="relative min-w-0">
      <button type="button" disabled={disabled} aria-label={`Filter by ${label}`} aria-expanded={open} onClick={onToggle} className={`flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border border-[#b8d9c2] bg-white px-3.5 text-left text-sm font-bold text-[#345744] shadow-sm transition hover:border-[#2f8f5b] ${disabled ? 'cursor-not-allowed bg-slate-100 text-slate-400 opacity-80' : ''}`}>
        <span className="truncate">{selected.label}</span>
        <ChevronDown size={17} className={`shrink-0 text-[#587064] transition ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open && (
        <div className="absolute inset-x-0 top-[calc(100%+8px)] z-30 max-h-60 overflow-y-auto rounded-xl border border-[#d7eadc] bg-white p-3 shadow-xl">
          <p className="px-2 pb-1.5 text-[10px] font-black capitalize tracking-[0.14em] text-[#668074]">{label}</p>
          <div className="grid gap-1">
            {options.map((option) => <button key={option.value} type="button" onClick={() => onSelect(option.value)} className={`rounded-lg px-2.5 py-2 text-left text-xs font-bold transition ${value === option.value ? 'bg-[#2f8f5b] text-white' : 'text-[#466653] hover:bg-[#effaf2] hover:text-[#2f8f5b]'}`}>{option.label}</button>)}
          </div>
        </div>
      )}
    </div>
  )
}

function UserModal({ editing, editingSelf, form, onChange, onClose, onSave }) {
  const [roleMenuOpen, setRoleMenuOpen] = useState(false)

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/35 p-4" role="presentation" onMouseDown={onClose}>
      <section role="dialog" aria-modal="true" aria-labelledby="user-modal-title" className="max-h-[90dvh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-5 shadow-xl sm:p-6" onMouseDown={(event) => event.stopPropagation()}>
        <div className="flex items-start justify-between gap-4"><div><h2 id="user-modal-title" className="text-xl font-black text-[var(--ink)]">{editing ? 'Edit user' : 'Add user'}</h2><p className="mt-1 text-sm text-[var(--muted)]">First and last names are required. MI is optional.</p></div><button type="button" onClick={onClose} aria-label="Close user modal" className="rounded-lg p-2 text-[var(--muted)] hover:bg-[var(--app-bg)]"><X size={18} /></button></div>
        <form onSubmit={onSave} className="mt-6 grid gap-4 sm:grid-cols-6">
          <div className="sm:col-span-2"><Field label="First name"><input required maxLength={100} value={form.firstName} onChange={(event) => onChange('firstName', event.target.value)} className={inputClass} /></Field></div>
          <div className="sm:col-span-1"><Field label="MI (optional)"><input maxLength="20" value={form.middleInitial} onChange={(event) => onChange('middleInitial', event.target.value)} className={inputClass} /></Field></div>
          <div className="sm:col-span-3"><Field label="Last name"><input required maxLength={100} value={form.lastName} onChange={(event) => onChange('lastName', event.target.value)} className={inputClass} /></Field></div>
          <div className="sm:col-span-3"><Field label="Email"><input required type="email" value={form.email} onChange={(event) => onChange('email', event.target.value)} className={inputClass} /></Field></div>
          <div className="sm:col-span-3"><PasswordField label={editing ? 'New password (optional)' : 'Password'} required={!editing} value={form.password} onChange={(event) => onChange('password', event.target.value)} /></div>
          <div className="sm:col-span-3"><PasswordField confirmationFor={form.password} label={editing ? 'Confirm new password' : 'Confirm password'} disabled={editing && !form.password} required={editing ? Boolean(form.password) : true} value={form.confirmPassword} onChange={(event) => onChange('confirmPassword', event.target.value)} /></div>
          <div className="sm:col-span-3"><Field label="Role"><div className="mt-1.5"><FilterPopover disabled={editingSelf} label="Role" value={form.role} open={roleMenuOpen} onToggle={() => setRoleMenuOpen((current) => !current)} onSelect={(value) => { onChange('role', value); setRoleMenuOpen(false) }} options={[{ value: 'ADMIN', label: 'Admin' }, { value: 'COLLECTOR', label: 'Billing Associate' }, { value: 'RESIDENT', label: 'Resident' }]} /></div></Field></div>
          <div className="flex justify-end gap-3 sm:col-span-6"><button type="button" onClick={onClose} className="rounded-lg border border-[var(--border)] px-4 py-2.5 text-sm font-bold text-[var(--ink)]">Cancel</button><button className="rounded-lg bg-[var(--primary)] px-5 py-2.5 text-sm font-bold text-white">{editing ? 'Save changes' : 'Add user'}</button></div>
        </form>
      </section>
    </div>
  )
}

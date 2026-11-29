import { useEffect, useId, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Building2, FolderOpen, Search, X } from 'lucide-react'
import DashboardLayout from '../../components/DashboardLayout'
import ResidentProof from '../../components/ResidentProof'
import useAuth from '../../hooks/useAuth'
import { apiRequest } from '../../services/api'

const verificationLabels = {
  PROOF_REVIEWED: 'Proof reviewed',
  INVITED: 'Invitation accepted',
  APPROVED: 'Admin approved',
}
const button = 'inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-[var(--border)] bg-white px-3 text-sm font-semibold text-emerald-900 hover:bg-emerald-50 disabled:opacity-50'

export default function ResidentRecordsPage() {
  const { token } = useAuth()
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState({ search: '', page: 1 })
  const [result, setResult] = useState(null)
  const [selectedId, setSelectedId] = useState(null)
  const view = result?.filter === filter ? result : null
  const selected = view?.data?.records.find(resident => resident.id === selectedId)

  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams({ search: filter.search, page: filter.page })
    apiRequest(`/api/admin/resident-records?${params}`, { token, signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setResult({ filter, data }) })
      .catch(error => { if (!controller.signal.aborted) setResult({ filter, error: error.message }) })
    return () => controller.abort()
  }, [filter, token])

  function show(search, page) {
    setSelectedId(null)
    setFilter({ search, page })
  }

  const pages = Math.max(1, Math.ceil((view?.data?.total ?? 0) / (view?.data?.pageSize ?? 25)))

  return (
    <DashboardLayout title="Resident Records">
      <div className="space-y-5">
        <header className="flex items-start gap-3.5 sm:items-center">
          <span aria-hidden="true" className="grid size-11 shrink-0 place-items-center rounded-xl border border-emerald-200 bg-emerald-100/60 text-emerald-800 sm:size-13">
            <FolderOpen size={23} strokeWidth={1.8} />
          </span>
          <div>
            <h1 className="text-2xl font-black tracking-tight text-[var(--ink)] sm:text-3xl">Resident Records</h1>
            <p className="mt-1 text-sm leading-5 text-[var(--muted)]">Look up approved residents, unit assignments, and verification proof.</p>
          </div>
        </header>
        <section aria-label="Approved residents" aria-busy={!view} className="overflow-hidden rounded-2xl border border-[var(--border)] bg-white shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] p-4 sm:px-5">
            <h2 className="font-black text-[var(--ink)]">Approved residents {view?.data && <span className="ml-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs text-emerald-900">{view.data.total}</span>}</h2>
            <form className="flex w-full gap-2 sm:w-auto" onSubmit={event => { event.preventDefault(); show(search.trim(), 1) }}>
              <label className="relative min-w-0 flex-1">
                <span className="sr-only">Search residents by name, email, or unit</span>
                <Search size={16} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-[var(--muted)]" />
                <input type="search" value={search} onChange={event => setSearch(event.target.value)} maxLength={120}
                  placeholder="Name, email, or unit" className="min-h-10 w-full rounded-lg border border-[var(--border)] py-2 pr-3 pl-9 text-sm sm:w-61" />
              </label>
              <button className={button}>Search</button>
              {filter.search && <button type="button" className={button} onClick={() => { setSearch(''); show('', 1) }}>Clear</button>}
            </form>
          </div>
          {!view && <p role="status" className="p-6 text-center text-sm text-[var(--muted)]">Loading resident records…</p>}
          {view?.error && <div className="space-y-3 p-4 sm:px-5">
            <p role="alert" className="text-sm text-red-800">{view.error}</p>
            <button type="button" className={button} onClick={() => show(filter.search, filter.page)}>Retry</button>
          </div>}
          {view?.data?.records.length === 0 && <p className="p-8 text-center text-sm text-[var(--muted)]">
            {filter.search ? 'No residents match this search.' : filter.page > 1 ? 'No residents on this page.' : 'No approved residents yet.'}
          </p>}
          {view?.data?.records.length > 0 && <table className="w-full table-fixed text-left text-sm">
            <thead className="border-b border-[var(--border)] bg-[var(--app-bg)] text-xs font-bold text-[var(--muted)]">
              <tr>
                <th scope="col" className="w-[43%] px-3 py-3 sm:px-5">Name</th>
                <th scope="col" className="px-2 py-3 sm:px-5">Unit</th>
                <th scope="col" className="w-29 px-2 py-3 text-right sm:w-36 sm:px-5"><span className="sr-only">Action</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {view.data.records.map(resident => (
                <tr key={resident.id} className="hover:bg-emerald-50/40">
                  <th scope="row" className="break-words px-3 py-3.5 font-bold text-[var(--ink)] sm:px-5">{resident.fullName}</th>
                  <td className="break-words px-2 py-3.5 text-[var(--muted)] sm:px-5">
                    {resident.assignments.map(assignment => `Unit ${assignment.unitNumber}`).join(', ') || 'Unassigned'}
                  </td>
                  <td className="px-2 py-3.5 text-right sm:px-5">
                    <button type="button" className={button + ' whitespace-nowrap px-2 sm:px-3'} aria-haspopup="dialog"
                      aria-label={`View record for ${resident.fullName}`} onClick={() => setSelectedId(resident.id)}>View record</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>}
          {view?.data && (pages > 1 || filter.page > 1) && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] p-4">
            <button type="button" disabled={filter.page <= 1} className={button} onClick={() => show(filter.search, filter.page - 1)}>
              <ArrowLeft size={15} aria-hidden="true" />Previous
            </button>
            <p className="text-xs text-[var(--muted)]">Page {filter.page} of {Math.max(pages, filter.page)}</p>
            <button type="button" disabled={filter.page >= pages} className={button} onClick={() => show(filter.search, filter.page + 1)}>
              Next <ArrowRight size={15} aria-hidden="true" />
            </button>
          </div>}
        </section>
        {selected && <ResidentRecordDialog key={selected.id} resident={selected} token={token} onClose={() => setSelectedId(null)} />}
      </div>
    </DashboardLayout>
  )
}

function ResidentRecordDialog({ resident, token, onClose }) {
  const dialog = useRef(null)
  const title = useId()
  useEffect(() => {
    const element = dialog.current
    const opener = document.activeElement
    element.showModal()
    return () => {
      element.close()
      if (opener?.isConnected) opener.focus()
    }
  }, [])

  return (
    <dialog ref={dialog} aria-labelledby={title} onCancel={event => { event.preventDefault(); onClose() }}
      className="fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-xl overflow-y-auto overscroll-contain rounded-2xl border border-[var(--border)] bg-white text-[var(--ink)] shadow-2xl backdrop:bg-emerald-950/45">
      <div className="flex items-start justify-between gap-3 border-b border-[var(--border)] bg-[var(--app-bg)] p-4 sm:px-6">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-[var(--muted)]">Resident record</p>
          <h2 id={title} className="mt-0.5 break-words text-xl font-black">{resident.fullName}</h2>
        </div>
        <button type="button" aria-label="Close record" onClick={onClose} className={button + ' w-10 shrink-0 px-0'}>
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      <div className="space-y-4 p-4 sm:px-6">
        <dl className="grid gap-x-4 gap-y-3 rounded-xl border border-[var(--border)] p-3.5 text-sm sm:grid-cols-2">
          <div className="min-w-0 sm:col-span-2"><dt className="text-xs font-semibold text-[var(--muted)]">Email</dt><dd className="mt-0.5 break-all">{resident.email}</dd></div>
          <div><dt className="text-xs font-semibold text-[var(--muted)]">Account status</dt><dd className="mt-0.5">{resident.isActive ? 'Active' : 'Inactive'}</dd></div>
          <div><dt className="text-xs font-semibold text-[var(--muted)]">Email status</dt><dd className="mt-0.5">{resident.emailVerified ? 'Verified' : 'Unverified'}</dd></div>
          <div><dt className="text-xs font-semibold text-[var(--muted)]">Registration verification</dt><dd className="mt-0.5">{verificationLabels[resident.verification]}</dd></div>
        </dl>
        <section className="rounded-xl border border-[var(--border)] p-3.5">
          <h3 className="text-sm font-bold">Unit assignments</h3>
          {resident.assignments.length ? <ul className="mt-2 space-y-2 text-sm">
            {resident.assignments.map(assignment => <li key={assignment.id} className="flex items-center gap-2">
              <Building2 size={15} aria-hidden="true" className="shrink-0 text-emerald-700" />
              Unit {assignment.unitNumber} · {assignment.relationship === 'OWNER' ? 'Owner' : 'Tenant'}
            </li>)}
          </ul> : <p className="mt-2 text-sm text-[var(--muted)]">Unassigned</p>}
        </section>
        <section className="space-y-2.5 rounded-xl border border-[var(--border)] bg-[var(--app-bg)] p-3.5">
          <h3 className="text-sm font-bold">Verification proof</h3>
          <ResidentProof requestId={resident.proofRequestId} proofType={resident.proofType} mimeType={resident.proofMimeType} token={token} />
        </section>
      </div>
    </dialog>
  )
}

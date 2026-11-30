import { useEffect, useId, useRef, useState } from 'react'
import { LoaderCircle, X } from 'lucide-react'
import { apiRequest } from '../services/api'

const labels = {
  ID: {
    printedName: 'Printed name',
    idType: 'ID type',
    idNumber: 'ID number',
    birthDate: 'Birth date',
    address: 'Address',
    issuingAuthority: 'Issuing authority',
    issueDate: 'Issue date',
    expiryDate: 'Expiry date',
  },
  DOCUMENT: {
    documentType: 'Document type',
    namedResident: 'Named resident or tenant',
    unitNumber: 'Unit number',
    propertyAddress: 'Property address',
    documentDate: 'Document date',
    occupancyStartDate: 'Occupancy start date',
    occupancyEndDate: 'Occupancy end date',
  },
}

export default function RegistrationProofOcrDialog({ requestId, token, onDismiss, trigger }) {
  const dialog = useRef(null)
  const heading = useRef(null)
  const titleId = useId()
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState({ result: null, error: '' })

  useEffect(() => {
    const modal = dialog.current
    const opener = trigger.current
    modal.showModal()
    heading.current.focus()
    return () => {
      modal.close()
      if (opener?.isConnected) opener.focus()
    }
  }, [trigger])

  useEffect(() => {
    const controller = new AbortController()
    apiRequest('/api/registration-requests/' + requestId + '/proof/ocr', {
      method: 'POST', token, signal: controller.signal, cache: 'no-store',
    }).then(result => {
      if (!controller.signal.aborted) setState({ result, error: '' })
    }).catch(error => {
      if (!controller.signal.aborted) setState({ result: null, error: error.message })
    })
    return () => controller.abort()
  }, [requestId, token, attempt])

  function retry() {
    setState({ result: null, error: '' })
    setAttempt(value => value + 1)
  }

  function cancel(event) {
    event.preventDefault()
    event.stopPropagation()
    onDismiss()
  }

  const { result, error } = state
  const fields = Object.entries(labels[result?.proofType] ?? {})
  return (
    <dialog ref={dialog} aria-labelledby={titleId} onCancel={cancel}
      className="fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-2xl border border-[var(--border)] bg-white text-[var(--ink)] shadow-2xl backdrop:bg-emerald-950/35">
      <header className="flex items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--app-bg)] px-4 py-3 sm:px-5">
        <h2 ref={heading} id={titleId} tabIndex={-1} className="text-lg font-black outline-none">OCR extracted values</h2>
        <button type="button" aria-label="Close OCR extracted values" onClick={onDismiss}
          className="grid size-10 shrink-0 place-items-center rounded-full text-red-700 hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-2">
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <div className="space-y-4 p-4 sm:p-5">
        <p className="text-sm text-[var(--muted)]">Compare these readings with the original proof before approving.</p>
        {error ? (
          <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            <p role="alert">{error}</p>
            <button type="button" onClick={retry}
              className="min-h-9 rounded-lg border border-amber-300 bg-white px-3 font-semibold hover:bg-amber-100">
              Try again
            </button>
          </div>
        ) : result ? (
          <dl className="grid gap-2.5 sm:grid-cols-2">
            {fields.map(([key, label]) => (
              <div key={key} className="min-w-0 rounded-xl border border-[var(--border)] bg-[var(--app-bg)] px-3 py-2.5">
                <dt className="text-xs font-semibold text-[var(--muted)]">{label}</dt>
                <dd className={result.fields?.[key] ? 'mt-1 break-words text-sm font-semibold' : 'mt-1 text-sm text-[var(--muted)]'}>
                  {result.fields?.[key] || 'Unavailable'}
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <p role="status" className="flex items-center gap-2 rounded-xl bg-[var(--app-bg)] p-3 text-sm font-semibold">
            <LoaderCircle size={17} aria-hidden="true" className="motion-safe:animate-spin" /> Reading proof…
          </p>
        )}
      </div>
    </dialog>
  )
}

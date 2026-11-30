import { useEffect, useRef, useState } from 'react'
import { Download, Eye, FileCheck2, ScanText, X } from 'lucide-react'
import { apiFile } from '../services/api'
import RegistrationProofOcrDialog from './RegistrationProofOcrDialog'

export default function ResidentProof({ requestId, proofType, mimeType, token, ocrAvailable = false }) {
  const [fileUrl, setFileUrl] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [ocrOpen, setOcrOpen] = useState(false)
  const activeRequest = useRef(null)
  const ocrTrigger = useRef(null)
  const image = mimeType?.startsWith('image/')

  useEffect(() => () => { activeRequest.current?.abort() }, [])
  useEffect(() => () => { if (fileUrl) URL.revokeObjectURL(fileUrl) }, [fileUrl])

  async function open() {
    const controller = new AbortController()
    activeRequest.current?.abort()
    activeRequest.current = controller
    setLoading(true)
    setError('')
    try {
      const file = await apiFile(`/api/registration-requests/${requestId}/proof`, {
        token, signal: controller.signal, cache: 'no-store',
      })
      if (!controller.signal.aborted) setFileUrl(URL.createObjectURL(file))
    } catch (error) {
      if (!controller.signal.aborted) setError(error.message)
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }

  if (!requestId || !proofType) return <p className="text-sm text-[var(--muted)]">No proof on record</p>
  const extension = mimeType === 'application/pdf' ? 'pdf' : 'docx'

  return (
    <div className="space-y-2.5">
      <div className="flex items-start justify-between gap-2.5">
        <div className="flex min-h-9 flex-wrap items-center gap-2.5">
          <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-emerald-900">
            <FileCheck2 size={16} aria-hidden="true" />{proofType === 'ID' ? 'Valid ID' : 'Supporting document'}
          </span>
          {!fileUrl && <button type="button" disabled={loading} onClick={open}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-[var(--border)] bg-white px-3 text-sm font-semibold text-emerald-900 hover:bg-emerald-50 disabled:opacity-60">
            <Eye size={15} aria-hidden="true" />{loading ? 'Opening…' : 'View proof'}
          </button>}
          {image && ocrAvailable && <button ref={ocrTrigger} type="button" aria-haspopup="dialog"
            onClick={() => setOcrOpen(true)}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-[var(--border)] bg-white px-3 text-sm font-semibold text-emerald-900 hover:bg-emerald-50">
            <ScanText size={15} aria-hidden="true" />Show OCR extracted values
          </button>}
          {fileUrl && !image && <a href={fileUrl} download={`registration-proof.${extension}`}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-emerald-800 px-3 text-sm font-semibold text-white hover:bg-emerald-900">
            <Download size={15} aria-hidden="true" />Download {extension.toUpperCase()}
          </a>}
        </div>
        {fileUrl && <button type="button" aria-label="Close proof" onClick={() => setFileUrl('')}
          className="grid size-9 shrink-0 place-items-center rounded-lg text-red-700 hover:bg-red-100 hover:text-red-800 focus-visible:outline-2 focus-visible:outline-offset-2">
          <X size={20} strokeWidth={2.5} aria-hidden="true" />
        </button>}
      </div>
      {fileUrl && image && <>
        <img src={fileUrl} alt="Resident verification proof"
          className="mx-auto max-h-[50dvh] max-w-full rounded-lg border border-[var(--border)] object-contain" />
        <p className="text-left text-sm">
          <a href={fileUrl} target="_blank" rel="noopener noreferrer" className="resident-proof-image-link">
            Open full image<span className="sr-only"> (opens in a new tab)</span>
          </a>
        </p>
      </>}
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
      {ocrOpen && ocrAvailable && <RegistrationProofOcrDialog requestId={requestId} token={token}
        trigger={ocrTrigger} onDismiss={() => setOcrOpen(false)} />}
    </div>
  )
}

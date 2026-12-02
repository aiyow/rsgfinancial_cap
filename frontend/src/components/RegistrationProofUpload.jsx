import { useEffect, useId, useRef, useState } from 'react'
import { Eye, X } from 'lucide-react'
import { registrationProofExtensions, registrationProofError } from '../utils/registrationProof'

export default function RegistrationProofUpload({ type, file, onTypeChange, onFileChange }) {
  const [previewFile, setPreviewFile] = useState(null)
  const previewButton = useRef(null)
  const error = file ? registrationProofError(file, type) : ''
  const canPreview = type === 'ID' && file && !error

  function closePreview() {
    setPreviewFile(null)
    previewButton.current?.focus()
  }

  return (
    <fieldset className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/50 p-3.5">
      <legend className="px-1 text-sm font-bold text-emerald-900">Verification proof</legend>
      <label className="block text-sm font-bold text-slate-900">Proof type
        <select value={type} required onChange={event => { setPreviewFile(null); onTypeChange(event.target.value) }}
          className="mt-1.5 block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-normal">
          <option value="">Choose a proof type</option>
          <option value="ID">Valid ID</option>
          <option value="DOCUMENT">Supporting document</option>
        </select>
      </label>
      {type && <>
        <p className="text-xs leading-5 text-slate-600">
          {type === 'ID' ? 'Upload a clear image of your valid ID.' : 'Upload a lease, authorization letter, or another document that connects you to the unit.'}
          {' '}Accepted formats are JPG, JPEG, JFIF, PNG{type === 'DOCUMENT' && ', PDF, and DOCX'}. Maximum size is 5 MiB.
        </p>
        <label className="block text-sm font-bold text-slate-900">Proof file
          <input key={type} required type="file" accept={registrationProofExtensions(type)}
            onChange={event => { setPreviewFile(null); onFileChange(event.target.files[0] ?? null) }}
            className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white p-1.5 text-sm font-normal file:mr-3 file:cursor-pointer file:rounded-md file:border-0 file:bg-emerald-100 file:px-3 file:py-1.5 file:font-semibold file:text-emerald-900" />
        </label>
        {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
        {canPreview && (
          <button type="button" ref={previewButton} aria-haspopup="dialog" onClick={() => setPreviewFile(file)}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-emerald-300 bg-white px-3.5 text-sm font-semibold text-emerald-900 hover:bg-emerald-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700">
            <Eye size={17} aria-hidden="true" />
            View uploaded ID
          </button>
        )}
        {canPreview && previewFile === file && <RegistrationIdPreview file={file} onClose={closePreview} />}
      </>}
    </fieldset>
  )
}

function RegistrationIdPreview({ file, onClose }) {
  const dialog = useRef(null)
  const image = useRef(null)
  const titleId = useId()
  const [imageFailed, setImageFailed] = useState(false)

  useEffect(() => {
    const element = dialog.current
    const url = URL.createObjectURL(file)
    image.current.src = url
    if (!element.open) element.showModal()
    return () => URL.revokeObjectURL(url)
  }, [file])

  return (
    <dialog ref={dialog} aria-labelledby={titleId} onClose={onClose}
      className="fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-3xl overflow-y-auto rounded-2xl border border-emerald-200 bg-white text-slate-900 shadow-2xl backdrop:bg-slate-950/60">
      <header className="flex items-start justify-between gap-4 border-b border-emerald-100 bg-emerald-50 px-4 py-3 sm:px-6 sm:py-4">
        <div className="min-w-0">
          <h2 id={titleId} className="text-lg font-bold text-emerald-950">Uploaded ID</h2>
          <p className="mt-0.5 break-all text-sm text-slate-600">{file.name}</p>
        </div>
        <button type="button" aria-label="Close ID preview" onClick={() => dialog.current.close()}
          className="grid size-11 shrink-0 place-items-center rounded-lg text-emerald-900 hover:bg-emerald-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700">
          <X size={20} aria-hidden="true" />
        </button>
      </header>
      <div className="p-3 sm:p-5">
        <div className="grid min-h-40 place-items-center rounded-xl border border-slate-200 bg-slate-50 p-3 sm:p-4">
          {imageFailed ? (
            <p role="alert" className="text-center text-sm text-red-800">This image could not be opened. Close the preview and choose another ID image.</p>
          ) : (
            <img ref={image} alt="Selected ID image" onError={() => setImageFailed(true)}
              className="max-h-[65dvh] w-auto max-w-full rounded-lg object-contain" />
          )}
        </div>
      </div>
    </dialog>
  )
}

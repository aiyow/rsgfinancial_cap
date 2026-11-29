import { registrationProofExtensions, registrationProofError } from '../utils/registrationProof'

export default function RegistrationProofUpload({ type, file, onTypeChange, onFileChange }) {
  const error = file ? registrationProofError(file, type) : ''
  return (
    <fieldset className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/50 p-3.5">
      <legend className="px-1 text-sm font-bold text-emerald-900">Verification proof</legend>
      <label className="block text-sm font-bold text-slate-900">Proof type
        <select value={type} required onChange={event => onTypeChange(event.target.value)}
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
            onChange={event => onFileChange(event.target.files[0] ?? null)}
            className="mt-1.5 block w-full rounded-lg border border-slate-300 bg-white p-1.5 text-sm font-normal file:mr-3 file:cursor-pointer file:rounded-md file:border-0 file:bg-emerald-100 file:px-3 file:py-1.5 file:font-semibold file:text-emerald-900" />
        </label>
        {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
      </>}
    </fieldset>
  )
}

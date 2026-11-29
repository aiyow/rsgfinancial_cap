import { useId, useRef } from 'react'

export default function RegistrationPrivacyNotice({ notice, error, reload }) {
  const dialog = useRef(null)
  const title = useId()
  const dialogId = useId()
  return (
    <>
      <a href={`#${dialogId}`} aria-haspopup="dialog" onClick={event => { event.preventDefault(); dialog.current.showModal() }}
        className="registration-privacy-link">
        Data Privacy Notice
      </a>
      <dialog id={dialogId} ref={dialog} aria-labelledby={title} className="fixed inset-0 m-auto max-h-[85dvh] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-2xl border border-emerald-200 bg-white p-5 text-slate-900 shadow-2xl backdrop:bg-slate-950/50 sm:p-6">
        <h2 id={title} className="text-xl font-black">Data Privacy Notice</h2>
        {notice ? <div className="mt-4 space-y-4">
          {notice.sections.map(section => <section key={section.heading}>
            <h3 className="text-sm font-bold">{section.heading}</h3>
            <p className="mt-1 text-sm leading-6 text-slate-700">{section.text}</p>
          </section>)}
        </div> : error ? <div className="mt-4 space-y-2 text-sm">
          <p role="alert" className="text-red-800">{error}</p>
          <button type="button" onClick={reload} className="font-semibold text-emerald-800 underline">Retry loading notice</button>
        </div> : <p role="status" className="mt-4 text-sm">Loading privacy notice…</p>}
        <div className="mt-5 text-right">
          <button type="button" onClick={() => dialog.current.close()} className="min-h-10 rounded-lg bg-emerald-800 px-4 text-sm font-bold text-white hover:bg-emerald-900">Close</button>
        </div>
      </dialog>
    </>
  )
}

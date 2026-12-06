import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight } from 'lucide-react'
import { subscribeMyMarriageSignoffs, submitMarriageCellSignoff } from '../../services/firestore'
import { RIBBON_BAR } from '../../constants/ribbon'
import SignaturePad from '../SignaturePad'

/** The Cell Leader signs the couple's marriage application (signature + optional note). */
function SignModal({ r, myName, uid, onClose }) {
  const [signature, setSignature] = useState('')
  const [notes, setNotes] = useState('')
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const sign = async () => {
    setBusy(true); setError('')
    try {
      await submitMarriageCellSignoff(r, { signatureDataUrl: signature, notes, by: myName, uid })
      onClose()
    } catch (e) {
      console.error('submitMarriageCellSignoff', e)
      setError(e?.code === 'permission-denied'
        ? 'Could not save: this request was already answered, or it was sent to a different cell leader. Please contact the Caring team.'
        : 'Could not sign. Please check your connection and try again.')
    }
    setBusy(false)
  }

  return createPortal(
    <div className="fixed inset-0 z-[90] bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={`Marriage application — ${r.coupleName}`}
        className="w-full sm:max-w-md max-h-[92vh] overflow-y-auto bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="sticky top-0 bg-rose-600 text-white px-5 py-3 flex items-center gap-3">
          <p className="flex-1 min-w-0 font-bold truncate">Sign Marriage Application</p>
          <button type="button" onClick={onClose} aria-label="Close" className="w-9 h-9 rounded-full hover:bg-white/15 flex items-center justify-center text-lg">×</button>
        </div>
        <div className="p-5 space-y-4">
          <div className="rounded-xl border border-slate-200 p-3">
            <p className="font-bold text-slate-900">{r.coupleName || '—'}</p>
            <p className="text-xs text-slate-500 mt-0.5">{r.candidateCell ? `Cell: ${r.candidateCell}` : 'Marriage application'}</p>
          </div>
          <label className="flex items-start gap-3 cursor-pointer">
            <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-1 w-5 h-5 accent-rose-600 flex-shrink-0" />
            <span className="text-sm text-slate-700 leading-relaxed">
              As their Cell Leader, I know this applicant through our cell meeting and endorse their marriage application.
            </span>
          </label>
          <div>
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">Signature of the Cell Leader</p>
            <SignaturePad onChange={setSignature} />
          </div>
          <label className="block">
            <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">Note for the Caring team (optional)</span>
            <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-rose-200" />
          </label>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <button type="button" disabled={busy || !agreed || !signature} onClick={sign}
            className="w-full min-h-[44px] rounded-xl bg-rose-600 text-white text-sm font-bold hover:bg-rose-700 disabled:opacity-50">
            {busy ? 'Saving…' : '✓ Sign & endorse'}
          </button>
          <p className="text-[11px] text-slate-400 text-center">Not ready to sign? Please call the Caring team.</p>
        </div>
      </div>
    </div>,
    document.body,
  )
}

/**
 * My Workspace → Marriage pipeline Stage 6 for a Cell Leader: one rose ribbon per
 * couple whose application Caring sent for their signature. Live (onSnapshot).
 */
export default function MarriageSignoffRibbon({ uid, email, myName }) {
  const [requests, setRequests] = useState([])
  const [open, setOpen] = useState(null)
  useEffect(() => subscribeMyMarriageSignoffs({ uid, email }, setRequests), [uid, email])
  if (!requests.length && !open) return null
  const firstName = (r) => String(myName || r.cellLeaderName || '').trim().split(/\s+/)[0] || 'there'
  return (
    <div>
      {requests.map((r) => (
        <div key={r.id} className={`${RIBBON_BAR} rounded-xl bg-rose-600 text-white shadow-md justify-between my-3`}>
          <span className="min-w-0 text-sm font-medium tracking-wide">
            Hello {firstName(r)}, please sign the marriage application of <b>{r.coupleName || 'a couple'}</b>{r.candidateCell ? ` (${r.candidateCell})` : ''}.
          </span>
          <button type="button" onClick={() => setOpen(r)}
            className="flex-shrink-0 bg-white text-rose-700 hover:bg-rose-50 text-xs font-bold px-3 py-1.5 rounded-lg shadow-sm flex items-center gap-1 whitespace-nowrap">
            Sign <ChevronRight size={14} />
          </button>
        </div>
      ))}
      {open && <SignModal r={open} myName={myName} uid={uid} onClose={() => setOpen(null)} />}
    </div>
  )
}

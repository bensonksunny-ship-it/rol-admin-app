import { useState } from 'react'
import { markMarriageCompleted, undoMarriageCompleted } from '../../services/firestore'
import { currentMarriageStage, marriageMarkedCompleted } from '../../utils/marriagePipeline'

const fmt = (d) => {
  const dt = d ? new Date(d) : null
  return dt && !isNaN(dt.getTime()) ? dt.toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' }) : ''
}
const BTN = 'px-3 py-1.5 rounded-lg text-xs font-bold border disabled:opacity-50 whitespace-nowrap'

/**
 * Founder / Senior Pastor: mark an old marriage application Completed without
 * recording the remaining stages one by one, or undo that. Render it only for them
 * (rights.canPastor). `stages` = resolveMarriageStages; nothing shows for an
 * application that finished through its own stages or was not approved.
 */
export default function MarriageCompletePanel({ app, stages, by = '' }) {
  const [asking, setAsking] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const marked = marriageMarkedCompleted(app)
  if (!marked && (app?.status === 'rejected' || !currentMarriageStage(stages))) return null

  const run = async (fn) => {
    setBusy(true); setError('')
    try { await fn(); setAsking(false); setNote('') } catch (e) {
      console.error('Marriage mark completed', e)
      setError(e?.code === 'permission-denied' ? "You don't have permission for this. Please ask the Founder." : 'Could not save. Please try again.')
    }
    setBusy(false)
  }

  return (
    <div className="space-y-2" onClick={(e) => e.stopPropagation()}>
      {marked ? (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2">
          <p className="flex-1 min-w-0 text-xs text-emerald-900">
            <b>✓ Marked completed</b>{marked.by ? ` by ${marked.by}` : ''}{fmt(marked.at) ? ` on ${fmt(marked.at)}` : ''}{marked.note ? ` · ${marked.note}` : ''}
          </p>
          <button type="button" disabled={busy} onClick={() => {
            if (window.confirm('Undo “Completed”? The application goes back to the stage it was on.')) run(() => undoMarriageCompleted(app))
          }} className={`${BTN} border-slate-200 bg-white text-slate-600 hover:bg-slate-50`}>{busy ? 'Saving…' : 'Undo'}</button>
        </div>
      ) : !asking ? (
        <button type="button" onClick={() => setAsking(true)} className={`${BTN} border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100`}>
          ✓ Mark as Completed
        </button>
      ) : (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 space-y-2">
          <p className="text-xs text-emerald-900">
            <b>Mark this marriage application as completed?</b> For old applications: the stages not recorded in the app are
            closed together. The Marriage event and the couple&apos;s marital status on PCS are not changed.
          </p>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional), e.g. Married in 2024"
            className="w-full min-w-0 rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5 text-xs" />
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => run(() => markMarriageCompleted(app, { by, note }))}
              className={`${BTN} border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700`}>{busy ? 'Saving…' : 'Yes, mark completed'}</button>
            <button type="button" disabled={busy} onClick={() => setAsking(false)} className={`${BTN} border-slate-200 bg-white text-slate-600 hover:bg-slate-50`}>Back</button>
          </div>
        </div>
      )}
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  )
}

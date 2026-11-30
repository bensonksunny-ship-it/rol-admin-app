import { useState } from 'react'

/**
 * The one "Withhold Application" / "Cancel Application" panel used by every
 * application pipeline — the Membership Onboarding Pipeline (MembershipHoldActions)
 * and the Baptism / Dedication / Marriage ribbons (ApplicationHoldActions). Each
 * action opens a small inline confirm step before anything is written.
 *  - onWithhold(reason): pause it where it is; it leaves the ribbons and
 *    notifications and comes back with "Continue Application" on the PCS profile.
 *  - onCancel(): delete the application and close its notifications for good.
 * `noun` names it in the confirm text ("membership application", …).
 * `onDone(kind)` runs after a successful write ('withheld' | 'cancelled').
 */
export default function ApplicationHoldPanel({ noun = 'application', stageLabel = '', canCancel, onWithhold, onCancel, onDone, className = '' }) {
  const [mode, setMode] = useState(null) // null | 'withhold' | 'cancel'
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const run = async () => {
    setBusy(true); setError('')
    try {
      if (mode === 'withhold') await onWithhold(reason)
      else await onCancel()
      const kind = mode === 'withhold' ? 'withheld' : 'cancelled'
      setMode(null); setReason('')
      onDone?.(kind)
    } catch (e) {
      console.error('Application hold action', e)
      setError(mode === 'withhold' ? 'Could not withhold the application. Please try again.' : 'Could not cancel the application. Please try again.')
    }
    setBusy(false)
  }

  const btn = 'px-3 py-1.5 rounded-lg text-xs font-bold border disabled:opacity-50 whitespace-nowrap'
  return (
    <div className={`space-y-2 ${className}`} onClick={(ev) => ev.stopPropagation()}>
      {!mode && (
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setMode('withhold')} className={`${btn} border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100`}>
            ⏸ Withhold Application
          </button>
          {canCancel && (
            <button type="button" onClick={() => setMode('cancel')} className={`${btn} border-red-200 bg-white text-red-700 hover:bg-red-50`}>
              ✕ Cancel Application
            </button>
          )}
        </div>
      )}
      {mode === 'withhold' && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 space-y-2">
          <p className="text-xs text-amber-900">
            <b>Withhold this {noun}?</b> It stops where it is{stageLabel ? ` (${stageLabel})` : ''} and every stage is kept.
            It leaves the dashboard ribbons and notifications until someone presses <b>Continue Application</b> on the PCS profile.
          </p>
          <textarea value={reason} onChange={(ev) => setReason(ev.target.value)} rows={2} placeholder="Reason (optional)"
            className="w-full min-w-0 rounded-lg border border-amber-200 bg-white px-2.5 py-1.5 text-xs" />
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={run} className={`${btn} border-amber-600 bg-amber-600 text-white hover:bg-amber-700`}>
              {busy ? 'Withholding…' : 'Yes, withhold'}
            </button>
            <button type="button" disabled={busy} onClick={() => setMode(null)} className={`${btn} border-slate-200 bg-white text-slate-600 hover:bg-slate-50`}>Back</button>
          </div>
        </div>
      )}
      {mode === 'cancel' && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-3 space-y-2">
          <p className="text-xs text-red-900">
            <b>Cancel this {noun} permanently?</b> The application and its progress are deleted, and its notifications are closed.
            This cannot be undone.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={run} className={`${btn} border-red-600 bg-red-600 text-white hover:bg-red-700`}>
              {busy ? 'Cancelling…' : 'Yes, cancel application'}
            </button>
            <button type="button" disabled={busy} onClick={() => setMode(null)} className={`${btn} border-slate-200 bg-white text-slate-600 hover:bg-slate-50`}>Back</button>
          </div>
        </div>
      )}
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  )
}

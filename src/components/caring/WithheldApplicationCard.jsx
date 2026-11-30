import { useEffect, useState } from 'react'
import { subscribeApplicationsForEntry, resumeApplication } from '../../services/firestore'
import { APPLICATION_TYPES } from '../../utils/pastoralApplications'
import { applicationLevels, applicationName } from '../../utils/applicationProgress'

const fmt = (v) => {
  const d = v ? new Date(v) : null
  return d && !isNaN(d.getTime()) ? d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : ''
}

/**
 * PCS profile: this person's withheld applications of one type (Withhold Application
 * on the Dedication / Marriage ribbon on My Workspace), each as a Withheld card with
 * "Continue Application", which puts it back on the ribbon and re-opens its
 * notifications. Renders nothing when none is withheld. (Baptism has its own card
 * in BaptismEntryProgress; Membership in WithheldMembershipCard — same look.)
 */
export default function WithheldApplicationCard({ type, pcsEntryId, canResume = false }) {
  const [apps, setApps] = useState([])
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState('')
  useEffect(() => subscribeApplicationsForEntry(type, pcsEntryId, (list) => setApps(list.filter((a) => a.withheld)), () => setApps([])), [type, pcsEntryId])
  if (!apps.length) return null

  const label = APPLICATION_TYPES[type]?.short || type
  const resume = async (app) => {
    setBusyId(app.id); setError('')
    try { await resumeApplication(type, app) } catch (e) {
      console.error('resumeApplication', e); setError('Could not continue the application. Please try again.')
    }
    setBusyId('')
  }
  return (
    <div className="space-y-2">
      {apps.map((app) => {
        const levels = applicationLevels(type, app, [])
        return (
          <div key={app.id} className="rounded-xl border border-amber-300 bg-amber-50 p-3 space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-200 text-amber-900">⏸ Withheld {label} Application</span>
              {app.withheldStage && <span className="text-xs font-semibold text-amber-900">{app.withheldStage}</span>}
            </div>
            <p className="text-sm font-semibold text-slate-800">{applicationName(type, app)}</p>
            <span className="flex items-center gap-0.5 opacity-70" aria-hidden="true">
              {levels.map((l) => (
                <span key={l.key} className={`w-1.5 h-1.5 rounded-full ${l.state === 'done' ? 'bg-emerald-500' : 'bg-slate-300'}`} />
              ))}
            </span>
            <p className="text-[11px] text-amber-800">
              {[app.withheldAt && `Withheld ${fmt(app.withheldAt)}`, app.withheldBy && `by ${app.withheldBy}`].filter(Boolean).join(' ')}
              {app.withheldReason ? ` · “${app.withheldReason}”` : ''}
            </p>
            {canResume ? (
              <button type="button" disabled={busyId === app.id} onClick={() => resume(app)}
                className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-sm font-bold hover:bg-emerald-700 disabled:opacity-50">
                {busyId === app.id ? 'Continuing…' : '▶ Continue Application'}
              </button>
            ) : (
              <p className="text-[11px] text-slate-500">Only the Founder, Senior Pastor, Caring, First Lady or SP Office can continue it.</p>
            )}
          </div>
        )
      })}
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  )
}

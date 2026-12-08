import { useState } from 'react'
import { participantTitle, couplePartnerOf } from '../../constants/caringEvents'
import { applicationLevels, currentLevel, applicationFinished } from '../../utils/applicationProgress'
import { stageText } from '../../utils/applicationRow'
import { StageProgress, StageList } from '../workspace/applicationRowParts'
import MarriagePipelineTracker from './MarriagePipelineTracker'
import MarriageChangeReview from './MarriageChangeReview'
import useMembershipInProcessLive from '../../hooks/useMembershipInProcessLive'

// Caring > Events → expanded event card: each participant's application, live
// (Dec 2026). Same levels as My Workspace's ribbons (utils/applicationProgress.js).
// Only names are shown — never PCS / Firestore ids.

// Event type → application type it links (see EVENT_APPLICATION_LINKS in firestore.js).
const EVENT_APP_TYPE = { baptism: 'baptism', dedication: 'dedication', marriage: 'marriage', engagement: 'marriage' }

const pendingChanges = (app) => (app?.changeRequests || []).filter((r) => r.status === 'pending').length
const newest = (a, b) => (b.submittedAt?.getTime?.() || b.createdAt?.getTime?.() || 0) - (a.submittedAt?.getTime?.() || a.createdAt?.getTime?.() || 0)
const fmt = (d) => (d instanceof Date && !isNaN(d.getTime()) ? d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '')

/** The participant's application: the one the event row links, else one linked to
 *  this event, else the person's newest open one of the event's type. */
function findApplication(ev, p, apps, taken) {
  if (p.applicationId) return { app: apps.find((a) => a.id === p.applicationId) || null, missing: !apps.some((a) => a.id === p.applicationId) }
  const partner = couplePartnerOf(ev, p)
  const owners = [p.pcsEntryId, partner?.pcsEntryId, ...(p.parents || []).map((x) => x.pcsEntryId)].filter(Boolean)
  if (!owners.length) return { app: null }
  const linkField = ev.type === 'engagement' ? 'linkedEngagementEventId' : 'linkedEventId'
  const mine = apps.filter((a) => owners.includes(a.pcsEntryId) && (!taken.has(a.id) || isCouple(ev)))
  const linked = mine.find((a) => a[linkField] === ev.id)
  const open = mine.filter((a) => a.status !== 'rejected' && (!a[linkField] || a[linkField] === ev.id)).sort(newest)[0]
  return { app: linked || open || null }
}
const isCouple = (ev) => ev.type === 'marriage' || ev.type === 'engagement'

/** { label, cls, detail } — the one status line for a participant. */
function statusOf(app, levels, cur, finished, missing) {
  if (!app) return missing
    ? { label: 'Withheld / cancelled', cls: 'bg-slate-100 text-slate-600 border-slate-200' }
    : { label: 'Not Started', cls: 'bg-slate-100 text-slate-500 border-slate-200' }
  if (app.status === 'pending') return { label: 'Not Started', cls: 'bg-slate-100 text-slate-500 border-slate-200', detail: `Link sent${fmt(app.createdAt) ? ` ${fmt(app.createdAt)}` : ''}` }
  if (app.status === 'rejected') return { label: 'Not Approved', cls: 'bg-red-100 text-red-700 border-red-200' }
  const changes = pendingChanges(app)
  if (changes) return { label: 'Pending Caring Review', cls: 'bg-violet-100 text-violet-800 border-violet-200', detail: `${changes} suggested change${changes > 1 ? 's' : ''} waiting` }
  if (app.status === 'info_requested') return { label: 'More Info Requested', cls: 'bg-orange-100 text-orange-800 border-orange-200' }
  if (finished || !cur) return { label: 'Completed', cls: 'bg-emerald-100 text-emerald-700 border-emerald-200' }
  if (app.status === 'submitted' && cur.key === 'approval') return { label: 'Application Submitted', cls: 'bg-sky-100 text-sky-800 border-sky-200', detail: stageText(levels, cur) }
  return { label: cur.label, cls: cur.state === 'blocked' ? 'bg-red-100 text-red-700 border-red-200' : 'bg-amber-100 text-amber-800 border-amber-200', detail: stageText(levels, cur) }
}

/**
 * Application Form Progression for one event. `apps` = this event's application
 * type's applications (any status), `events` = all Caring events, `baptismApps` =
 * baptism applications (Marriage Stage 1). `onOpenProfile(name)` opens PCS.
 */
export default function EventApplicationProgress({ ev, apps = [], events = [], baptismApps = [], rights = {}, onOpenProfile }) {
  const [openKey, setOpenKey] = useState(null)
  const [reviewKey, setReviewKey] = useState(null) // row whose suggested changes are open
  const appType = EVENT_APP_TYPE[ev.type]
  // Membership Applications / onboarding pipelines → Marriage Stage 2 ("Membership is in process").
  const membershipLive = useMembershipInProcessLive(appType === 'marriage')
  if (!appType || !(ev.participants || []).length) return null

  // One row per application (a couple's two individual rows share one marriage application).
  const taken = new Set()
  const rows = []
  for (const p of ev.participants) {
    const { app, missing } = findApplication(ev, p, apps, taken)
    const name = participantTitle(ev.type, p) || '—'
    const same = app && rows.find((r) => r.app?.id === app.id)
    if (same) { if (!same.name.includes(name)) same.name = `${same.name} & ${name}`; continue }
    if (app) taken.add(app.id)
    const levels = app && app.status !== 'pending' ? applicationLevels(appType, app, events, { baptismApps, ...membershipLive }) : []
    const cur = currentLevel(levels)
    const finished = app ? applicationFinished(appType, app, levels) : false
    rows.push({ key: p.key, name, app, missing, levels, cur, status: statusOf(app, levels, cur, finished, missing) })
  }

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3 space-y-2">
      <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Application Form Progression</p>
      <ul className="space-y-1.5">
        {rows.map((r) => {
          const open = openKey === r.key
          const changes = pendingChanges(r.app)
          return (
            <li key={r.key} className="rounded-lg bg-white border border-slate-200 px-3 py-2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <span className="text-sm font-semibold text-slate-800 min-w-0 truncate max-w-full sm:max-w-[40%]">{r.name}</span>
                <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full border whitespace-nowrap ${r.status.cls}`}>{r.status.label}</span>
                {r.levels.length > 0 && <span className="min-w-0 flex-1"><StageProgress levels={r.levels} cur={r.cur} /></span>}
                {!r.levels.length && r.status.detail && <span className="text-xs text-slate-500 flex-1">{r.status.detail}</span>}
                <span className="flex items-center gap-3 ml-auto">
                  {r.levels.length > 0 && (
                    <button type="button" aria-expanded={open} onClick={() => setOpenKey(open ? null : r.key)}
                      className="text-xs font-bold text-indigo-700 hover:underline whitespace-nowrap">{open ? 'Hide stages ▴' : 'View stages ▾'}</button>
                  )}
                  {/* Marriage: suggested changes are accepted / rejected right here. */}
                  {appType === 'marriage' && rights.canCaring && changes > 0 && (
                    <button type="button" aria-expanded={reviewKey === r.key} onClick={() => setReviewKey(reviewKey === r.key ? null : r.key)}
                      className="text-xs font-bold text-violet-700 hover:underline whitespace-nowrap">
                      {reviewKey === r.key ? 'Hide review ▴' : `Review change${changes > 1 ? 's' : ''} (${changes}) ▾`}
                    </button>
                  )}
                  {r.app && onOpenProfile && (
                    <button type="button" onClick={() => onOpenProfile(r.app, r.name)}
                      className="text-xs font-bold text-violet-700 hover:underline whitespace-nowrap">
                      {changes && !(appType === 'marriage' && rights.canCaring) ? `Review change${changes > 1 ? 's' : ''} →` : 'Open application →'}
                    </button>
                  )}
                </span>
              </div>
              {reviewKey === r.key && r.app && (
                <MarriageChangeReview app={r.app} canDecide={!!rights.canCaring} by={rights.by || ''} className="mt-2.5" />
              )}
              {open && (
                <div className="mt-2.5 pt-2.5 border-t border-slate-100">
                  {appType === 'marriage' && rights.canCaring ? (
                    <MarriagePipelineTracker app={r.app} events={events} compact by={rights.by || ''} baptismApps={baptismApps} {...membershipLive}
                      rights={{ canCaring: !!rights.canCaring, canDecide: !!rights.canDecide }} />
                  ) : (
                    <StageList levels={r.levels} cur={r.cur} />
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

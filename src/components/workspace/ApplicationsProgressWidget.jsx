import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ChevronDown } from 'lucide-react'
import {
  subscribeApplicationsByStatus, subscribeCaringEvents, withholdApplication, cancelApplication, getPCSEntryById,
} from '../../services/firestore'
import { APPLICATION_TYPES, APPLICATION_TYPE_KEYS } from '../../utils/pastoralApplications'
import { applicationLevels, currentLevel, applicationFinished, applicationName, applicationLapsed } from '../../utils/applicationProgress'
import { BAPTISM_IN_PROCESS_STATUSES } from '../../utils/membershipPipeline'
import { RIBBON_BAR } from '../../constants/ribbon'
import ApplicationHoldPanel from '../caring/ApplicationHoldPanel'
import { ROW_CLS, NEXT_LEVEL, stageText, priorityBadge, stageSummaryCard } from '../../utils/applicationRow'
import { StageProgress, StageSummaryCard, StageList, RowChevron } from './applicationRowParts'
import BaptismStageActions from './BaptismStageActions'
import EventStageActions from './EventStageActions'
import MarriagePipelineTracker from '../caring/MarriagePipelineTracker'
import MarriageCompletePanel from '../caring/MarriageCompletePanel'
import { resolveMarriageStages, marriageMarkedCompleted } from '../../utils/marriagePipeline'
import useMembershipInProcessLive from '../../hooks/useMembershipInProcessLive'

// Every status an application can be in, link-sent included.
const ALL_STATUSES = ['pending', 'submitted', 'info_requested', 'declaration_requested', 'revision_requested', 'approved', 'rejected']

// One ribbon per application type, each with its own accent. Membership first;
// any type added later falls back to the last accent and is listed after these.
const RIBBON_ORDER = ['membership', 'baptism', 'dedication', 'marriage']
const ACCENTS = {
  membership: 'from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700',
  baptism: 'from-sky-600 to-cyan-600 hover:from-sky-700 hover:to-cyan-700',
  dedication: 'from-rose-500 to-pink-600 hover:from-rose-600 hover:to-pink-700',
  marriage: 'from-violet-600 to-fuchsia-600 hover:from-violet-700 hover:to-fuchsia-700',
}
const FALLBACK_ACCENT = ACCENTS.marriage
const orderedTypes = () => [
  ...RIBBON_ORDER.filter((k) => APPLICATION_TYPE_KEYS.includes(k)),
  ...APPLICATION_TYPE_KEYS.filter((k) => !RIBBON_ORDER.includes(k)),
]
const ribbonTitle = (type) => {
  const label = APPLICATION_TYPES[type]?.short || type
  return /applications?$/i.test(label) ? label : `${label} Applications`
}
const nounFor = (type) => `${(APPLICATION_TYPES[type]?.short || type).toLowerCase()} application`

const newestFirst = (a, b) => (b.app.submittedAt?.getTime?.() || b.app.createdAt?.getTime?.() || 0)
  - (a.app.submittedAt?.getTime?.() || a.app.createdAt?.getTime?.() || 0)

const fmtDate = (d) => {
  const dt = d instanceof Date ? d : d ? new Date(d) : null
  return dt && !isNaN(dt.getTime()) ? dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : ''
}



/** One application's row — same three-level accordion as the Membership Onboarding Pipeline. */
function ApplicationRow({ type, app, levels, cur, finished, events, level, onToggle, onSetLevel, rights, onHoldDone, onOpenProfile, baptismApps, membershipLive }) {
  const card = level !== 'collapsed' ? stageSummaryCard(app, levels, cur) : null
  // Baptism: the current stage's own controls, inline. In the stage card on the
  // summary level, next to the current step once the full list is open.
  // Dedication / Marriage: Approve · Request Info · Reject → Link to Event → Completed.
  // Marriage: the Senior Pastor and First Lady record their own pipeline stages too.
  const mayAct = rights?.canAct || (type === 'marriage' && (rights?.canPastor || rights?.canFirstLady))
  const actions = finished || level === 'collapsed' || !mayAct ? null
    : type === 'baptism' ? <BaptismStageActions app={app} cur={cur} events={events} rights={rights} />
    : type === 'marriage' ? (
      <div onClick={(e) => e.stopPropagation()}>
        <MarriagePipelineTracker app={app} events={events} compact by={rights.by || ''} baptismApps={baptismApps} {...membershipLive} rights={{
          canCaring: !!rights.canAct, canDecide: !!rights.canDecide, canPastor: !!rights.canPastor, canFirstLady: !!rights.canFirstLady,
        }} />
      </div>
    )
    : type === 'dedication' ? <EventStageActions type={type} app={app} cur={cur} events={events} rights={rights} />
    : null
  const badge = priorityBadge(app, cur)
  const name = applicationName(type, app)
  const chip = app.status === 'pending' ? `Link sent ${fmtDate(app.createdAt)}`.trim()
    : fmtDate(app.submittedAt) ? `Submitted ${fmtDate(app.submittedAt)}` : 'Submitted'
  const stageLabel = cur ? `${stageText(levels, cur)}: ${cur.label}` : ''
  return (
    <li className={ROW_CLS} onClick={onToggle}>
      {/* Collapsed summary: name + chip · mini progress + stage · priority badge · chevron */}
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0 sm:w-[34%] flex items-center gap-2 flex-wrap">
          <span className="font-semibold text-slate-800 text-sm truncate">{name}</span>
          <span className="text-xs text-slate-500 bg-slate-100 px-2 py-0.5 rounded-md font-normal truncate">{chip}</span>
        </div>
        <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-3">
          <StageProgress levels={levels} cur={cur} />
          {badge && <span className={`self-start sm:self-auto text-[11px] font-bold px-2 py-0.5 rounded-full border whitespace-nowrap ${badge.cls}`}>{badge.label}</span>}
        </div>
        <RowChevron level={level} name={name} />
      </div>
      <StageSummaryCard card={card} level={level} actions={level === 'summary' ? actions : null} />
      {/* Level 2: full tracker + Withhold / Cancel. Clicks inside don't change the level. */}
      {level === 'full' && (
        <div className="mt-3 pt-3 border-t border-slate-100 space-y-4 rol-accordion-slide-open cursor-default" onClick={(ev) => ev.stopPropagation()}>
          <StageList levels={levels} cur={cur} currentActions={actions} />
          {/* Founder / Senior Pastor: close an old marriage application, or undo it. */}
          {type === 'marriage' && rights?.canPastor && (
            <MarriageCompletePanel app={app} by={rights.by || ''}
              stages={resolveMarriageStages(app, events, { baptismApps, ...membershipLive })} />
          )}
          {rights?.canHold && !finished && (
            <ApplicationHoldPanel
              noun={nounFor(type)} stageLabel={stageLabel}
              // Cancel deletes the application, so not once they are baptised (certificate stages).
              canCancel={rights.canCancel && !(type === 'baptism' && levels.find((l) => l.key === 'completed')?.state === 'done')}
              onWithhold={(reason) => withholdApplication(type, app, { by: rights.by, reason, stageLabel })}
              onCancel={() => cancelApplication(type, app)}
              onDone={(kind) => onHoldDone(kind, name)}
            />
          )}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            {app.pcsEntryId && (
              <button type="button" onClick={() => onOpenProfile(app)} className="text-xs font-semibold text-indigo-700 hover:underline">
                Open PCS profile →
              </button>
            )}
            <button type="button" onClick={() => onSetLevel('summary')} className="ml-auto text-xs font-semibold text-slate-500 hover:text-slate-800">
              Show less ▴
            </button>
          </div>
        </div>
      )}
    </li>
  )
}

/** One application type's collapsible ribbon: count badge, Show completed, its rows. */
function ApplicationTypeRibbon({ type, rows, rights, events, baptismApps, membershipLive }) {
  const navigate = useNavigate()
  // Always starts collapsed (one line); opens only when clicked.
  const [open, setOpen] = useState(false)
  const [showDone, setShowDone] = useState(false)
  const [holdMsg, setHoldMsg] = useState('')
  // Each row: 'collapsed' | 'summary' | 'full' (see NEXT_LEVEL); absent = collapsed.
  const [expansion, setExpansion] = useState({})
  const levelOf = (id) => expansion[id] || 'collapsed'
  const setLevel = (id, level) => setExpansion((prev) => ({ ...prev, [id]: level }))

  const active = rows.filter((r) => !r.finished)
  const shown = rows.filter((r) => showDone || !r.finished)
    .sort((a, b) => Number(a.finished) - Number(b.finished) || newestFirst(a, b))

  const onHoldDone = (kind, name) => setHoldMsg(kind === 'withheld'
    ? `${name}'s application is withheld. Continue it from their PCS profile.`
    : `${name}'s application was cancelled.`)
  const onOpenProfile = async (app) => {
    const entry = await getPCSEntryById(app.pcsEntryId).catch(() => null)
    const q = entry?.name || applicationName(type, app)
    navigate(`/department/caring?tab=pcs&pcsSearch=${encodeURIComponent(q || '')}`)
  }

  return (
    <div className={`rounded-xl border shadow-sm overflow-hidden ${open ? 'bg-white border-slate-200' : 'border-transparent'}`}>
      <div
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); setOpen(!open) } }}
        className={`${RIBBON_BAR} cursor-pointer bg-gradient-to-r ${ACCENTS[type] || FALLBACK_ACCENT} text-white transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/80`}
      >
        <span className="flex-1 min-w-0 text-sm font-bold truncate">{ribbonTitle(type)}</span>
        <span className="flex-shrink-0 text-xs font-bold px-2.5 py-0.5 rounded-full bg-white/20 text-white">{active.length} in progress</span>
        {open && (
          <label className="hidden sm:flex flex-shrink-0 items-center gap-1.5 text-xs text-white/90 cursor-pointer" onClick={(ev) => ev.stopPropagation()}>
            <input type="checkbox" checked={showDone} onChange={(ev) => setShowDone(ev.target.checked)} className="accent-white" /> Show completed
          </label>
        )}
        <ChevronDown size={18} aria-hidden="true" className={`flex-shrink-0 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
      </div>
      {/* Phones: the "Show completed" toggle sits under the ribbon. */}
      {open && (
        <label className="sm:hidden flex items-center gap-1.5 px-4 pt-3 text-xs text-slate-500 cursor-pointer">
          <input type="checkbox" checked={showDone} onChange={(ev) => setShowDone(ev.target.checked)} /> Show completed
        </label>
      )}
      {open && holdMsg && (
        <p className="mx-3 mt-3 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 flex items-center gap-2">
          <span className="flex-1 min-w-0">{holdMsg}</span>
          <button type="button" onClick={() => setHoldMsg('')} aria-label="Dismiss" className="text-slate-400 hover:text-slate-700">×</button>
        </p>
      )}
      {!open ? null : shown.length === 0 ? (
        <p className="px-4 py-6 text-sm text-slate-400 text-center">No {ribbonTitle(type).toLowerCase()} {showDone ? '' : 'in progress '}right now.</p>
      ) : (
        <ul className="px-3 py-1">
          {shown.map((r) => (
            <ApplicationRow key={r.app.id} {...r} rights={rights} events={events} baptismApps={baptismApps} membershipLive={membershipLive}
              level={levelOf(r.app.id)}
              onToggle={() => setLevel(r.app.id, NEXT_LEVEL[levelOf(r.app.id)])}
              onSetLevel={(lv) => setLevel(r.app.id, lv)}
              onHoldDone={onHoldDone} onOpenProfile={onOpenProfile} />
          ))}
        </ul>
      )}
    </div>
  )
}

/**
 * My Workspace → application ribbons: one per application type (Baptism, Baby
 * Dedication, Marriage — Membership is the Membership Onboarding Pipeline), each
 * laid out exactly like that pipeline: collapsible ribbon, per-row dot tracker
 * ("Stage X of Y"), status badge, current-stage card, full stage list with
 * Withhold / Cancel Application. Levels come from utils/applicationProgress.js.
 * A type with nothing in progress shows no ribbon.
 *
 * `rights` = { canHold, canCancel, by } (utils/membershipPipeline.js → membershipHoldRights).
 * `only` limits it to some types.
 */
export default function ApplicationsProgressWidget({ rights = null, only = null }) {
  const [apps, setApps] = useState(() => Object.fromEntries(APPLICATION_TYPE_KEYS.map((k) => [k, []])))
  const [events, setEvents] = useState([])

  useEffect(() => {
    const unsubs = APPLICATION_TYPE_KEYS.filter((type) => !only || only.includes(type)).map((type) =>
      subscribeApplicationsByStatus(type, ALL_STATUSES, (list) => setApps((prev) => ({ ...prev, [type]: list })), () => setApps((prev) => ({ ...prev, [type]: [] }))))
    return () => unsubs.forEach((u) => u())
  }, [only?.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => subscribeCaringEvents(setEvents, () => setEvents([])), [])
  // Baptism Applications in process → Marriage Stage 1 ("Baptism in process").
  const [baptismApps, setBaptismApps] = useState([])
  const wantsMarriage = !only || only.includes('marriage')
  useEffect(() => {
    if (!wantsMarriage) return
    return subscribeApplicationsByStatus('baptism', BAPTISM_IN_PROCESS_STATUSES, setBaptismApps, () => setBaptismApps([]))
  }, [wantsMarriage])
  // Membership Applications / onboarding pipelines → Marriage Stage 2 ("Membership is in process").
  const membershipLive = useMembershipInProcessLive(wantsMarriage)

  const byType = useMemo(() => Object.fromEntries(APPLICATION_TYPE_KEYS.map((type) => [type, (apps[type] || [])
    // Withheld applications stay out until "Continue Application" on the PCS profile.
    .filter((app) => !app.withheld && !applicationLapsed(type, app))
    .map((app) => {
      const levels = applicationLevels(type, app, events, { baptismApps, ...membershipLive })
      return { type, app, levels, cur: currentLevel(levels), finished: applicationFinished(type, app, levels) }
    })])), [apps, events, baptismApps, membershipLive])

  // A ribbon only for types with something in progress.
  const types = orderedTypes()
    .filter((type) => !only || only.includes(type))
    .filter((type) => byType[type]?.some((r) => !r.finished
      // The Founder / Senior Pastor can still reach (and undo) ones they marked completed.
      || (type === 'marriage' && rights?.canPastor && marriageMarkedCompleted(r.app))))
  if (!types.length) return null
  return (
    <div className="flex flex-col gap-2">
      {types.map((type) => <ApplicationTypeRibbon key={type} type={type} rows={byType[type]} rights={rights} events={events} baptismApps={baptismApps} membershipLive={membershipLive} />)}
    </div>
  )
}

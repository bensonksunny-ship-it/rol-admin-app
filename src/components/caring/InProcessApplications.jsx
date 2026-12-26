import { useEffect, useState } from 'react'
import { subscribeMarriageApplicationsForEntry } from '../../services/firestore'
import { pendingChangeRequests } from '../../utils/marriageCouple'
import { resolveMarriageStages, currentMarriageStage, marriageMarkedCompleted, MARRIAGE_STAGE_COUNT } from '../../utils/marriagePipeline'
import { resolveBaptismStages } from '../../utils/baptismProgress'
import { BAPTISM_IN_PROCESS_LABEL, currentStage, MEMBERSHIP_STAGES } from '../../utils/membershipPipeline'
import { formatShortDate } from '../../utils/date'
import BaptismStageTracker from './BaptismStageTracker'
import LinkedEventCard from './LinkedEventCard'

// PCS profile → "Applications in Process" (Dec 2026, user's call): every application
// still in process (Marriage in Process, Baptism is in process) sits in one area, each
// as the same amber / rose card (header pill, status, review badge, Stage X of Y,
// progress bar, View Application · Track Progress). Names only; no internal ids.

const STATUS_CLS = {
  warn: 'bg-red-50 text-red-700 border-red-200',
  pending: 'bg-amber-50 text-amber-800 border-amber-200',
  ok: 'bg-emerald-50 text-emerald-700 border-emerald-200',
}
const BTN = 'min-h-[36px] px-3 rounded-lg text-xs font-bold border transition-colors disabled:opacity-45 disabled:cursor-not-allowed'

/** The shared card. `trackContent` renders inline under Track Progress when no `onTrack` is given. */
export function InProcessCard({
  title, status, reviewCount = 0, stage, detail, onView, viewLabel = 'View Application',
  onTrack, trackContent, disabled = false, disabledTitle = '', children,
}) {
  const [open, setOpen] = useState(false)
  const pct = stage?.total ? Math.round((stage.done / stage.total) * 100) : 0
  return (
    <div className="min-w-0 rounded-xl border border-amber-200 bg-gradient-to-br from-amber-50 to-rose-50 px-3 py-2.5 space-y-2">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="inline-flex items-center gap-1.5 text-xs font-bold px-2.5 py-1 rounded-full bg-rose-600 text-white shadow-sm">
          <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />{title}
        </span>
        {status && <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${STATUS_CLS[status.tone] || STATUS_CLS.pending}`}>{status.label}</span>}
        {reviewCount > 0 && (
          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-violet-600 text-white">
            {reviewCount} change{reviewCount > 1 ? 's' : ''} to review
          </span>
        )}
      </div>
      {stage && (
        <div className="space-y-1">
          <p className="text-[11px] font-semibold text-slate-700">
            {stage.n ? `Stage ${stage.n} of ${stage.total}` : `All ${stage.total} stages complete`}
            {stage.label && <span className="font-normal text-slate-500"> · {stage.label}</span>}
          </p>
          <div className="h-1.5 rounded-full bg-white/80 border border-amber-100 overflow-hidden">
            <div className="h-full rounded-full bg-rose-500 transition-[width] duration-500" style={{ width: `${pct}%` }} />
          </div>
        </div>
      )}
      {detail && <p className="text-[11px] text-slate-600 leading-snug">{detail}</p>}
      {children}
      <div className="flex flex-wrap gap-2">
        {onView && (
          <button type="button" disabled={disabled} title={disabledTitle || undefined} onClick={onView}
            className={`${BTN} bg-white text-rose-700 border-rose-200 hover:bg-rose-50`}>{viewLabel}</button>
        )}
        {(onTrack || trackContent) && (
          <button type="button" disabled={disabled && !!onTrack} title={disabledTitle || undefined} aria-expanded={onTrack ? undefined : open}
            onClick={onTrack || (() => setOpen((v) => !v))}
            className={`${BTN} bg-rose-600 text-white border-rose-600 hover:bg-rose-700`}>
            {onTrack ? 'Track Progress' : open ? 'Hide Progress' : 'Track Progress'}
          </button>
        )}
      </div>
      {!onTrack && open && trackContent}
    </div>
  )
}

/** Marriage in Process: the person's latest marriage application and its 13-stage pipeline. */
export function MarriageInProcessCard({ pcsEntryId, events = [], proposedDate = '', partnerLabel = '', partnerName = '', disabled = false, disabledTitle = '', onView, onTrack, onInitiate }) {
  const [apps, setApps] = useState(null)
  useEffect(() => subscribeMarriageApplicationsForEntry(pcsEntryId, setApps, () => setApps([])), [pcsEntryId])
  const latest = (apps || []).find((a) => a.status !== 'rejected') || null
  const detail = [proposedDate && `Proposed date ${formatShortDate(proposedDate)}`, partnerName && `${partnerLabel || 'Partner'}: ${partnerName}`].filter(Boolean).join(' · ')
  if (apps === null) return null
  if (!latest) {
    return (
      <InProcessCard title="Marriage in Process" status={{ label: 'No application yet', tone: 'pending' }}
        detail={[detail, !onInitiate && 'The application opens once both partners are on the Marriage event (Caring → Events).'].filter(Boolean).join(' · ')
          || 'On a Marriage event; the application has not been opened yet.'}
        onView={onInitiate} viewLabel="Initiate Marriage Application" disabled={disabled} disabledTitle={disabledTitle} />
    )
  }
  const expired = latest.status === 'pending' && latest.expiresAt && latest.expiresAt < new Date()
  const status = marriageMarkedCompleted(latest) ? { label: 'Application completed', tone: 'ok' }
    : latest.withheld ? { label: 'Withheld', tone: 'warn' }
    : expired ? { label: 'Link expired', tone: 'warn' }
    : latest.status === 'pending' ? { label: 'Link sent', tone: 'pending' }
    : latest.status === 'info_requested' ? { label: 'Info requested', tone: 'pending' }
    : latest.status === 'approved' ? { label: 'Approved', tone: 'ok' } : { label: 'Submitted', tone: 'ok' }
  const stages = resolveMarriageStages(latest, events)
  const cur = currentMarriageStage(stages)
  return (
    <InProcessCard title="Marriage in Process" status={status}
      reviewCount={(apps || []).reduce((sum, a) => sum + pendingChangeRequests(a).length, 0)}
      stage={{ n: cur?.n || 0, total: MARRIAGE_STAGE_COUNT, label: cur?.label || '', done: stages.filter((s) => s.finished).length }}
      detail={detail} onView={onView} onTrack={onTrack} disabled={disabled} disabledTitle={disabledTitle} />
  )
}

/** Baptism is in process: the active baptism application (9 stages) and/or its scheduled baptism. */
export function BaptismInProcessCard({ app, events = [], scheduledEvent = null, scheduledDate = '', person, onView, disabled = false, disabledTitle = '' }) {
  const stages = app ? resolveBaptismStages(app, events) : []
  const cur = stages.find((s) => s.state !== 'done') || null
  const ev = scheduledEvent
  const expired = app?.status === 'pending' && app.expiresAt instanceof Date && app.expiresAt < new Date()
  const status = !app ? { label: 'No application', tone: 'pending' }
    : expired ? { label: 'Link expired', tone: 'warn' }
    : app.status === 'pending' ? { label: 'Link sent', tone: 'pending' }
    : app.status === 'info_requested' ? { label: 'Info requested', tone: 'pending' }
    : app.status === 'approved' || ev ? { label: 'Approved', tone: 'ok' } : { label: 'Submitted', tone: 'ok' }
  const date = ev?.date || scheduledDate
  const detail = ev || scheduledDate
    ? `Baptism scheduled${date ? ` · ${formatShortDate(date)}` : ''} · Baptised once the event is marked Completed`
    : app && app.status !== 'pending' ? 'Application submitted · eligible for membership application' : ''
  return (
    <InProcessCard title={BAPTISM_IN_PROCESS_LABEL} status={status}
      stage={app ? { n: cur?.n || 0, total: stages.length, label: cur?.label || '', done: stages.filter((s) => s.state === 'done').length } : null}
      detail={detail} onView={onView} viewLabel={app ? 'View Application' : 'Baptism Application'} disabled={disabled} disabledTitle={disabledTitle}
      trackContent={(app || ev) && (
        <div className="space-y-2">
          {app && <BaptismStageTracker app={app} events={events} />}
          {ev && <LinkedEventCard type="baptism" app={app} pcsEntryId={person?.id} person={person} />}
        </div>
      )} />
  )
}

/** Membership in Process: the 8-stage Membership Onboarding Pipeline (stages resolved by PcsTab). */
// trackContent: the full 8-stage tracker, opened inline by Track Progress (PCS hides
// its Membership section while this card shows, so it isn't shown twice).
export function MembershipInProcessCard({ stages = [], application = null, onView, onTrack, trackContent, disabled = false, disabledTitle = '' }) {
  const cur = currentStage(stages)
  const s = application?.status
  const expired = s === 'pending' && application.expiresAt instanceof Date && application.expiresAt < new Date()
  const status = !application ? { label: 'Form not sent', tone: 'pending' }
    : expired ? { label: 'Link expired', tone: 'warn' }
    : s === 'pending' ? { label: 'Link sent', tone: 'pending' }
    : s === 'declaration_requested' ? { label: 'Declaration requested', tone: 'pending' }
    : s === 'revision_requested' ? { label: 'Correction requested', tone: 'pending' }
    : s === 'info_requested' ? { label: 'Info requested', tone: 'pending' }
    : s === 'rejected' ? { label: 'Not approved', tone: 'warn' }
    : s === 'approved' ? { label: 'Approved', tone: 'ok' } : { label: 'Submitted', tone: 'ok' }
  const baptism = stages.find((x) => x.key === 'baptism')
  const detail = [cur?.publicDetail || '', baptism?.inProcess ? `${BAPTISM_IN_PROCESS_LABEL}; certificate & card wait for it` : ''].filter(Boolean).join(' · ')
  return (
    <InProcessCard title="Membership in Process" status={status}
      stage={{ n: cur?.n || 0, total: MEMBERSHIP_STAGES.length, label: cur?.label || '', done: stages.filter((x) => x.done).length }}
      detail={detail} onView={onView} viewLabel={application ? 'View Application' : 'Membership Application & QR'}
      onTrack={trackContent ? undefined : onTrack} trackContent={trackContent} disabled={disabled} disabledTitle={disabledTitle} />
  )
}

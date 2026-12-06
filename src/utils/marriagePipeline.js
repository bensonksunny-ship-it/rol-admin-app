// Marriage Lifecycle Pipeline — 13 sequential stages for one marriage application,
// like the Membership Onboarding Pipeline. Stored on the marriage application doc
// (marriage_applications/{token}):
//
//   pipeline: {
//     facts:  { baptised, partnerBaptised, member, partnerMember, partnerInPcs, sig } — PCS mirror
//             + baptismInProcess / partnerBaptismInProcess (a submitted Baptism
//               Application in the app — counts for Stage 1, like the membership rule)
//     stages: { <key>: { status: 'completed' | 'waived' | 'deferred', completedAt, by, …extra } }
//   }
//
// Auto stages read live records (PCS facts mirrored by staff screens, the form, the
// Caring events, the Cell Leader's endorsement), so they can't drift; the others are
// recorded by staff, strictly in order, gated by role (stageBlockReason). Names shown
// on forms / banns / certificate are Official Names; no internal ids are displayed.
import { isBaptismInProcess } from './membershipPipeline'
import { eventForApplication } from './pastoralApplications'

export const MARRIAGE_STAGES = [
  { key: 'baptism',          n: 1,  label: 'Baptism',                 who: 'decide', auto: true,
    detail: 'Baptism on PCS (both partners when both are on PCS)' },
  { key: 'membership',       n: 2,  label: 'Membership',              who: 'caring', auto: true,
    detail: 'Active church membership on PCS (or verified by Caring)' },
  { key: 'application',      n: 3,  label: 'Application',             auto: true,
    detail: 'On a Marriage event, form submitted, suggested changes reviewed' },
  { key: 'verification',     n: 4,  label: 'Verification',            who: 'caring', action: 'Verify Documents',
    detail: 'Legal ID, baptism proof and membership checked' },
  { key: 'directorMeeting',  n: 5,  label: 'Meeting with Caring Director', who: 'decide', action: 'Record Meeting',
    detail: 'Meeting held; premarital counselling scheduled' },
  { key: 'cellLeaderSigning', n: 6, label: 'Cell Leader Signing',     who: 'caring', auto: true, action: 'Cell Leader Signature',
    detail: "The applicant's Cell Leader signs / approves the application" },
  { key: 'boardApproval',    n: 7,  label: 'Board Approval',          who: 'board', action: 'Record Board Decision',
    detail: 'Church Board review: Approved / Deferred, with remarks' },
  { key: 'firstLadyMeeting', n: 8,  label: 'Meet Up with First Lady', who: 'firstLady', action: 'Record Meet-up',
    detail: "The couple's meet-up with the First Lady" },
  { key: 'pastoralApproval', n: 9,  label: 'Pastoral Approval',       who: 'pastor', action: 'Give Pastoral Approval',
    detail: 'Final sign-off by the Senior Pastor / Officiating Minister' },
  { key: 'engagement',       n: 10, label: 'Engagement',              auto: true,
    detail: 'Marriage Engagement event (skipped when there is none)' },
  { key: 'banns',            n: 11, label: 'Banns Announcement',      who: 'caring', action: 'Record Banns',
    detail: 'Banns read on three Sundays and cleared' },
  { key: 'marriage',         n: 12, label: 'Marriage',                auto: true,
    detail: 'The Marriage event is completed' },
  { key: 'certificate',      n: 13, label: 'Certificate Issue',       who: 'caring', action: 'Issue Certificate',
    detail: 'Marriage Certificate issued and handed over' },
]
export const MARRIAGE_STAGE_COUNT = MARRIAGE_STAGES.length

export const LEGAL_ID_TYPES = ['Aadhaar', 'Passport', 'Voter ID', 'Driving Licence']
export const BOARD_DECISIONS = ['Approved', 'Deferred']

const fmt = (d) => {
  const dt = typeof d?.toDate === 'function' ? d.toDate() : d instanceof Date ? d : d ? new Date(d) : null
  return dt && !isNaN(dt.getTime()) ? dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : ''
}
const SUBMITTED = ['submitted', 'info_requested', 'approved']

/** The Marriage Engagement event carrying this application (linked id or a participant row). */
export function engagementEventFor(app, events) {
  return (events || []).find((e) => e.type === 'engagement' && e.status !== 'cancelled'
    && (e.id === app?.linkedEngagementEventId || (e.participants || []).some((p) => p.applicationId === app?.id
      || (app?.pcsEntryId && (p.pcsEntryId === app.pcsEntryId || p.spouse?.pcsEntryId === app.pcsEntryId))))) || null
}

/** The Marriage event of this application (linked id, else a participant row). */
export function marriageEventFor(app, events) {
  return (events || []).find((e) => e.type === 'marriage' && e.id === app?.linkedEventId) || eventForApplication(app, events)
}

/**
 * Every stage of one application, in order:
 * [{ ...stage, state: 'done' | 'waived' | 'skipped' | 'current' | 'blocked' | 'waiting', finished, note, rec }].
 * `events` = Caring events (for the Marriage / Engagement stages).
 */
export function resolveMarriageStages(app, events = [], live = {}) {
  const stored = app?.pipeline?.stages || {}
  // Live facts (the office modal's PCS read) override the stored mirror, and live
  // Baptism Applications mark "Baptism in process" — so Stage 1 never waits for a
  // mirror write.
  const facts = { ...(app?.pipeline?.facts || {}), ...(live.facts || {}) }
  if (Array.isArray(live.baptismApps)) {
    const inProcess = (id) => !!id && live.baptismApps.some((a) => a.pcsEntryId === id && isBaptismInProcess(a))
    if (inProcess(app?.pcsEntryId)) facts.baptismInProcess = true
    if (facts.partnerInPcs && inProcess(facts.partnerPcsEntryId)) facts.partnerBaptismInProcess = true
  }
  const pendingChanges = (app?.changeRequests || []).filter((r) => r.status === 'pending').length
  const marriageEv = marriageEventFor(app, events)
  const engagementEv = engagementEventFor(app, events)
  const endorse = app?.cellLeaderEndorsement || {}
  const prefEng = app?.applicant?.preferredEngagementDate || app?.prefill?.preferredEngagementDate || ''

  const auto = {
    baptism: () => {
      if (stored.baptism?.status === 'waived') return { state: 'waived', note: `Waived${stored.baptism.reason ? `: ${stored.baptism.reason}` : ''}` }
      const meOk = facts.baptised || facts.baptismInProcess
      const partnerOk = !facts.partnerInPcs || facts.partnerBaptised || facts.partnerBaptismInProcess
      if (meOk && partnerOk) {
        const inProcess = (!facts.baptised && facts.baptismInProcess) || (facts.partnerInPcs && !facts.partnerBaptised && facts.partnerBaptismInProcess)
        if (inProcess) return { state: 'done', inProcess: true, note: 'Baptism in process (application submitted)' }
        return { state: 'done', note: facts.partnerInPcs ? 'Both baptised (PCS)' : 'Baptised (PCS) · partner checked at Verification' }
      }
      return { state: 'open', note: !meOk ? 'No baptism on PCS' : 'Partner has no baptism on PCS' }
    },
    membership: () => {
      if (facts.member) return { state: 'done', note: 'Active member (PCS)' }
      if (stored.membership?.status === 'completed') return { state: 'done', note: `Verified by Caring${stored.membership.note ? `: ${stored.membership.note}` : ''}` }
      return { state: 'open', note: 'Not a member on PCS — start the Membership Process, or verify' }
    },
    application: () => {
      if (!app?.linkedEventId && !marriageEv) return { state: 'open', note: 'Add the couple to a Marriage event first' }
      if (!SUBMITTED.includes(app?.status)) return { state: 'open', note: app?.status === 'pending' ? 'Link sent — form not submitted yet' : '' }
      if (pendingChanges) return { state: 'open', note: `${pendingChanges} suggested change${pendingChanges > 1 ? 's' : ''} to review` }
      return { state: 'done', note: fmt(app.submittedAt) ? `Submitted ${fmt(app.submittedAt)}` : 'Submitted' }
    },
    cellLeaderSigning: () => endorse.status === 'endorsed'
      ? { state: 'done', note: `${endorse.method === 'digital' ? 'Signed digitally' : 'Signed'}${endorse.leaderName ? ` by ${endorse.leaderName}` : ''}${fmt(endorse.at) ? ` · ${fmt(endorse.at)}` : ''}` }
      : { state: 'open', note: app?.cellLeaderRequest?.status === 'Requested' ? 'Sent to the Cell Leader — waiting' : '' },
    engagement: () => {
      if (!engagementEv && !prefEng) return { state: 'skipped', note: 'Not applicable — no engagement event' }
      if (!engagementEv) return { state: 'open', note: `Preferred ${fmt(prefEng)} — create the Engagement event` }
      if (engagementEv.status === 'completed') return { state: 'done', note: [engagementEv.batchCode, fmt(engagementEv.date)].filter(Boolean).join(' · ') }
      return { state: 'open', note: [engagementEv.batchCode, fmt(engagementEv.date) ? `on ${fmt(engagementEv.date)}` : 'date to be fixed'].filter(Boolean).join(' · ') }
    },
    marriage: () => {
      if (!marriageEv) return { state: 'open', note: 'No Marriage event' }
      const where = [marriageEv.batchCode, fmt(marriageEv.date), marriageEv.venue].filter(Boolean).join(' · ')
      return marriageEv.status === 'completed' ? { state: 'done', note: where } : { state: 'open', note: where ? `Scheduled: ${where}` : 'Scheduled' }
    },
  }
  const manualNote = (key, rec) => {
    if (!rec) return ''
    if (key === 'boardApproval') return [rec.decision, fmt(rec.date), rec.remarks].filter(Boolean).join(' · ')
    if (key === 'directorMeeting') return [fmt(rec.date), rec.counsellorName && `Counsellor: ${rec.counsellorName}`].filter(Boolean).join(' · ')
    if (key === 'firstLadyMeeting') return fmt(rec.date) ? `Met ${fmt(rec.date)}` : ''
    if (key === 'banns') return (rec.sundays || []).filter(Boolean).map(fmt).join(', ')
    if (key === 'certificate') return [rec.certificateNo, fmt(rec.issuedAt), rec.handedTo && `to ${rec.handedTo}`].filter(Boolean).join(' · ')
    if (key === 'pastoralApproval') return [rec.approvedBy && `by ${rec.approvedBy}`, fmt(rec.completedAt)].filter(Boolean).join(' · ')
    return fmt(rec.completedAt)
  }

  let currentFound = false
  return MARRIAGE_STAGES.map((s) => {
    const rec = stored[s.key] || null
    let r
    if (auto[s.key]) r = auto[s.key]()
    else if (rec?.status === 'completed') r = { state: 'done', note: manualNote(s.key, rec) }
    else if (rec?.status === 'deferred') r = { state: 'open', blocked: true, note: `Deferred · ${manualNote(s.key, rec)}` }
    // Saved but not finished yet (meeting booked, banns partly read).
    else if (rec?.status === 'scheduled') r = { state: 'open', note: rec.date ? `Scheduled ${fmt(rec.date)}` : (manualNote(s.key, rec) ? `In progress · ${manualNote(s.key, rec)}` : 'In progress') }
    else r = { state: 'open', note: '' }
    const finished = ['done', 'waived', 'skipped'].includes(r.state)
    let state = r.state
    if (!finished) {
      state = currentFound ? 'waiting' : (r.blocked || app?.status === 'rejected' ? 'blocked' : 'current')
      currentFound = true
    }
    return { ...s, state, finished, note: r.note || '', rec }
  })
}

export const currentMarriageStage = (stages) => stages.find((s) => !s.finished) || null

/** "Stage 4 of 13: Verification" / "All 13 stages complete". */
export function marriageStageSummary(stages) {
  const cur = currentMarriageStage(stages)
  return cur ? `Stage ${cur.n} of ${MARRIAGE_STAGE_COUNT}: ${cur.label}` : `All ${MARRIAGE_STAGE_COUNT} stages complete`
}

/**
 * Who may act: `rights` = { canCaring, canDecide (Caring Director), canPastor (Founder /
 * Senior Pastor), canFirstLady }. Returns '' when allowed, else the reason.
 */
export function marriageRoleBlock(stage, rights = {}) {
  const { canCaring, canDecide, canPastor, canFirstLady } = rights
  switch (stage.who) {
    case 'pastor': return canPastor ? '' : 'Only the Senior Pastor can give Pastoral Approval.'
    case 'decide': return canDecide || canPastor ? '' : 'Only the Caring Director (or Senior Pastor) can record this.'
    case 'board': return canDecide || canPastor ? '' : 'Only the Caring Director or Senior Pastor can record the Board decision.'
    case 'firstLady': return canFirstLady || canCaring || canPastor ? '' : 'Only the First Lady or the Caring team can record this.'
    case 'caring': return canCaring || canPastor ? '' : 'Only the Caring team can update this stage.'
    default: return ''
  }
}

/** Can the current stage be acted on now? '' when yes, else why not. */
export function marriageStageBlock(stage, stages, rights) {
  const cur = currentMarriageStage(stages)
  // The baptism window and the membership check sit on auto stages but open as actions.
  if (!cur || cur.key !== stage.key) return 'Complete the earlier stages first.'
  if (stage.key === 'application' || stage.key === 'engagement' || stage.key === 'marriage') return 'Completes automatically from the form and Caring → Events.'
  return marriageRoleBlock(stage, rights)
}

/** The last manually recorded stage that can be undone (nothing after it recorded). */
export function undoableMarriageStage(stages) {
  const recorded = stages.filter((s) => s.rec && ['completed', 'waived', 'deferred'].includes(s.rec.status))
  const last = recorded[recorded.length - 1]
  if (!last) return null
  const later = stages.filter((s) => s.n > last.n && s.rec)
  return later.length ? null : last.key
}

/** Levels for My Workspace → Marriage Applications ribbon (applicationLevels). */
export function marriageApplicationLevels(app, events, live = {}) {
  return resolveMarriageStages(app, events, live).map((s) => ({
    key: s.key, label: s.label,
    state: s.finished ? 'done' : s.state === 'blocked' ? 'blocked' : s.state === 'current' ? 'current' : 'waiting',
    note: s.state === 'waived' ? 'Waived' : s.state === 'skipped' ? 'Not applicable' : s.note,
  }))
}

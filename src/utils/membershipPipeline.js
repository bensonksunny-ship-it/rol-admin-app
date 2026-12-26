// Membership Onboarding Pipeline — 8 sequential milestones for a PCS person who
// wants to become a church member. Started by "+ Initiate Membership Process" on
// the PCS profile; stored on the caring_pcs entry as `membershipPipeline`:
//
//   membershipPipeline: {
//     status: 'in_progress' | 'completed', startedAt, startedBy, completedAt?,
//     stages: { <manual stage key>: { status: 'completed', completedAt, by, …extra } }
//   }
//
// Stages 1–3 are never stored — they're read live from existing records (cell
// roster, baptism record, submitted membership application), so they can't drift
// from the truth. Stages 4–8 are one-click by staff, strictly in order, gated by
// role (see canAdvanceStage).

export const MEMBERSHIP_STAGES = [
  { key: 'cellMembership',           n: 1, label: 'Cell Membership',        detail: 'Active member of an assigned cell group', auto: true, publicDetail: 'You are part of a cell group' },
  { key: 'baptism',                  n: 2, label: 'Water Baptism',          detail: 'Baptism recorded (in-house or external)', auto: true, publicDetail: 'Your water baptism is on record' },
  { key: 'applicationSubmitted',     n: 3, label: 'Application',            detail: 'Membership form submitted with verified legal name', auto: true, publicDetail: 'Your membership form was received' },
  { key: 'verification',             n: 4, label: 'Verification',           detail: 'Documents & ID checked by the office', publicDetail: 'The church office is checking your baptism certificate and ID',
    action: 'Mark Verified', who: 'caring' },
  { key: 'cellLeaderApproval',       n: 5, label: 'Cell Leader Approval',   detail: 'The cell leader calls the applicant and approves on their My Workspace', publicDetail: 'Waiting for sign-off from your Cell Leader',
    action: 'Notify Cell Leader', who: 'caring' },
  { key: 'membershipInterview',      n: 6, label: 'Membership Interview',   detail: 'Pastoral / leadership interview held', publicDetail: 'A short membership interview with the pastoral team',
    action: 'Mark Interview Complete', who: 'caring' },
  { key: 'pastoralApproval',         n: 7, label: 'Pastoral Approval',      detail: 'Final clearance by the Senior Pastor', publicDetail: 'Final clearance from the Senior Pastor',
    action: 'Give Pastoral Approval', who: 'pastor' },
  { key: 'certificateAndCardIssued', n: 8, label: 'Certificate & Card',     detail: 'Membership certificate and card issued', publicDetail: 'Your membership certificate and card are issued',
    action: 'Issue Certificate & Card', who: 'caring' },
]

export const MANUAL_STAGE_KEYS = MEMBERSHIP_STAGES.filter((s) => !s.auto).map((s) => s.key)

/**
 * "Baptism in process": the person has a Baptism Application in the app that was
 * submitted (or is under review / approved) but the baptism itself isn't recorded
 * yet. That makes them eligible to apply for membership; only the Certificate &
 * Card (Stage 8) waits for the baptism to be recorded.
 */
export const BAPTISM_IN_PROCESS_STATUSES = ['submitted', 'info_requested', 'approved']
export const BAPTISM_IN_PROCESS_LABEL = 'Baptism is in process'
export const isBaptismInProcess = (app) => !!app && !app.withheld && BAPTISM_IN_PROCESS_STATUSES.includes(app.status)

const isoDay = (d) => {
  const dt = d instanceof Date ? d : d ? new Date(d) : null
  return dt && !isNaN(dt.getTime()) ? `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}` : ''
}

/**
 * Does the baptism on a profile count as done? Dec 2026, user's rule: someone whose
 * baptism is in process (an open Baptism Application, or on a Baptism event not yet
 * Completed) is Baptised only once that event is marked Completed. A Yes / date /
 * church on their profile then counts only when it's clearly an earlier baptism:
 * dated before the application was made, not the scheduled event's date, not in the
 * future. `completedEvent` = a Completed Baptism event they're on (always counts).
 */
export function baptismOnRecord(profile, { inProcessApps = [], scheduledEvent = null, completedEvent = null } = {}) {
  const p = profile || {}
  const recorded = String(p.baptised || '').toLowerCase() === 'yes' || !!(p.baptismDate || p.baptismChurch || p.baptismPlace)
  if (!recorded) return false
  if (completedEvent) return true
  const apps = (inProcessApps || []).filter(isBaptismInProcess)
  if (!scheduledEvent && !apps.length) return true
  // baptismEventId is written by a Completed Baptism event — unless it's this scheduled one.
  if (p.baptismEventId) return p.baptismEventId !== scheduledEvent?.id
  const date = String(p.baptismDate || '').slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
  if (scheduledEvent && date === scheduledEvent.date) return false
  if (date > isoDay(new Date())) return false
  const started = apps.map((a) => isoDay(a.createdAt)).filter(Boolean).sort()[0]
  return !(started && date >= started)
}

export const hasMembershipPipeline = (entry) => !!entry?.membershipPipeline?.startedAt

/** Withheld = paused by staff (Withhold Application); every stage is kept and
 *  "Continue Application" on the PCS profile puts it back in the pipeline. */
export const isMembershipWithheld = (entry) => entry?.membershipPipeline?.status === 'withheld'

// Church Membership (not "on PCS": PCS also holds regular attendees who aren't
// members). Church Member = holds a membership number / status 'member';
// Church Membership in Process = an active (started, not withheld / completed)
// Membership Onboarding Pipeline. Used by Marriage Stage 2.
export const CHURCH_MEMBER_LABEL = 'Church Member'
export const CHURCH_MEMBERSHIP_IN_PROCESS_LABEL = 'Membership is in process'
export const NOT_CHURCH_MEMBER_LABEL = 'Not a Church Member'
export const MEMBERSHIP_NOT_REQUIRED_LABEL = 'Not required (partner not from our church)'
export const isChurchMember = (entry, profile = null) =>
  !!(entry?.membershipNumber || profile?.membershipNumber) || entry?.membershipStatus === 'member' || profile?.membershipStatus === 'member'

/** Member Since, 'YYYY-MM-DD' or 'YYYY' ('' = not known): the date entered on PCS, else the
 *  day the Membership Application was approved, else the day the pipeline was completed.
 *  Shared by the Church Members table, the certificate and the ID card. */
export const memberSinceOf = (entry, app = null) => {
  if (entry?.memberSince) return String(entry.memberSince)
  const raw = (app?.status === 'approved' && app.decidedAt) || entry?.membershipPipeline?.completedAt
  const d = raw ? new Date(raw) : null
  if (!d || isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** A Membership Application that was initiated (link sent) or submitted and is still
 *  live — not withheld, rejected or cancelled. */
export const isMembershipApplicationInitiated = (app) =>
  !!app && !app.withheld && !['rejected', 'cancelled', 'withdrawn'].includes(app.status)

/**
 * Church Membership in process — any of: an active Membership Onboarding Pipeline on
 * PCS, "Membership – In Progress" on PCS (membershipStatus 'applying'), or an initiated /
 * submitted Membership Application (`apps`, this person's applications).
 */
export const isChurchMembershipInProcess = (entry, profile = null, apps = null) => {
  if (isChurchMember(entry, profile)) return false
  if (hasMembershipPipeline(entry) && !isMembershipWithheld(entry) && entry?.membershipPipeline?.status !== 'completed') return true
  if (entry?.membershipStatus === 'applying' || profile?.membershipStatus === 'applying') return true
  return (apps || []).some(isMembershipApplicationInitiated)
}

const normName = (v) => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ')
const normPhone = (v) => String(v || '').replace(/\D/g, '').slice(-10)
/** The Membership Applications that belong to one person: by PCS entry / visitor id,
 *  else by normalized name + contact (phone or email). */
export function membershipAppsForPerson(apps, person = {}) {
  const { pcsEntryId, visitorId, name, phone, email } = person
  const n = normName(name), p = normPhone(phone), e = normName(email)
  return (apps || []).filter((a) => {
    if (pcsEntryId && a.pcsEntryId === pcsEntryId) return true
    if (visitorId && a.visitorId === visitorId) return true
    if (!n) return false
    const ap = a.applicant || {}, pre = a.prefill || {}
    const src = ap.firstName || ap.lastName ? ap : pre
    const aName = normName([src.firstName, src.middleName, src.lastName].filter(Boolean).join(' ') || ap.name || pre.name)
    if (aName !== n) return false
    const aPhone = normPhone(ap.phone || pre.phone)
    const aEmail = normName(ap.email || pre.email)
    return (p && aPhone === p) || (e && aEmail === e)
  })
}

/**
 * Who may Withhold / Cancel / Continue a membership application: the Founder, the
 * Senior Pastor, Caring staff, the First Lady and SP Office. Cancelling deletes the
 * application, so — like withdrawing one — it is held back from the Caring Assistant.
 * `ctx` = { isFounder, isSeniorPastor, canCaring, isCaringAssistantOnly }.
 */
export function membershipHoldRights(userProfile, ctx = {}) {
  const depts = new Set([
    ...(userProfile?.positions || []).map((p) => p?.department),
    ...(userProfile?.departments || []),
  ].filter(Boolean))
  const canHold = !!(ctx.isFounder || ctx.isSeniorPastor || ctx.canCaring || depts.has('First Lady') || depts.has('SP Office'))
  return { canHold, canCancel: canHold && !ctx.isCaringAssistantOnly }
}

/**
 * Every stage's state for one person. `facts` = { hasCell, baptised, baptismInProcess, application }
 * where application is their latest membership application (any status) and
 * baptismInProcess = a submitted Baptism Application (isBaptismInProcess), which
 * clears Stage 2 provisionally (`inProcess: true`).
 * Returns [{ ...stage, done, completedAt, by, extra }], in order.
 */
export function resolveMembershipStages(entry, { hasCell, baptised, baptismInProcess = false, application } = {}) {
  const stored = entry?.membershipPipeline?.stages || {}
  const appDone = !!application && ['submitted', 'info_requested', 'approved'].includes(application.status)
  const auto = {
    cellMembership: { done: !!hasCell },
    baptism: { done: !!baptised || !!baptismInProcess, inProcess: !baptised && !!baptismInProcess, note: !baptised && baptismInProcess ? BAPTISM_IN_PROCESS_LABEL : '' },
    applicationSubmitted: { done: appDone, completedAt: appDone ? application.submittedAt : null },
  }
  return MEMBERSHIP_STAGES.map((s) => {
    if (s.auto) return { ...s, ...auto[s.key] }
    const rec = stored[s.key]
    return { ...s, done: rec?.status === 'completed', completedAt: rec?.completedAt || null, by: rec?.by || '', extra: rec || {} }
  })
}

/** The first stage not yet done (null when all 8 are). */
export const currentStage = (stages) => stages.find((s) => !s.done) || null

/** "Stage 4 of 8: Verification Pending" / "All 8 stages complete". */
export function stageSummary(stages) {
  const cur = currentStage(stages)
  return cur ? `Stage ${cur.n} of 8: ${cur.label} Pending` : 'All 8 stages complete'
}

/**
 * Can this user complete this stage now? Only the current stage, only when every
 * earlier one is done, and only the right role: Pastoral Approval → Founder /
 * Senior Pastor; everything else → Caring (who record the cell leader's paper
 * sign-off too). Returns '' when allowed, else the reason.
 */
// The First Lady signs off on the pastoral-oversight stages (Membership Interview,
// Pastoral Approval) from her My Workspace, alongside the Senior Pastor.
export const FIRST_LADY_STAGE_KEYS = ['membershipInterview', 'pastoralApproval']

export function advanceBlockReason(stage, stages, { canCaring, canPastor, canFirstLady = false }) {
  const cur = currentStage(stages)
  if (!cur || cur.key !== stage.key) return 'Complete the earlier stages first.'
  if (stage.auto) return 'Completes automatically from church records.'
  if (stage.key === 'certificateAndCardIssued' && stages.find((s) => s.key === 'baptism')?.inProcess) {
    return 'Baptism is still in process. Record the baptism before issuing the certificate & card.'
  }
  if (canFirstLady && FIRST_LADY_STAGE_KEYS.includes(stage.key)) return ''
  if (stage.who === 'pastor' && !canPastor) return 'Only the Senior Pastor can give Pastoral Approval.'
  if (stage.who === 'caring' && !canCaring) return 'Only the Caring team can update this stage.'
  return ''
}

/** Undo is allowed only for the most recently completed manual stage. */
export function undoableStageKey(stages) {
  const done = stages.filter((s) => !s.auto && s.done)
  const last = done[done.length - 1]
  if (!last) return null
  const next = stages.find((s) => s.n === last.n + 1)
  return next && next.done ? null : last.key
}

// ─── Applicant view (public QR page) ─────────────────────────────────────────
// The public page is signed-out and can't read the PCS record, so staff screens
// mirror the resolved stages onto the membership application as pipelineProgress.

const toIso = (d) => { const dt = d ? new Date(d) : null; return dt && !isNaN(dt.getTime()) ? dt.toISOString() : null }

/** Compact mirror written onto the application. `sig` changes whenever any stage does. */
export function progressMirror(stages) {
  const list = stages.map((s) => ({ key: s.key, done: !!s.done, completedAt: s.done ? toIso(s.completedAt) : null }))
  return { stages: list, sig: list.map((s) => `${s.key}:${s.done ? 1 : 0}`).join('|') }
}

/** Stages as the applicant sees them: the staff mirror when there is one, else what
 *  the submitted application itself shows (cell, baptism and the form done). */
export function stagesForApplicant(app) {
  const mirror = app?.pipelineProgress?.stages
  // 'declaration_requested' = Stage 4 sent the baptism self-declaration back: the
  // form counts as not submitted again until it is signed. Same for
  // 'revision_requested' (Stage 4 returned flagged items for correction).
  const submitted = !!app && !['pending', 'declaration_requested', 'revision_requested'].includes(app.status)
  return MEMBERSHIP_STAGES.map((s) => {
    const m = mirror?.find((x) => x.key === s.key)
    // Once the form is (re)submitted, stages 1–3 are done even if the staff mirror
    // hasn't been refreshed yet (e.g. right after the applicant signs a declaration).
    if (m) return { ...s, done: !!m.done || (submitted && s.auto), completedAt: m.completedAt || (submitted && s.key === 'applicationSubmitted' ? toIso(app?.submittedAt) : null) }
    if (s.auto) return { ...s, done: submitted, completedAt: s.key === 'applicationSubmitted' ? toIso(app?.submittedAt) : null }
    return { ...s, done: false, completedAt: null }
  })
}

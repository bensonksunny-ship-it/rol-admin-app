// Baptism Application pipeline: six stages (Dec 2026 order, user's call). The
// baptism batch is NOT a stage: it is an internal grouping Caring picks inside
// Stage 6 (needed so "Mark Completed" records the person as Baptised).
//
//   1. Baptism Application  — the candidate submits the QR form (status 'submitted').
//   2. Verification         — Caring approves (status 'approved'); Request Info / Reject here.
//   3. Cell Leader Sign Off — Caring presses "Notify Cell Leader"; the leader confirms
//                             readiness from their My Workspace ribbon →
//                             cellLeaderSignoff { status: 'completed' | 'not_ready' }.
//   4. Baptism Class        — Caring ticks "Class attended" → classAttended { at, by };
//                             this opens Stage 5 in the applicant's own link.
//   5. Confirmation (Exam)  — inside /baptism-apply?token=…: Proceed to Exam → Caring
//                             approves the start → one of three question sets →
//                             submitted, result pending → Caring approves & releases it.
//   6. Baptism              — linked to a baptism batch, done only when that event is
//                             marked Completed; until then "Baptism is in process".
//
// Every stage is worked out from the record, so applications made under the older
// order (…Approval → Batch → Exam → Baptised) land on these stages on their own. A
// passed exam or a completed baptism counts as the class having been attended.
// Stage 6 reads the Caring event: pass `events` where they're loaded.
import { scoreLegacyExam } from '../constants/baptismExam'

export const BAPTISM_STAGES = [
  { key: 'application', n: 1, label: 'Baptism Application' },
  { key: 'approval', n: 2, label: 'Verification' },
  { key: 'cellLeader', n: 3, label: 'Cell Leader Sign Off' },
  { key: 'class', n: 4, label: 'Baptism Class' },
  { key: 'exam', n: 5, label: 'Confirmation (Exam)' },
  { key: 'completed', n: 6, label: 'Baptism' },
]

const SUBMITTED = ['submitted', 'info_requested', 'approved']

const fmt = (d) => {
  const dt = d instanceof Date ? d : d ? new Date(d) : null
  return dt && !isNaN(dt.getTime()) ? dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : ''
}

/** The Baptism event (batch) an application is on, if the events are loaded. */
export function baptismEventFor(app, events) {
  if (!app) return null
  return (events || []).find((e) => e.type === 'baptism'
    && ((app.linkedEventId && e.id === app.linkedEventId) || (e.participants || []).some((p) => p.applicationId === app.id))) || null
}

/** Linked to a baptism batch (internal grouping used at Stage 6). */
export const baptismBatchLinked = (app, events) => !!app && (!!app.linkedEventId || !!baptismEventFor(app, events))

/**
 * The exam as it stands, or null when nothing was submitted or marked.
 *   app.exam = { attempts: [{ at, answers, setKey, score?, total?, passed? }], passed,
 *                status: 'pending' | 'released' | 'retake', resultsReleased, result? }
 * Submitting leaves status 'pending' with NO score on the record (the applicant's link
 * can read it); Caring's Approve & Release writes the score. `best` covers released
 * attempts only. Attempts without a setKey are from the earlier 10-question exam and
 * are scored from their answers. exam.manualPass = { by, at }: Caring marked it passed
 * by hand (e.g. an oral or paper exam).
 */
export function baptismExamResult(app) {
  const exam = app?.exam || {}
  const attempts = Array.isArray(exam.attempts) ? exam.attempts : []
  const manual = exam.manualPass?.at ? exam.manualPass : null
  if (!attempts.length && !manual) return null
  const scored = attempts
    .map((a) => (a.setKey ? a : { ...a, ...scoreLegacyExam(a.answers) }))
    .filter((a) => Number.isFinite(a.score))
  const best = scored.length
    ? scored.reduce((b, a) => (a.score > b.score ? a : b), scored[0])
    : { score: '—', total: '—', answers: {} }
  const pass = scored.find((a) => a.passed) || null
  const passed = !!pass || !!manual
  return {
    attempts: attempts.length, best, passed,
    pending: !passed && exam.status === 'pending',
    released: !passed && exam.status === 'released',
    retake: !passed && exam.status === 'retake',
    passedAt: pass?.at || manual?.at || '', manual: pass ? null : manual,
  }
}

/** Stage 4 done: Caring ticked "Class attended", or (older records) the exam was passed. */
export const baptismClassDone = (app) => !!app?.classAttended?.at || !!baptismExamResult(app)?.passed

/**
 * Each stage's state for one application, in pipeline order:
 * [{ key, n, label, state: 'done' | 'current' | 'waiting' | 'blocked', note }]
 * 'blocked' = not approved, or the cell leader marked them not ready yet.
 */
export function resolveBaptismStages(app, events = []) {
  const submitted = !!app && SUBMITTED.includes(app.status)
  const signoff = app?.cellLeaderSignoff
  const req = app?.cellLeaderRequest
  const cellDone = signoff?.status === 'completed'
  const notReady = signoff?.status === 'not_ready'
  const exam = baptismExamResult(app)
  const ev = baptismEventFor(app, events)
  const linked = baptismBatchLinked(app, events)
  const approved = app?.status === 'approved' || linked
  const rejected = app?.status === 'rejected'
  const completed = ev?.status === 'completed'
  const classDone = baptismClassDone(app) || completed

  const appStage = submitted || approved
    ? { state: 'done', note: 'Submitted' }
    : { state: 'current', note: app ? 'Waiting for the candidate' : 'Not started' }
  const approvalStage = approved
    ? { state: 'done', note: app.decidedBy ? `Verified by ${app.decidedBy}` : 'Verified' }
    : rejected ? { state: 'blocked', note: 'Not approved' }
    : app?.status === 'info_requested' ? { state: 'current', note: 'More info requested' }
    : submitted ? { state: 'current', note: 'Awaiting verification' }
    : { state: 'waiting', note: '' }
  const cellStage = cellDone
    ? { state: 'done', note: `Signed off${signoff.by ? ` by ${signoff.by}` : ''}` }
    : !approved ? { state: 'waiting', note: '' }
    : notReady ? { state: 'blocked', note: `Not ready yet${signoff.notes ? `: ${signoff.notes}` : ''}` }
    : req?.status === 'Requested' ? { state: 'current', note: `Sent to ${req.recipientName || req.cellLeaderName || 'the cell leader'}` }
    : { state: 'current', note: 'Cell leader not notified yet' }
  const classStage = classDone
    ? { state: 'done', note: app?.classAttended?.at ? ['Attended', fmt(app.classAttended.at)].filter(Boolean).join(' · ') : 'Attended' }
    : approved && cellDone ? { state: 'current', note: 'Class not attended yet' }
    : { state: 'waiting', note: '' }
  const examStage = exam?.manual
    ? { state: 'done', note: `Marked passed${exam.manual.by ? ` by ${exam.manual.by}` : ''}` }
    : exam?.passed
    ? { state: 'done', note: `Passed ${exam.best.score}/${exam.best.total}` }
    : completed ? { state: 'done', note: 'Baptised' }
    : classStage.state !== 'done' ? { state: 'waiting', note: '' }
    : exam?.pending ? { state: 'current', note: 'Submitted · result awaiting approval' }
    : exam?.released ? { state: 'current', note: `Result ${exam.best.score}/${exam.best.total} · below the pass mark${exam.attempts >= 2 ? ` · failed ${exam.attempts} times` : ''}` }
    : exam?.retake ? { state: 'current', note: `Re-examination ${exam.attempts} open · last ${exam.best.score}/${exam.best.total}` }
    : exam ? { state: 'current', note: `Best ${exam.best.score}/${exam.best.total} · ${exam.attempts} attempt${exam.attempts === 1 ? '' : 's'}` }
    : app?.examSet?.key ? { state: 'current', note: 'Exam started · not submitted yet' }
    : app?.examRequested ? { state: 'current', note: 'Waiting for approval to start the exam' }
    : { state: 'current', note: 'Not taken yet' }
  const doneStage = completed
    ? { state: 'done', note: fmt(ev.date) || 'Baptised' }
    : examStage.state === 'done'
    ? { state: 'current', note: linked ? (ev?.date ? `Baptism is in process · ${fmt(ev.date)}` : 'Baptism is in process') : 'Baptism date not set yet' }
    : { state: 'waiting', note: '' }

  const byKey = { application: appStage, approval: approvalStage, cellLeader: cellStage, class: classStage, exam: examStage, completed: doneStage }
  return BAPTISM_STAGES.map((s) => ({ ...s, ...byKey[s.key] }))
}

/** Application submitted — Verification (Stage 2) may go ahead. */
export const baptismReadyForApproval = (app) => resolveBaptismStages(app)[0].state === 'done'

/** "Stage 3 of 6" / "All 6 stages complete". */
export function baptismStageSummary(app, events = []) {
  const stages = resolveBaptismStages(app, events)
  const cur = stages.find((s) => s.state !== 'done')
  return cur ? `Stage ${cur.n} of ${stages.length}` : `All ${stages.length} stages complete`
}

/** The applicant's link for the exam: their own Baptism Application link (Stage 5 runs inside it). */
export const baptismExamLink = (app) => (app?.id ? `${window.location.origin}/baptism-apply?token=${app.id}` : '')

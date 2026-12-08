// Baptism Application pipeline: six stages (Dec 2026 order, user's call: the MCQ
// Exam is the second-to-last step, right before Baptised):
//
//   1. Application   — the candidate submits the QR form (status 'submitted').
//   2. Cell Leader   — Caring presses "Notify Cell Leader"; the leader confirms baptism
//                      readiness (after a shared cell meeting) from a ribbon on their
//                      My Workspace → cellLeaderSignoff { status: 'completed' | 'not_ready' }.
//   3. Approval      — Caring approves (status 'approved'); needs stages 1–2.
//   4. Baptism Batch — linked to a Baptism event (linkedEventId / participant row).
//   5. MCQ Exam      — opens once linked to a batch; the candidate takes it on
//                      /baptism-exam?token=… → exam { attempts: [...], passed }.
//   6. Baptised      — done only when the Baptism event is marked Completed; until
//                      then the person is "Baptism is in process".
//
// Stages 4 and 6 read the Caring event: pass `events` where they're loaded. Without
// them, an application with linkedEventId still counts as linked to a batch.
import { scoreBaptismExam } from '../constants/baptismExam'

export const BAPTISM_STAGES = [
  { key: 'application', n: 1, label: 'Application' },
  { key: 'cellLeader', n: 2, label: 'Cell Leader Sign-off' },
  { key: 'approval', n: 3, label: 'Approval' },
  { key: 'event', n: 4, label: 'Baptism Batch' },
  { key: 'exam', n: 5, label: 'MCQ Exam' },
  { key: 'completed', n: 6, label: 'Baptised' },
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

/** Linked to a baptism batch: the MCQ exam may open. */
export const baptismBatchLinked = (app, events) => !!app && (!!app.linkedEventId || !!baptismEventFor(app, events))

/** Best attempt, re-scored from its stored answers (never trusts a stored score). */
// exam.manualPass = { by, at } — Caring marked it passed by hand (e.g. an oral or
// paper exam) from the Baptism Applications ribbon on My Workspace.
export function baptismExamResult(app) {
  const attempts = Array.isArray(app?.exam?.attempts) ? app.exam.attempts : []
  const manual = app?.exam?.manualPass?.at ? app.exam.manualPass : null
  if (!attempts.length) {
    return manual ? { attempts: 0, best: { score: '—', total: '—', answers: {} }, passed: true, passedAt: manual.at, manual } : null
  }
  const scored = attempts.map((a) => ({ ...a, ...scoreBaptismExam(a.answers) }))
  const best = scored.reduce((b, a) => (a.score > b.score ? a : b), scored[0])
  const firstPass = scored.find((a) => a.passed) || null
  return {
    attempts: scored.length, best, passed: !!firstPass || !!manual,
    passedAt: firstPass?.at || manual?.at || '', manual: firstPass ? null : manual,
  }
}

/**
 * Each stage's state for one application, in pipeline order:
 * [{ key, n, label, state: 'done' | 'current' | 'waiting' | 'blocked', note }]
 * 'blocked' = the cell leader marked them not ready yet, or not approved.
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

  const appStage = submitted || approved
    ? { state: 'done', note: 'Submitted' }
    : { state: 'current', note: app ? 'Waiting for the candidate' : 'Not started' }
  const cellStage = cellDone
    ? { state: 'done', note: `Signed off${signoff.by ? ` by ${signoff.by}` : ''}` }
    : !submitted ? { state: 'waiting', note: '' }
    : notReady ? { state: 'blocked', note: `Not ready yet${signoff.notes ? `: ${signoff.notes}` : ''}` }
    : req?.status === 'Requested' ? { state: 'current', note: `Sent to ${req.recipientName || req.cellLeaderName || 'the cell leader'}` }
    : { state: 'current', note: 'Cell leader not notified yet' }
  const approvalStage = approved
    ? { state: 'done', note: app.decidedBy ? `by ${app.decidedBy}` : 'Approved' }
    : rejected ? { state: 'blocked', note: 'Not approved' }
    : app?.status === 'info_requested' ? { state: 'current', note: 'More info requested' }
    : submitted && cellDone ? { state: 'current', note: 'Awaiting review' }
    : { state: 'waiting', note: '' }
  const eventStage = linked
    ? { state: 'done', note: ev ? [ev.batchCode, fmt(ev.date)].filter(Boolean).join(' · ') || 'Scheduled' : 'Linked to a batch' }
    : approved ? { state: 'current', note: 'Not linked to a batch yet' }
    : { state: 'waiting', note: '' }
  const examStage = exam?.manual
    ? { state: 'done', note: `Marked passed${exam.manual.by ? ` by ${exam.manual.by}` : ''}` }
    : exam?.passed
    ? { state: 'done', note: `Passed ${exam.best.score}/${exam.best.total}` }
    : !linked ? { state: 'waiting', note: '' }
    : exam ? { state: 'current', note: `Best ${exam.best.score}/${exam.best.total} · ${exam.attempts} attempt${exam.attempts === 1 ? '' : 's'}` }
    : { state: 'current', note: 'Not taken yet' }
  const doneStage = completed
    ? { state: 'done', note: fmt(ev.date) || 'Baptised' }
    : linked && examStage.state === 'done'
    ? { state: 'current', note: ev?.date ? `Baptism is in process · ${fmt(ev.date)}` : 'Baptism is in process' }
    : { state: 'waiting', note: '' }

  const byKey = { application: appStage, cellLeader: cellStage, approval: approvalStage, event: eventStage, exam: examStage, completed: doneStage }
  return BAPTISM_STAGES.map((s) => ({ ...s, ...byKey[s.key] }))
}

/** Application + Cell Leader sign-off done — approval (Stage 3) may go ahead. */
export const baptismReadyForApproval = (app) => {
  const [a, c] = resolveBaptismStages(app)
  return a.state === 'done' && c.state === 'done'
}

/** "Stage 3 of 6" / "All 6 stages complete". */
export function baptismStageSummary(app, events = []) {
  const stages = resolveBaptismStages(app, events)
  const cur = stages.find((s) => s.state !== 'done')
  return cur ? `Stage ${cur.n} of ${stages.length}` : `All ${stages.length} stages complete`
}

/** Public exam link for an application. */
export const baptismExamLink = (app) => (app?.id ? `${window.location.origin}/baptism-exam?token=${app.id}` : '')

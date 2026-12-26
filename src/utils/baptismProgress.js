// Baptism Application pipeline: nine stages (Dec 2026 order, user's call). The
// baptism batch is NOT a stage: it is an internal grouping Caring picks inside
// Stage 6 (needed so "Mark Completed" records the person as Baptised).
//
//   1. Baptism Application  — the candidate submits the QR form (status 'submitted').
//   2. Verification         — Caring fills in the government ID number, checks the name
//                             against it (idVerification), then approves (status 'approved').
//                             Being on a baptism batch does not count as verified.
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
//   7. Documentation        — Caring prints the application form, the exam paper and the
//                             government ID card → certificatePrints { form, exam, idCard },
//                             then files them under a number → archiveFile { no, at, by }.
//   8. Generate Certificate Number — Caring confirms the details and saves the number (never made up) →
//                             certificateNo, certificateNoAt.
//   9. Issue Certificate    — Caring marks it handed over → certificateIssued { at, by }.
//
// Caring's work ends at Stage 9: until then the application stays in progress on My
// Workspace. Stages 7–9 are office work, so the applicant's own page counts only the
// first six. The person is recorded as Baptised at Stage 6, on Mark Completed.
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
  { key: 'certDocs', n: 7, label: 'Documentation' },
  { key: 'certNumber', n: 8, label: 'Generate Certificate Number' },
  { key: 'certIssue', n: 9, label: 'Issue Certificate' },
]

/** Stages the applicant goes through (7–9 are Caring's certificate work). */
export const BAPTISM_APPLICANT_STAGE_COUNT = 6
/** Stage 7: the printouts that go in the office file. */
export const BAPTISM_PRINTOUTS = [
  { key: 'form', label: 'Application form' },
  { key: 'exam', label: 'Baptism exam' },
  { key: 'idCard', label: 'Government ID card' },
]
/** The file number after `no`, keeping its style ("BF-009" → "BF-010"); '' when it has no number. */
export const nextFileNo = (no) => {
  const m = String(no || '').match(/^(.*?)(\d+)$/)
  return m ? m[1] + String(Number(m[2]) + 1).padStart(m[2].length, '0') : ''
}
/** The certificate stages, worked on after the baptism. */
export const BAPTISM_CERTIFICATE_STAGES = ['certDocs', 'certNumber', 'certIssue']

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

/** Stage 2 done: approved, already baptised, or (older records on a batch) past this stage. */
export const baptismVerified = (app, events = []) => app?.status === 'approved'
  || baptismEventFor(app, events)?.status === 'completed'
  || (baptismBatchLinked(app, events) && !!(app.cellLeaderSignoff?.status || app.cellLeaderRequest?.status || baptismClassDone(app) || baptismExamResult(app)))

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
  const approved = baptismVerified(app, events)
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

  // Stages 7–9. A certificate marked issued closes all three.
  const certNo = String(app?.certificateNo || '').trim().replace(/^#\s*/, '')
  const issued = !!app?.certificateIssued?.at
  const waiting = { state: 'waiting', note: '' }
  const toPrint = BAPTISM_PRINTOUTS.filter((p) => !app?.certificatePrints?.[p.key]?.at)
  const fileNo = app?.archiveFile?.no || ''
  const docsStage = fileNo || issued
    ? { state: 'done', note: fileNo ? `Printed and filed · File No. ${fileNo}` : '' }
    : completed ? { state: 'current', note: toPrint.length ? `To print: ${toPrint.map((p) => p.label).join(', ')}` : 'Printed · file number needed' } : waiting
  const numberStage = certNo ? { state: 'done', note: `Certificate No. #${certNo}` }
    : issued ? { state: 'done', note: '' }
    : completed && docsStage.state === 'done' ? { state: 'current', note: 'Awaiting certificate number' } : waiting
  const issueStage = issued
    ? { state: 'done', label: 'Certificate Issued', note: certNo ? `Issued · #${certNo}` : 'Issued' }
    : completed && numberStage.state === 'done' ? { state: 'current', note: 'Certificate not issued yet' } : waiting

  const byKey = {
    application: appStage, approval: approvalStage, cellLeader: cellStage, class: classStage, exam: examStage, completed: doneStage,
    certDocs: docsStage, certNumber: numberStage, certIssue: issueStage,
  }
  return BAPTISM_STAGES.map((s) => ({ ...s, ...byKey[s.key] }))
}

/** Application submitted — Verification (Stage 2) may go ahead. */
export const baptismReadyForApproval = (app) => resolveBaptismStages(app)[0].state === 'done'

/** "Stage 3 of 9" / "All 9 stages complete". */
export function baptismStageSummary(app, events = []) {
  const stages = resolveBaptismStages(app, events)
  const cur = stages.find((s) => s.state !== 'done')
  return cur ? `Stage ${cur.n} of ${stages.length}` : `All ${stages.length} stages complete`
}

/** The applicant's link for the exam: their own Baptism Application link (Stage 5 runs inside it). */
export const baptismExamLink = (app) => (app?.id ? `${window.location.origin}/baptism-apply?token=${app.id}` : '')

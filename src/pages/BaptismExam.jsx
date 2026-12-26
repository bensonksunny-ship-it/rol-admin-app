import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { subscribeBaptismApplicationByToken, submitBaptismExamAttempt, requestBaptismExamStart } from '../services/firestore'
import { BAPTISM_CHURCH_NAME } from '../constants/baptismForm'
import { examPassCount, EXAM_QUESTIONS_PER_SET, EXAM_DURATION_MINUTES, fillUnanswered } from '../constants/baptismExam'
import { baptismExamResult } from '../utils/baptismProgress'
import { examApplicantName } from '../utils/baptismFormPrint'
import ExamQuestionForm from '../components/applications/ExamQuestionForm'
import { CheckCircle2, ClipboardCheck, Download, PartyPopper, PlayCircle, RotateCcw, XCircle } from 'lucide-react'
import { downloadBaptismExamPaper } from '../utils/baptismExamPaperPdf'
import { examPaperDetails } from '../utils/baptismExamPaper'

export function Shell({ name, children }) {
  return (
    <div className="min-h-screen bg-slate-100 sm:py-6">
      <div className="w-full max-w-6xl mx-auto sm:px-6">
      <div className="bg-white sm:rounded-2xl shadow-lg border-y sm:border border-slate-200 overflow-clip">
        <div className="bg-[#1e3a5f] px-5 py-5 text-white">
          <p className="text-xs font-bold text-blue-200">{BAPTISM_CHURCH_NAME}</p>
          <h1 className="text-xl font-extrabold mt-1">Baptism Confirmation (Exam)</h1>
          {name && <p className="text-sm text-blue-100 mt-1">{name}</p>}
        </div>
        {children}
      </div>
      </div>
    </div>
  )
}

export const Message = ({ title, score, children }) => (
  <div className="px-6 py-10 text-center space-y-3" role="status">
    <p className="text-lg font-bold text-slate-800">{title}</p>
    {score}
    <p className="text-sm text-slate-600 max-w-[46ch] mx-auto">{children}</p>
  </div>
)

/** The applicant's "submitted" wording, shared with the staff preview. */
export const SubmittedText = ({ name }) => (
  <>Thank you{name ? `, ${name}` : ''}. Your answers have been received and are being processed. Your marks and answer sheet will appear right here once the church releases them. You can close this page and open this same link later.</>
)

/** After Submit, until Caring releases the result. Shared with the staff preview. */
export function ProcessingMessage({ name }) {
  return (
    <div className="px-6 py-12 text-center space-y-4" role="status" aria-live="polite">
      <div className="relative mx-auto w-16 h-16" aria-hidden>
        <span className="absolute inset-0 rounded-full border-4 border-blue-100" />
        <span className="absolute inset-0 rounded-full border-4 border-transparent border-t-[#1e3a5f] animate-spin" />
        <span className="absolute inset-0 flex items-center justify-center text-[#1e3a5f]"><ClipboardCheck size={24} /></span>
      </div>
      <p className="text-lg font-bold text-slate-800">Your answers are being processed</p>
      <p className="text-sm text-slate-600 max-w-[46ch] mx-auto"><SubmittedText name={name} /></p>
      <ol className="mx-auto max-w-xs text-left space-y-2 text-sm">
        <li className="flex items-center gap-2 text-emerald-700 font-semibold"><CheckCircle2 size={16} aria-hidden /> Answers submitted</li>
        <li className="flex items-center gap-2 text-[#1e3a5f] font-semibold">
          <span className="w-4 h-4 rounded-full border-2 border-[#1e3a5f] border-t-transparent animate-spin" aria-hidden /> Church is reviewing your exam
        </li>
        <li className="flex items-center gap-2 text-slate-400"><span className="w-4 h-4 rounded-full border-2 border-slate-300" aria-hidden /> Marks and answer sheet</li>
      </ol>
    </div>
  )
}

const LETTERS = 'ABCDE'
const readFlag = (key) => { try { return !!key && localStorage.getItem(key) === '1' } catch { return false } }

/**
 * The released result: marks, the answer sheet (when the key came with the release),
 * and Download my exam paper (PDF). A passed applicant who has downloaded it sees
 * "You're all set for the baptism" (remembered on this device via `storageKey`).
 * Shared with the staff preview.
 */
export function ExamResultSheet({ name, questions, answers = {}, answerKey = null, score, total, passCount, passed, submittedAt, storageKey = '', failNote = '', details = null }) {
  const [downloaded, setDownloaded] = useState(() => readFlag(storageKey))
  const [downloading, setDownloading] = useState(false)
  const [dlError, setDlError] = useState('')
  const pct = total ? Math.round((score / total) * 100) : 0

  const download = async () => {
    setDownloading(true); setDlError('')
    try {
      await downloadBaptismExamPaper({ ...details, name, questions, answers, answerKey, score, total, passCount, passed, submittedAt })
      setDownloaded(true)
      try { if (storageKey) localStorage.setItem(storageKey, '1') } catch { /* private mode */ }
    } catch (e) {
      console.error('downloadBaptismExamPaper', e)
      setDlError('Could not create the PDF. Please try again.')
    }
    setDownloading(false)
  }

  const downloadBtn = (label) => (
    <button type="button" onClick={download} disabled={downloading}
      className="inline-flex items-center justify-center gap-2 min-h-[48px] px-6 rounded-xl bg-[#1e3a5f] text-white text-sm font-bold disabled:opacity-60">
      <Download size={17} aria-hidden /> {downloading ? 'Preparing PDF…' : label}
    </button>
  )

  return (
    <div className="px-4 sm:px-6 py-6 space-y-5">
      {passed && downloaded ? (
        <div className="rounded-2xl bg-gradient-to-br from-emerald-50 to-teal-50 border border-emerald-200 px-5 py-7 text-center space-y-2" role="status">
          <span className="mx-auto w-14 h-14 rounded-full bg-emerald-600 text-white flex items-center justify-center shadow-sm"><PartyPopper size={26} aria-hidden /></span>
          <p className="text-xl font-extrabold text-emerald-800">You&apos;re all set for the baptism!</p>
          <p className="text-sm text-emerald-900/80 max-w-[46ch] mx-auto">
            Well done{name ? `, ${name}` : ''}. Your exam paper is saved to your phone. The church office will contact you with the baptism date and details.
          </p>
        </div>
      ) : (
        <div className={`rounded-2xl border px-5 py-6 text-center ${passed ? 'border-emerald-200 bg-emerald-50/60' : 'border-slate-200 bg-slate-50'}`}>
          <p className="text-sm font-semibold text-slate-600">{passed ? 'You passed!' : 'Your result'}</p>
          <p className={`mt-1 text-5xl font-black tabular-nums ${passed ? 'text-emerald-700' : 'text-slate-800'}`}>{score} / {total}</p>
          <p className={`mt-2 inline-flex items-center gap-1.5 text-sm font-bold ${passed ? 'text-emerald-700' : 'text-red-700'}`}>
            {passed ? <CheckCircle2 size={16} aria-hidden /> : <XCircle size={16} aria-hidden />}
            {pct}% · {passed ? 'Passed' : 'Not passed'} (pass mark {passCount})
          </p>
          <p className="mt-3 text-sm text-slate-600 max-w-[46ch] mx-auto">
            {passed
              ? `Congratulations${name ? `, ${name}` : ''}! Download your exam paper to keep a copy on your phone.`
              : failNote || "You haven't passed this time. The church office will talk to you about the next step."}
          </p>
          <div className="mt-4">{downloadBtn('Download my exam paper')}</div>
          {dlError && <p className="mt-2 text-sm text-red-600" role="alert">{dlError}</p>}
        </div>
      )}

      {questions.length > 0 && (
        <section aria-labelledby="answer-sheet-title" className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="answer-sheet-title" className="flex-1 text-base font-bold text-slate-900">Answer sheet</h2>
            {downloaded && (
              <button type="button" onClick={download} disabled={downloading}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-lg border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60">
                <Download size={15} aria-hidden /> {downloading ? 'Preparing…' : 'Download again'}
              </button>
            )}
          </div>
          {!answerKey && <p className="text-xs text-slate-500">The correct answers aren&apos;t available for this exam; your own answers are shown.</p>}
          <ol className="grid gap-3 lg:grid-cols-2">
            {questions.map((q, i) => {
              const mine = answers[q.id]
              const key = answerKey ? answerKey[q.id] : undefined
              const right = answerKey && Number(mine) === Number(key)
              return (
                <li key={q.id} className={`rounded-2xl border bg-white p-4 shadow-sm ${!answerKey ? 'border-slate-200' : right ? 'border-emerald-200' : 'border-red-200'}`}>
                  <p className="flex items-start gap-2 text-sm font-semibold text-slate-900">
                    {answerKey && (right
                      ? <CheckCircle2 size={18} className="text-emerald-600 flex-shrink-0" aria-label="Correct" />
                      : <XCircle size={18} className="text-red-600 flex-shrink-0" aria-label="Wrong" />)}
                    <span className="min-w-0 break-words"><span className="text-slate-500">{i + 1}.</span> {q.text}</span>
                  </p>
                  {!(Number.isInteger(mine) && mine >= 0) && <p className="mt-1 text-xs font-semibold text-red-700">Not answered</p>}
                  <ul className="mt-2 space-y-1.5">
                    {q.options.map((opt, oi) => {
                      const isKey = answerKey && oi === Number(key)
                      const isMine = oi === mine
                      return (
                        <li key={oi} className={`flex items-start gap-2 rounded-lg px-3 py-2 text-sm ${isKey ? 'bg-emerald-50 text-emerald-900 font-semibold' : isMine ? (answerKey ? 'bg-red-50 text-red-900' : 'bg-blue-50 text-slate-900 font-semibold') : 'text-slate-600'}`}>
                          <span className="font-bold w-4 flex-shrink-0">{LETTERS[oi]}</span>
                          <span className="min-w-0 flex-1 break-words">{opt}</span>
                          {isMine && <span className="flex-shrink-0 text-xs font-semibold">Your answer</span>}
                          {isKey && <span className="flex-shrink-0 text-xs font-semibold">Correct</span>}
                        </li>
                      )
                    })}
                  </ul>
                </li>
              )
            })}
          </ol>
        </section>
      )}
    </div>
  )
}

/** The released result as the applicant sees it; shared with the staff preview. `score` null = a manual pass. */
export function ResultMessage({ name, passed, score, total, passCount }) {
  const shown = Number.isFinite(score)
    ? <p className={`text-4xl font-black tabular-nums ${passed ? 'text-emerald-700' : 'text-slate-800'}`}>{score} / {total}</p>
    : null
  return passed ? (
    <Message title="You passed!" score={shown}>
      Congratulations{name ? `, ${name}` : ''}. The church office will contact you about your baptism.
    </Message>
  ) : (
    <Message title="Your result" score={shown}>
      The pass mark is {passCount}, so you haven&apos;t passed this time. The church office will talk to you about taking the exam again.
    </Message>
  )
}

/**
 * Baptism Stage 5, Confirmation (Exam), as the applicant sees it. Rendered inside their
 * own Baptism Application link (BaptismApply.jsx) and by the older /baptism-exam link.
 *   Proceed to Exam  → examRequested (requestBaptismExamStart) → "Waiting for approval"
 *   Caring's Approve Exam Start binds a question set (app.examSet, no answers in it)
 *   → the 20 questions → submit → "results will be known soon" until Caring releases
 *   the result → score and pass / not passed.
 * Rules (firestore.rules → baptism_applications) let the link write only the request
 * and `exam` (once per set, with no score). `app` must be live (onSnapshot), so the
 * questions appear the moment Caring approves.
 */
export function ExamStage({ app, name }) {
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState('')
  const [reexamStartedFor, setReexamStartedFor] = useState('')
  const exam = baptismExamResult(app)

  // Marked passed by hand (e.g. after failed exams, or taken orally): "You passed!",
  // even though the last released result on file is below the pass mark.
  if (exam?.manual) return <ResultMessage name={name} passed score={null} />
  // Released (pass or not): marks, answer sheet and the PDF download.
  const lastAttempt = (app.exam?.attempts || []).slice(-1)[0]
  if (app.exam?.status === 'released' && app.exam.result && lastAttempt) {
    const r = app.exam.result
    return (
      <ExamResultSheet name={name} questions={app.examSet?.questions || []} answers={lastAttempt.answers || {}} details={examPaperDetails(app)}
        answerKey={app.exam.answerKey || null} score={r.score} total={r.total} passCount={r.passCount} passed={!!r.passed}
        submittedAt={lastAttempt.at} storageKey={`baptismExamPaper:${app.id}:${app.exam.releasedAt || ''}`} />
    )
  }
  if (exam?.passed) return <ResultMessage name={name} passed score={exam.manual ? null : exam.best.score} total={exam.best.total} />
  // While our own submission is still saving, stay on the form: Firestore shows the
  // write locally before the server has accepted it.
  if (exam?.pending && !busy) return <ProcessingMessage name={name} />
  // Opens after Stage 4 (Baptism Class); older applications already on a batch stay open.
  if (!(app.classAttended?.at || app.linkedEventId) || !['submitted', 'info_requested', 'approved'].includes(app.status)) {
    return <Message title="Not open yet">The exam opens once your application is verified and you have attended the Baptism Class.</Message>
  }
  const questions = app.examSet?.questions || []
  if (!questions.length) {
    if (app.examRequested) {
      return (
        <Message title="Waiting for approval" score={<span className="inline-block w-10 h-10 rounded-full border-4 border-amber-200 border-t-amber-500 animate-spin" aria-hidden />}>
          Thank you{name ? `, ${name}` : ''}. The church office has been told you are ready. Your questions will appear here as soon as they approve the start. You can keep this page open, or open this same link again later.
        </Message>
      )
    }
    const proceed = async () => {
      setAsking(true); setError('')
      try { await requestBaptismExamStart(app) } catch (e) {
        console.error('requestBaptismExamStart', e)
        setError('Could not send your request. Please check your connection and try again.')
      }
      setAsking(false)
    }
    return (
      <div className="px-6 py-8 text-center space-y-3">
        <p className="text-xs font-bold text-[#1e3a5f]">Stage 5 of 6</p>
        <p className="text-lg font-bold text-slate-800">Confirmation (Exam)</p>
        <p className="text-sm text-slate-600 max-w-[46ch] mx-auto">
          {name ? `${name}, you` : 'You'} have finished the Baptism Class. The last step before your baptism is a short exam: {EXAM_QUESTIONS_PER_SET} questions, 1 mark each, and {examPassCount(EXAM_QUESTIONS_PER_SET)} marks to pass.
          When you are ready, press Proceed to Exam. The church office approves the start, and the questions appear right here.
        </p>
        {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
        <button type="button" onClick={proceed} disabled={asking}
          className="min-h-[44px] px-6 rounded-xl bg-[#1e3a5f] text-white text-sm font-bold disabled:opacity-50">
          {asking ? 'Sending…' : 'Proceed to Exam'}
        </button>
      </div>
    )
  }

  const submit = async (answers, storeKey) => {
    setBusy(true); setError('')
    try {
      await submitBaptismExamAttempt(app, fillUnanswered(questions, answers))
      try { localStorage.removeItem(storeKey) } catch { /* private mode */ }
      window.scrollTo({ top: 0 })
    } catch (e) {
      console.error('submitBaptismExamAttempt', e)
      setError('Could not submit your answers. Please check your connection and try again.')
    }
    setBusy(false)
  }
  // Re-examination (another set after a released fail): first the previous result and
  // a Start button; skipped once this set's paper has been started on this device.
  const prev = (app.exam?.attempts || []).slice(-1)[0]
  const reexam = exam?.retake && Number.isFinite(prev?.score)
  const setId = app.examSet.assignedAt
  const paperStarted = reexamStartedFor === setId || !!readPaper(`baptismExam:${app.id}:${setId}`)
  if (reexam && !paperStarted) {
    return <ReexamIntro name={name} app={app} prev={prev} questionCount={questions.length} onStart={() => setReexamStartedFor(setId)} />
  }
  return <ExamPaper key={setId} app={app} name={reexam ? `${name ? `${name} · ` : ''}Re-examination` : name} questions={questions} busy={busy} error={error} onSubmit={submit} />
}

/**
 * Before a Re-examination: the last result, its answer sheet + PDF (kept on the attempt
 * at release), and Start Re-examination.
 */
function ReexamIntro({ name, app, prev, questionCount, onStart }) {
  const [showPrev, setShowPrev] = useState(false)
  const n = (app.exam?.attempts || []).length
  const passCount = prev.passCount ?? examPassCount(prev.total)
  return (
    <div className="px-4 sm:px-6 py-8 space-y-5">
      <div className="text-center space-y-3">
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-100 text-amber-900 text-xs font-bold">
          <RotateCcw size={13} aria-hidden /> Re-examination{n > 1 ? ` ${n}` : ''}
        </span>
        <p className="text-lg font-bold text-slate-800">You have another chance{name ? `, ${name}` : ''}</p>
        <p className="text-sm text-slate-600 max-w-[50ch] mx-auto">
          You scored <b className="text-slate-900 tabular-nums">{prev.score} / {prev.total}</b> in your {n === 1 ? 'exam' : `exam ${n}`}. The pass mark is {passCount}.
          {' '}Your re-examination has a <b>new set of {questionCount} questions</b>, with {EXAM_DURATION_MINUTES} minutes to answer. The timer starts when you press Start.
        </p>
        <button type="button" onClick={onStart}
          className="inline-flex items-center gap-2 min-h-[48px] px-6 rounded-xl bg-[#1e3a5f] text-white text-sm font-bold">
          <PlayCircle size={17} aria-hidden /> Start Re-examination
        </button>
      </div>
      {Array.isArray(prev.questions) && prev.questions.length > 0 && (
        <div className="border-t border-slate-200 pt-4">
          <button type="button" onClick={() => setShowPrev((v) => !v)} aria-expanded={showPrev}
            className="mx-auto flex items-center gap-1.5 min-h-[40px] px-3 rounded-lg text-sm font-semibold text-[#1e3a5f] hover:bg-blue-50">
            {showPrev ? 'Hide' : 'View'} your previous answer sheet
          </button>
          {showPrev && (
            <ExamResultSheet name={name} questions={prev.questions} answers={prev.answers || {}} details={examPaperDetails(app)} answerKey={prev.answerKey || null}
              score={prev.score} total={prev.total} passCount={passCount} passed={false} submittedAt={prev.at}
              failNote="This was your previous exam. Press Start Re-examination above when you are ready." />
          )}
        </div>
      )}
    </div>
  )
}

const readPaper = (key) => {
  try { return JSON.parse(localStorage.getItem(key) || 'null') } catch { return null }
}

/**
 * The bound question set with the 20-minute clock. The start time and the picks are
 * kept on this device (localStorage, per application + set), so a reload or a closed
 * tab neither restarts the clock nor loses answers.
 */
function ExamPaper({ app, name, questions, busy, error, onSubmit }) {
  const storeKey = `baptismExam:${app.id}:${app.examSet.assignedAt}`
  const [paper] = useState(() => {
    const saved = readPaper(storeKey)
    return Number.isFinite(saved?.startedAt) ? saved : { startedAt: Date.now(), answers: {} }
  })
  const [answers, setAnswers] = useState(paper.answers || {})
  useEffect(() => {
    try { localStorage.setItem(storeKey, JSON.stringify({ startedAt: paper.startedAt, answers })) } catch { /* private mode */ }
  }, [storeKey, paper.startedAt, answers])
  // The form's auto-submit effect runs after render, so this always sends the current picks.
  const submit = () => onSubmit(answers, storeKey)
  return (
    <ExamQuestionForm questions={questions} answers={answers} name={name} startedAt={paper.startedAt}
      onPick={(id, i) => setAnswers((a) => ({ ...a, [id]: i }))} busy={busy} error={error} onSubmit={submit} />
  )
}

/**
 * Public — the older exam link (/baptism-exam?token=<application token>). Shows the same
 * ExamStage as the applicant's Baptism Application link.
 */
export default function BaptismExam() {
  const [params] = useSearchParams()
  const token = params.get('token') || ''
  const [app, setApp] = useState(undefined) // undefined = loading, null = not available

  useEffect(() => subscribeBaptismApplicationByToken(token, setApp, () => setApp(null)), [token])

  if (app === undefined) return <Shell><p className="p-10 text-center text-slate-500 text-sm">Loading…</p></Shell>
  const name = examApplicantName(app)
  const closed = app && !baptismExamResult(app)?.passed && app.examOpenUntil && app.examOpenUntil < new Date()
  if (!app || closed) {
    return <Shell><Message title="This link isn't available">It may have expired or been withdrawn. Please contact the church office for a new link.</Message></Shell>
  }
  return <Shell name={name}><ExamStage key={app.id} app={app} name={name} /></Shell>
}

/**
 * The applicant's exam paper — one question per screen on phones, the full list on
 * wider screens. Lives in components/applications/ExamQuestionForm.jsx; re-exported
 * here so the staff preview and this page keep importing it from one place.
 */
export { ExamQuestionForm }

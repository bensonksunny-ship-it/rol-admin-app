import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { subscribeBaptismApplicationByToken, submitBaptismExamAttempt } from '../services/firestore'
import { BAPTISM_CHURCH_NAME } from '../constants/baptismForm'
import { examPassCount } from '../constants/baptismExam'
import { baptismExamResult } from '../utils/baptismProgress'
import { applicantFullName } from '../utils/baptismFormPrint'

export function Shell({ name, children }) {
  return (
    <div className="min-h-screen bg-slate-100 py-6 px-4">
      <div className="max-w-[640px] mx-auto bg-white rounded-2xl shadow-lg border border-slate-200 overflow-clip">
        <div className="bg-[#1e3a5f] px-5 py-5 text-white">
          <p className="text-xs font-bold text-blue-200">{BAPTISM_CHURCH_NAME}</p>
          <h1 className="text-xl font-extrabold mt-1">Baptism Confirmation (Exam)</h1>
          {name && <p className="text-sm text-blue-100 mt-1">{name}</p>}
        </div>
        {children}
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
  <>Thank you{name ? `, ${name}` : ''}. Your results will be known soon. Once the church has reviewed your exam, open this same link to see your result.</>
)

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
 * Public — Baptism Application Stage 5: the applicant's exam, opened from the link
 * Caring shares (/baptism-exam?token=<application token>). Shows the question set
 * bound to the link (app.examSet, no answers in it). After submitting, only "results
 * soon" until Caring approves; the released score then appears here. Rules
 * (firestore.rules → baptism_applications) let this page write only `exam`, once per
 * set, with no score.
 */
export default function BaptismExam() {
  const [params] = useSearchParams()
  const token = params.get('token') || ''
  const [app, setApp] = useState(undefined) // undefined = loading, null = not available
  const [draft, setDraft] = useState({ set: '', answers: {} })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => subscribeBaptismApplicationByToken(token, setApp, () => setApp(null)), [token])

  if (app === undefined) return <Shell><p className="p-10 text-center text-slate-500 text-sm">Loading…</p></Shell>
  const name = app ? app.examSet?.displayName || applicantFullName(app) : ''
  const exam = app ? baptismExamResult(app) : null

  if (exam?.passed) {
    return (
      <Shell name={name}>
        <ResultMessage name={name} passed score={exam.manual ? null : exam.best.score} total={exam.best.total} />
      </Shell>
    )
  }
  if (!app || (app.examOpenUntil && app.examOpenUntil < new Date())) {
    return <Shell><Message title="This link isn't available">It may have expired or been withdrawn. Please contact the church office for a new link.</Message></Shell>
  }
  // While our own submission is still saving, stay on the form: Firestore shows the
  // write locally before the server has accepted it.
  if (exam?.pending && !busy) {
    return (
      <Shell name={name}>
        <Message title="Your exam has been submitted">
          <SubmittedText name={name} />
        </Message>
      </Shell>
    )
  }
  if (exam?.released) {
    const r = app.exam.result || {}
    return (
      <Shell name={name}>
        <ResultMessage name={name} passed={false} score={r.score} total={r.total} passCount={r.passCount} />
      </Shell>
    )
  }
  // Opens after Stage 4 (Baptism Class); older applications already on a batch stay open.
  if (!(app.classAttended?.at || app.linkedEventId) || !['submitted', 'info_requested', 'approved'].includes(app.status)) {
    return <Shell name={name}><Message title="Not open yet">The exam opens once your application is verified and you have attended the Baptism Class. The church office will send you the link.</Message></Shell>
  }
  const questions = app.examSet?.questions || []
  if (!questions.length) {
    return <Shell name={name}><Message title="Your exam is being prepared">Please ask the church office to send your exam link again.</Message></Shell>
  }

  const setId = app.examSet.assignedAt
  const answers = draft.set === setId ? draft.answers : {}
  const pick = (id, i) => setDraft((d) => ({ set: setId, answers: { ...(d.set === setId ? d.answers : {}), [id]: i } }))
  const submit = async () => {
    setBusy(true); setError('')
    try {
      await submitBaptismExamAttempt(app, answers)
      window.scrollTo({ top: 0 })
    } catch (e) {
      console.error('submitBaptismExamAttempt', e)
      setError('Could not submit your answers. Please check your connection and try again.')
    }
    setBusy(false)
  }

  return (
    <Shell name={name}>
      <ExamQuestionForm questions={questions} answers={answers} onPick={pick} busy={busy} error={error} onSubmit={submit} />
    </Shell>
  )
}

/**
 * The applicant's question list + Submit bar. Shared with the staff preview
 * (components/applications/BaptismExamPreview.jsx) so both show the same exam.
 */
export function ExamQuestionForm({ questions, answers, onPick, busy = false, error = '', onSubmit }) {
  const answered = questions.filter((q) => answers[q.id] !== undefined).length
  const allAnswered = answered === questions.length
  return (
      <div className="p-5 space-y-5">
        <p className="text-sm text-slate-600">
          Answer all {questions.length} questions. Each is worth 1 mark, and the pass mark is {examPassCount(questions.length)}. You can submit only once, so check your answers first.
        </p>
        <ol className="space-y-4">
          {questions.map((q, i) => (
            <li key={q.id} className="rounded-xl border border-slate-200 p-4">
              <p className="text-sm font-bold text-slate-800">{i + 1}. {q.text}</p>
              <div className="mt-3 space-y-2" role="radiogroup" aria-label={`Question ${i + 1}`}>
                {q.options.map((opt, oi) => {
                  const checked = answers[q.id] === oi
                  return (
                    <label key={oi} className={`flex items-start gap-2.5 rounded-lg border px-3 py-2.5 cursor-pointer text-sm transition-colors ${checked ? 'border-[#1e3a5f] bg-blue-50 text-slate-900' : 'border-slate-200 text-slate-700 hover:bg-slate-50'}`}>
                      <input type="radio" name={q.id} checked={checked} disabled={busy} onChange={() => onPick(q.id, oi)} className="mt-0.5 accent-[#1e3a5f]" />
                      <span className="min-w-0 break-words">{opt}</span>
                    </label>
                  )
                })}
              </div>
            </li>
          ))}
        </ol>
        {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
        <div className="sticky bottom-0 -mx-5 px-5 py-3 bg-white border-t border-slate-200 flex items-center gap-3">
          <p className="flex-1 text-xs text-slate-600">{answered} of {questions.length} answered</p>
          <button type="button" disabled={busy || !allAnswered} onClick={onSubmit}
            className="min-h-[44px] px-6 rounded-xl bg-[#1e3a5f] text-white text-sm font-bold disabled:opacity-50">
            {busy ? 'Submitting…' : 'Submit answers'}
          </button>
        </div>
      </div>
  )
}

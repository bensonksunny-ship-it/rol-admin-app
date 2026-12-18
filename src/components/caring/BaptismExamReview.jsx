import { useEffect, useState } from 'react'
import { subscribeBaptismExamKey, releaseBaptismExamResult, assignBaptismExamSet } from '../../services/firestore'
import { baptismExamResult } from '../../utils/baptismProgress'
import { gradeExam, examSetLabel, examErrorText } from '../../constants/baptismExam'

const fmt = (d) => {
  const dt = d ? new Date(d) : null
  return dt && !isNaN(dt.getTime()) ? dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : ''
}
const BTN = 'inline-flex items-center justify-center min-h-[36px] px-3 rounded-lg text-xs font-bold disabled:opacity-50'

/**
 * Caring's review of a submitted Baptism exam: the auto-calculated score (marked from
 * the staff-only answer key), Approve & Release Result, and after a released result
 * below the pass mark, Allow Retake (binds another question set). The applicant sees
 * nothing but "results soon" until it is released. Renders nothing before the first
 * submission on a question set.
 */
export default function BaptismExamReview({ app, name, by = '' }) {
  const [key, setKey] = useState(undefined) // undefined = loading, null = none / no access
  const [showAnswers, setShowAnswers] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const exam = baptismExamResult(app)
  const attempts = app.exam?.attempts || []
  const last = attempts[attempts.length - 1]
  const onSet = !!last?.setKey

  useEffect(() => (onSet ? subscribeBaptismExamKey(app.id, setKey, () => setKey(null)) : undefined), [app.id, onSet])

  if (!onSet || exam?.retake) return null
  const keyFits = key?.answers && key.setKey === last.setKey
  const result = Number.isFinite(last.score) ? app.exam.result || last : keyFits ? gradeExam(last.answers, key.answers) : null
  const released = !!app.exam?.resultsReleased

  const run = async (label, fn) => {
    setBusy(label); setError('')
    try { await fn() } catch (e) { console.error(`Baptism exam (${label})`, e); setError(examErrorText(e)) }
    setBusy('')
  }

  return (
    <div className="w-full space-y-2" onClick={(e) => e.stopPropagation()}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        {result ? (
          <>
            <span className="text-2xl font-bold tabular-nums text-slate-900">{result.score}<span className="text-base text-slate-500">/{result.total}</span></span>
            <span className={`text-sm font-semibold ${result.passed ? 'text-emerald-700' : 'text-amber-800'}`}>
              {result.passed ? 'Pass' : 'Below the pass mark'}
            </span>
          </>
        ) : (
          <span className="text-sm text-slate-600">
            {key === undefined ? 'Calculating the score…' : 'Exam submitted. The Caring Department can see the score and release it.'}
          </span>
        )}
        <span className="text-xs text-slate-500">
          {[examSetLabel(last.setKey), last.at && `Submitted ${fmt(last.at)}`, attempts.length > 1 && `Attempt ${attempts.length}`].filter(Boolean).join(' · ')}
        </span>
      </div>
      <p className="text-xs text-slate-600">
        {!released ? `${name} can’t see this result yet.`
          : exam?.manual ? 'Marked passed by hand.'
          : `Released${key?.releasedBy ? ` by ${key.releasedBy}` : ''}${app.exam.releasedAt ? ` on ${fmt(app.exam.releasedAt)}` : ''}. ${name} can see it in their application link.`}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {!released && keyFits && (
          <button type="button" disabled={!!busy} className={`${BTN} bg-emerald-600 text-white hover:bg-emerald-700`}
            onClick={() => window.confirm(attempts.length === 1 && !result.passed
              ? `Release ${name}'s result (${result.score}/${result.total}, below the pass mark)? Their link will show it and open a Re-examination with another question set.`
              : `Release ${name}'s result (${result.score}/${result.total})? It will show in their application link.`)
              && run('release', () => releaseBaptismExamResult(app, { by }))}>
            {busy === 'release' ? 'Releasing…' : 'Approve & Release Result'}
          </button>
        )}
        {exam?.released && key && (
          <button type="button" disabled={!!busy} className={`${BTN} bg-indigo-600 text-white hover:bg-indigo-700`}
            onClick={() => window.confirm(`Let ${name} take another exam (Re-examination ${attempts.length})? Their link will open with another question set.`)
              && run('retake', () => assignBaptismExamSet(app, { displayName: name, by, retake: true }))}>
            {busy === 'retake' ? 'Opening…' : 'Allow Another Exam'}
          </button>
        )}
        {keyFits && (
          <button type="button" onClick={() => setShowAnswers((v) => !v)} className={`${BTN} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}>
            {showAnswers ? 'Hide answers' : 'Show answers'}
          </button>
        )}
      </div>
      {exam?.released && attempts.length >= 2 && (
        <p className="text-xs font-semibold text-amber-800">
          {name} has not passed after {attempts.length} exams. Choose: Allow Another Exam, or Mark Exam Passed.
        </p>
      )}
      {error && <p className="text-xs text-red-600">{error}</p>}
      {showAnswers && keyFits && (
        <ol className="space-y-1.5 text-xs">
          {(app.examSet?.questions || []).map((q, i) => {
            const pick = last.answers?.[q.id]
            const right = Number(pick) === Number(key.answers[q.id])
            return (
              <li key={q.id} className="text-slate-700">
                <span className={`font-bold ${right ? 'text-emerald-700' : 'text-red-700'}`}>{right ? '✓' : '✗'}</span> {i + 1}. {q.text}
                <span className="block pl-4 text-slate-500">
                  {q.options[pick] ?? 'No answer'}{!right && <> · Correct: <span className="text-emerald-700">{q.options[key.answers[q.id]]}</span></>}
                </span>
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
}

import { useEffect, useMemo, useRef, useState } from 'react'
import { BadgeCheck, CheckCircle2, Eye, RotateCcw, X, XCircle } from 'lucide-react'
import { Shell, Message, ExamQuestionForm, SubmittedText, ResultMessage } from '../../pages/BaptismExam'
import {
  EXAM_QUESTIONS_PER_SET, BAPTISM_EXAM_PASS_PERCENT, examSetLabel, examQuestionProblem, gradeExam,
} from '../../constants/baptismExam'

const LETTERS = 'ABCDE'

/**
 * Application Questions → Baptism Confirmation Exam → Preview / Demo Exam: the applicant's
 * own exam screens (BaptismExam.jsx pieces) run on one SAVED set, so staff can take the
 * exam, submit, see the marks, approve & release as Caring would, and see the applicant's
 * result screen. Everything stays in this browser: no application,
 * attempt or answer key is written. A partly filled set previews its ready questions.
 */
export default function BaptismExamPreview({ setKey, set, displayName, unsavedChanges, onClose }) {
  const questions = useMemo(() => set.questions
    .filter((q) => !examQuestionProblem(q))
    .map((q) => ({ id: q.id, text: q.text.trim(), options: q.options.map((o) => o.trim()), answer: q.answer })), [set])
  const [answers, setAnswers] = useState({})
  const [submitted, setSubmitted] = useState(false)
  const [showMarks, setShowMarks] = useState(false)
  const [released, setReleased] = useState(false)
  const scrollRef = useRef(null)
  const toTop = () => scrollRef.current?.scrollTo({ top: 0 })

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prev }
  }, [onClose])

  const key = Object.fromEntries(questions.map((q) => [q.id, q.answer]))
  const result = gradeExam(answers, key)
  const percent = result.total ? Math.round((result.score / result.total) * 100) : 0
  const restart = () => { setAnswers({}); setSubmitted(false); setShowMarks(false); setReleased(false); toTop() }
  const name = displayName || 'Demo Candidate'
  // What the applicant's link holds: questions and options, never the answers.
  const candidateQuestions = questions.map((q) => ({ id: q.id, text: q.text, options: q.options }))

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-slate-100" role="dialog" aria-modal="true" aria-label={`Preview of ${examSetLabel(setKey)}`}>
      <div className="flex-shrink-0 flex flex-wrap items-center gap-2 px-4 py-2.5 bg-amber-100 border-b border-amber-300 text-amber-900">
        <Eye size={16} aria-hidden className="flex-shrink-0" />
        <p className="flex-1 min-w-0 text-xs sm:text-sm">
          <span className="font-bold">Preview: {examSetLabel(setKey)}</span>
          {' '}— what an applicant sees. Nothing is saved.
          {questions.length < EXAM_QUESTIONS_PER_SET && ` Only ${questions.length} of ${EXAM_QUESTIONS_PER_SET} questions are ready, so only those are shown.`}
          {unsavedChanges && ' Uses the last saved version, not your unsaved changes.'}
        </p>
        <button type="button" onClick={restart} className="inline-flex items-center gap-1 min-h-[36px] px-3 rounded-lg text-sm font-semibold hover:bg-amber-200">
          <RotateCcw size={14} aria-hidden /> Restart
        </button>
        <button type="button" onClick={onClose} className="inline-flex items-center gap-1 min-h-[36px] px-3 rounded-lg bg-white/70 text-sm font-bold hover:bg-white">
          <X size={15} aria-hidden /> Close
        </button>
      </div>

      <div ref={scrollRef} className="flex-1 overflow-y-auto">
        {!questions.length ? (
          <Shell name={name}>
            <Message title="Nothing to preview yet">
              No question in {examSetLabel(setKey)} is ready and saved. Each one needs the question, filled options and a marked correct answer.
            </Message>
          </Shell>
        ) : !submitted ? (
          <Shell name={name}>
            <ExamQuestionForm questions={candidateQuestions} answers={answers}
              onPick={(id, i) => setAnswers((a) => ({ ...a, [id]: i }))}
              onSubmit={() => { setSubmitted(true); toTop() }} />
          </Shell>
        ) : (
          <Shell name={name}>
            {released
              ? <ResultMessage name={name} passed={result.passed} score={result.score} total={result.total} passCount={result.passCount} />
              : <Message title="Your exam has been submitted"><SubmittedText name={name} /></Message>}
            <div className="px-5 pb-6 space-y-4">
              <div className="rounded-xl border border-dashed border-amber-400 bg-amber-50 px-4 py-4 space-y-3">
                <p className="text-xs font-bold text-amber-900 text-center">
                  {released
                    ? 'Demo: this is what the applicant sees after Caring releases the result. Nothing was saved.'
                    : 'Demo: Caring Department review. Applicants never see this part.'}
                </p>
                {!released && (
                  <div className="rounded-lg bg-white border border-amber-200 px-4 py-3 text-center">
                    <p className="text-xs text-slate-500">{name} · {examSetLabel(setKey)} · auto-calculated</p>
                    <p className="text-3xl font-black tabular-nums text-slate-800 mt-1">{result.score} / {result.total}</p>
                    <p className={`text-sm font-bold mt-1 ${result.passed ? 'text-emerald-700' : 'text-red-700'}`}>
                      {percent}% · {result.passed ? 'Pass' : 'Not passed'} (pass mark {result.passCount})
                    </p>
                  </div>
                )}
                <div className="flex flex-wrap justify-center gap-2">
                  {!released && (
                    <button type="button" onClick={() => { setReleased(true); toTop() }}
                      className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-emerald-600 text-white text-sm font-bold hover:bg-emerald-700">
                      <BadgeCheck size={15} aria-hidden /> Approve &amp; Release Result
                    </button>
                  )}
                  <button type="button" onClick={() => setShowMarks((v) => !v)} aria-expanded={showMarks}
                    className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-xl border border-slate-300 bg-white text-sm font-bold text-indigo-700 hover:bg-slate-50">
                    <Eye size={15} aria-hidden /> {showMarks ? 'Hide Answers' : 'View Answers'}
                  </button>
                  {released && (
                    <button type="button" onClick={restart}
                      className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-700 hover:bg-slate-50">
                      <RotateCcw size={15} aria-hidden /> Take It Again
                    </button>
                  )}
                </div>
              </div>

              {showMarks && (
                <>
                  <div className={`rounded-xl border p-4 text-center ${result.passed ? 'border-emerald-300 bg-emerald-50' : 'border-red-300 bg-red-50'}`}>
                    <p className="text-4xl font-black tabular-nums text-slate-800">{result.score} / {result.total}</p>
                    <p className="text-sm font-semibold text-slate-700 mt-1 tabular-nums">{percent}%</p>
                    <p className={`inline-flex items-center gap-1.5 mt-2 text-sm font-bold ${result.passed ? 'text-emerald-700' : 'text-red-700'}`}>
                      {result.passed ? <CheckCircle2 size={16} aria-hidden /> : <XCircle size={16} aria-hidden />}
                      {result.passed ? 'Pass' : 'Not passed'}
                    </p>
                    <p className="text-xs text-slate-600 mt-1">
                      Pass mark: {result.passCount} of {result.total} ({BAPTISM_EXAM_PASS_PERCENT}%)
                    </p>
                  </div>

                  <ol className="space-y-3">
                    {questions.map((q, i) => {
                      const picked = answers[q.id]
                      const right = picked === q.answer
                      return (
                        <li key={q.id} className={`rounded-xl border p-4 ${right ? 'border-emerald-200' : 'border-red-200'}`}>
                          <p className="flex items-start gap-2 text-sm font-bold text-slate-800">
                            {right
                              ? <CheckCircle2 size={18} className="text-emerald-600 flex-shrink-0" aria-label="Correct" />
                              : <XCircle size={18} className="text-red-600 flex-shrink-0" aria-label="Wrong" />}
                            <span className="min-w-0 break-words">{i + 1}. {q.text}</span>
                          </p>
                          <ul className="mt-2 space-y-1.5">
                            {q.options.map((opt, oi) => {
                              const isAnswer = oi === q.answer
                              const isPicked = oi === picked
                              return (
                                <li key={oi} className={`flex items-start gap-2 rounded-lg px-3 py-2 text-sm ${isAnswer ? 'bg-emerald-50 text-emerald-900' : isPicked ? 'bg-red-50 text-red-900' : 'text-slate-600'}`}>
                                  <span className="font-bold w-4 flex-shrink-0">{LETTERS[oi]}</span>
                                  <span className="min-w-0 flex-1 break-words">{opt}</span>
                                  {isPicked && <span className="flex-shrink-0 text-xs font-semibold">Chosen</span>}
                                  {isAnswer && <span className="flex-shrink-0 text-xs font-semibold">Correct answer</span>}
                                </li>
                              )
                            })}
                          </ul>
                        </li>
                      )
                    })}
                  </ol>
                </>
              )}
            </div>
          </Shell>
        )}
      </div>
    </div>
  )
}

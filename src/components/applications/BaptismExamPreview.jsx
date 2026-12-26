import { useEffect, useMemo, useRef, useState } from 'react'
import { BadgeCheck, CheckCircle2, Eye, PlayCircle, RotateCcw, X, XCircle, Monitor, Smartphone } from 'lucide-react'
import { Message, ExamQuestionForm, ProcessingMessage, ExamResultSheet } from '../../pages/BaptismExam'
import {
  EXAM_QUESTIONS_PER_SET, BAPTISM_EXAM_PASS_PERCENT, examSetLabel, examQuestionProblem, gradeExam, examPassCount,
} from '../../constants/baptismExam'
import { BAPTISM_CHURCH_NAME, BAPTISM_FORM_TITLE } from '../../constants/baptismForm'
import { BAPTISM_STAGES, BAPTISM_APPLICANT_STAGE_COUNT } from '../../utils/baptismProgress'

const LETTERS = 'ABCDE'
const EXAM_STAGE = BAPTISM_STAGES.find((st) => st.key === 'exam')

// The applicant's Baptism Application link after submitting, as BaptismApply shows it
// at Stage 5: the form header, the "Application submitted" row, then the exam stage.
function LinkShell({ name, children }) {
  return (
    <div className="min-h-full bg-slate-100 sm:py-6">
      <div className="w-full max-w-6xl mx-auto sm:px-6">
      <div className="bg-white sm:rounded-2xl shadow-lg border-y sm:border border-slate-200 overflow-clip">
        <div className="bg-[#1e3a5f] px-5 py-5 text-white">
          <p className="text-[11px] font-black tracking-[0.12em] text-blue-200">{BAPTISM_CHURCH_NAME}</p>
          <h1 className="text-xl font-extrabold mt-1">{BAPTISM_FORM_TITLE}</h1>
          <p className="text-sm text-blue-100 mt-1">{name}</p>
        </div>
        <div className="px-5 py-3 border-b border-slate-200">
          <p className="text-sm font-semibold text-emerald-700">✓ Application submitted</p>
        </div>
        {children}
      </div>
      </div>
    </div>
  )
}

// What only staff see in the preview: a Caring Department step acted out by hand.
function CaringStep({ note, children }) {
  return (
    <div className="mx-5 mb-6 rounded-xl border border-dashed border-amber-400 bg-amber-50 px-4 py-4 space-y-3">
      <p className="text-xs font-bold text-amber-900 text-center">{note}</p>
      {children}
    </div>
  )
}

const simulateBtn = 'inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-emerald-600 text-white text-sm font-bold hover:bg-emerald-700'
const plainBtn = 'inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-xl border border-slate-300 bg-white text-sm font-bold hover:bg-slate-50'

/**
 * Application Questions → Baptism Confirmation Exam → Preview / Demo Exam: walks Stage 5
 * end to end inside the applicant's Baptism Application link, on one SAVED set:
 *   link (Proceed to Exam) → waiting for approval → [Simulate Caring: Approve Exam Start]
 *   → question paper → submitted ("results will be known soon")
 *   → [Simulate Caring: Approve & Release Result] → score / pass-fail.
 * Exam screens are BaptismExam.jsx's own pieces. Everything stays in this browser: no
 * application, attempt or answer key is written. A partly filled set previews its ready questions.
 */
export default function BaptismExamPreview({ setKey, set, displayName, unsavedChanges, onClose }) {
  const questions = useMemo(() => set.questions
    .filter((q) => !examQuestionProblem(q))
    .map((q) => ({ id: q.id, text: q.text.trim(), options: q.options.map((o) => o.trim()), answer: q.answer })), [set])
  const [answers, setAnswers] = useState({})
  // link → waiting → exam → submitted → released
  const [phase, setPhase] = useState('link')
  const [showMarks, setShowMarks] = useState(false)
  const go = (next) => { setPhase(next); toTop() }
  const scrollRef = useRef(null)
  const toTop = () => scrollRef.current?.scrollTo({ top: 0 })
  // Restart re-mounts the preview body (resetKey) and flashes a confirmation, so it
  // visibly responds even on the first screen.
  const [resetKey, setResetKey] = useState(0)
  // Mobile shows the applicant's screens in a phone-sized frame, one question per screen.
  const [device, setDevice] = useState(() => (window.matchMedia?.('(max-width: 767px)').matches ? 'mobile' : 'desktop'))
  const phone = device === 'mobile'
  const [flash, setFlash] = useState(false)
  const flashTimer = useRef(null)
  useEffect(() => () => clearTimeout(flashTimer.current), [])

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
  const restart = () => {
    setAnswers({}); setShowMarks(false); setPhase('link')
    setResetKey((k) => k + 1) // new scroll container → starts at the top
    setFlash(true); clearTimeout(flashTimer.current)
    flashTimer.current = setTimeout(() => setFlash(false), 1800)
  }
  const released = phase === 'released'
  const name = displayName || 'Demo Candidate'
  // What the applicant's link holds: questions and options, never the answers.
  const candidateQuestions = questions.map((q) => ({ id: q.id, text: q.text, options: q.options }))

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-slate-100" role="dialog" aria-modal="true" aria-label={`Preview of ${examSetLabel(setKey)}`}>
      <div className="relative z-20 flex-shrink-0 flex flex-wrap items-center gap-2 px-4 py-2.5 bg-amber-100 border-b border-amber-300 text-amber-900">
        <Eye size={16} aria-hidden className="flex-shrink-0" />
        <p className="flex-1 min-w-0 text-xs sm:text-sm">
          <span className="font-bold">Preview: {examSetLabel(setKey)}</span>
          {' '}— Stage {EXAM_STAGE.n} as an applicant sees it, with the Caring steps acted out. Nothing is saved.
          {questions.length < EXAM_QUESTIONS_PER_SET && ` Only ${questions.length} of ${EXAM_QUESTIONS_PER_SET} questions are ready, so only those are shown.`}
          {unsavedChanges && ' Uses the last saved version, not your unsaved changes.'}
        </p>
        <div className="inline-flex rounded-lg bg-amber-200/70 p-0.5" role="group" aria-label="Screen size">
          {[['mobile', 'Mobile', <Smartphone key="i" size={14} aria-hidden />], ['desktop', 'Desktop', <Monitor key="i" size={14} aria-hidden />]].map(([v, label, icon]) => (
            <button key={v} type="button" onClick={() => setDevice(v)} aria-pressed={device === v}
              className={`inline-flex items-center gap-1 min-h-[32px] px-2.5 rounded-md text-xs font-bold ${device === v ? 'bg-white text-amber-900 shadow-sm' : 'text-amber-800 hover:bg-amber-100'}`}>
              {icon} {label}
            </button>
          ))}
        </div>
        <button type="button" onClick={restart} className="relative z-10 pointer-events-auto inline-flex items-center gap-1 min-h-[36px] px-3 rounded-lg text-sm font-semibold hover:bg-amber-200 active:bg-amber-300">
          <RotateCcw size={14} aria-hidden /> Restart
        </button>
        <button type="button" onClick={onClose} className="inline-flex items-center gap-1 min-h-[36px] px-3 rounded-lg bg-white/70 text-sm font-bold hover:bg-white">
          <X size={15} aria-hidden /> Close
        </button>
      </div>

      {flash && (
        <div role="status" className="pointer-events-none absolute left-1/2 -translate-x-1/2 top-16 z-30 inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-slate-900/90 text-white text-sm font-semibold shadow-lg">
          <RotateCcw size={14} aria-hidden /> Preview restarted
        </div>
      )}
      <div className={`relative z-0 flex-1 min-h-0 ${phone ? 'flex justify-center items-start overflow-auto p-4' : 'flex flex-col'}`}>
      <div key={`${resetKey}-${device}`} ref={scrollRef}
        className={phone ? 'w-[390px] max-w-full h-[780px] max-h-full flex-shrink-0 overflow-y-auto rounded-[2rem] border-[10px] border-slate-800 bg-slate-100 shadow-xl' : 'flex-1 overflow-y-auto'}>
        {!questions.length ? (
          <LinkShell name={name}>
            <Message title="Nothing to preview yet">
              No question in {examSetLabel(setKey)} is ready and saved. Each one needs the question, filled options and a marked correct answer.
            </Message>
          </LinkShell>
        ) : phase === 'link' ? (
          <LinkShell name={name}>
            <div className="px-6 py-8 text-center space-y-3">
              <p className="text-xs font-bold text-[#1e3a5f]">Stage {EXAM_STAGE.n} of {BAPTISM_APPLICANT_STAGE_COUNT}</p>
              <p className="text-lg font-bold text-slate-800">{EXAM_STAGE.label}</p>
              <p className="text-sm text-slate-600 max-w-[46ch] mx-auto">
                {name}, you have finished the Baptism Class. The last step before your baptism is a short exam: {questions.length} questions, 1 mark each, and {examPassCount(questions.length)} marks to pass.
                When you are ready, press Proceed to Exam. The church office approves the start, and the questions appear right here.
              </p>
              <button type="button" onClick={() => go('waiting')}
                className="min-h-[44px] px-6 rounded-xl bg-[#1e3a5f] text-white text-sm font-bold">
                Proceed to Exam
              </button>
            </div>
          </LinkShell>
        ) : phase === 'waiting' ? (
          <LinkShell name={name}>
            <Message title="Waiting for approval" score={<span className="inline-block w-10 h-10 rounded-full border-4 border-amber-200 border-t-amber-500 animate-spin" aria-hidden />}>
              Thank you, {name}. The church office has been told you are ready. Your questions will appear here as soon as they approve the start. You can keep this page open, or open this same link again later.
            </Message>
            <CaringStep note="Preview only: in the real flow, the Caring Department approves this from the application. Applicants never see this box.">
              <div className="flex justify-center">
                <button type="button" onClick={() => go('exam')} className={simulateBtn}>
                  <PlayCircle size={15} aria-hidden /> Simulate Caring Dept: Approve Exam Start
                </button>
              </div>
            </CaringStep>
          </LinkShell>
        ) : phase === 'exam' ? (
          <LinkShell name={name}>
            <ExamQuestionForm layout={device} name={name} questions={candidateQuestions} answers={answers}
              onPick={(id, i) => setAnswers((a) => ({ ...a, [id]: i }))}
              onSubmit={() => go('submitted')} />
          </LinkShell>
        ) : (
          <LinkShell name={name}>
            {released ? (
              <ExamResultSheet name={name} questions={candidateQuestions} answers={answers} answerKey={key}
                score={result.score} total={result.total} passCount={result.passCount} passed={result.passed}
                submittedAt={new Date().toISOString()} />
            ) : <ProcessingMessage name={name} />}
            <CaringStep note={released
              ? 'Preview only: this is what the applicant sees after Caring releases the result. Nothing was saved.'
              : 'Preview only: the Caring Department reviews the auto-calculated score before the applicant sees it. Applicants never see this box.'}>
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
                  <button type="button" onClick={() => go('released')} className={simulateBtn}>
                    <BadgeCheck size={15} aria-hidden /> Simulate Caring Dept: Approve &amp; Release Result
                  </button>
                )}
                {!released && (
                  <button type="button" onClick={() => setShowMarks((v) => !v)} aria-expanded={showMarks} className={`${plainBtn} text-indigo-700`}>
                    <Eye size={15} aria-hidden /> {showMarks ? 'Hide Answers' : 'View Answers'}
                  </button>
                )}
                {released && (
                  <button type="button" onClick={restart} className={`${plainBtn} text-slate-700`}>
                    <RotateCcw size={15} aria-hidden /> Start Again
                  </button>
                )}
              </div>
            </CaringStep>
            <div className="px-5 pb-6 space-y-4">
              {showMarks && !released && (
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
                          {picked === undefined && <p className="mt-1 ml-[26px] text-xs font-semibold text-red-700">Not answered (no mark)</p>}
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
          </LinkShell>
        )}
      </div>
      </div>
    </div>
  )
}

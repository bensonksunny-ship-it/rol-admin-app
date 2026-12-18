import { useEffect, useRef, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, Clock, LayoutGrid } from 'lucide-react'
import { examPassCount, EXAM_DURATION_MINUTES } from '../../constants/baptismExam'

// Phones (under 768px) get one question per screen; wider screens the full list.
const PHONE_QUERY = '(max-width: 767px)'
function useIsPhone() {
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia?.(PHONE_QUERY).matches)
  useEffect(() => {
    const mq = window.matchMedia?.(PHONE_QUERY)
    if (!mq) return undefined
    const on = () => setPhone(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  return !!phone
}

const submitCls = 'min-h-[48px] px-6 rounded-xl bg-[#1e3a5f] text-white text-sm font-bold disabled:opacity-50'

/**
 * The applicant's exam paper: question list + Submit. Used by the live link
 * (pages/BaptismExam.jsx → ExamStage) and the staff preview (BaptismExamPreview.jsx).
 *   layout 'auto'    — one question per screen on phones, the full list otherwise
 *          'mobile'  — always one per screen (the preview's Mobile toggle)
 *          'desktop' — always the full list
 * questions = [{ id, text, options }] (never answers); answers = { [id]: optionIndex }.
 */
export default function ExamQuestionForm({ layout = 'auto', startedAt, name = '', onSubmit, ...props }) {
  const phone = useIsPhone()
  const oneAtATime = layout === 'mobile' || (layout === 'auto' && phone)
  // The clock: from `startedAt` (the live link keeps it per device) or from when this
  // paper first appeared (the preview).
  const [start] = useState(() => startedAt || Date.now())
  const endsAt = start + EXAM_DURATION_MINUTES * 60 * 1000
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const left = Math.max(0, endsAt - now)
  const timeUp = left === 0
  const autoSent = useRef(false)
  useEffect(() => {
    if (timeUp && !autoSent.current) { autoSent.current = true; onSubmit?.({ timedOut: true }) }
  }, [timeUp, onSubmit])

  const paper = { ...props, onSubmit: () => onSubmit?.({ timedOut: false }), timeUp }
  return (
    <div className="bg-slate-50/60">
      <MetaStrip name={name} total={props.questions.length} left={left} timeUp={timeUp} />
      {oneAtATime ? <OneQuestionPaper {...paper} /> : <FullPaper {...paper} />}
    </div>
  )
}

const mmss = (ms) => {
  const s = Math.ceil(ms / 1000)
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

// Sticky strip: who is writing, the pass mark and the countdown.
function MetaStrip({ name, total, left, timeUp }) {
  const low = left <= 2 * 60 * 1000
  return (
    <div className="sticky top-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-2 px-4 sm:px-6 py-3 bg-white/95 backdrop-blur border-b border-slate-200">
      {name && <p className="flex-1 min-w-0 truncate text-sm font-semibold text-slate-800">{name}</p>}
      <span className={`${name ? '' : 'flex-1'} text-sm text-slate-600`}>
        Pass mark: <b className="text-slate-900 tabular-nums">{examPassCount(total)} / {total}</b>
      </span>
      <span role="timer" aria-live={low ? 'polite' : 'off'} aria-label={timeUp ? 'Time is up' : `Time left ${mmss(left)}`}
        className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-sm font-bold tabular-nums ${timeUp || low ? 'border-red-200 bg-red-50 text-red-700' : 'border-slate-200 bg-slate-50 text-slate-800'}`}>
        <Clock size={15} aria-hidden /> {timeUp ? 'Time up' : mmss(left)}
      </span>
    </div>
  )
}

function FullPaper({ questions, answers, onPick, busy = false, error = '', onSubmit, timeUp }) {
  const answered = questions.filter((q) => answers[q.id] !== undefined).length
  return (
    <div className="px-4 sm:px-6 pt-5">
      <ol className="grid gap-4 lg:grid-cols-2">
        {questions.map((q, i) => {
          const done = answers[q.id] !== undefined
          return (
            <li key={q.id} className={`rounded-2xl border bg-white p-5 shadow-sm transition-colors ${done ? 'border-[#1e3a5f]/30' : 'border-slate-200'}`}>
              <p className="text-xs font-bold text-slate-500">Question {i + 1}</p>
              <p className="mt-1 text-[15px] leading-snug font-semibold text-slate-900 break-words">{q.text}</p>
              <Options q={q} label={`Question ${i + 1}`} picked={answers[q.id]} busy={busy || timeUp} onPick={onPick} className="mt-4 space-y-2" />
            </li>
          )
        })}
      </ol>
      {error && <p className="mt-4 text-sm text-red-600" role="alert">{error}</p>}
      <div className="sticky bottom-0 mt-5 -mx-4 sm:-mx-6 px-4 sm:px-6 py-3 bg-white/95 backdrop-blur border-t border-slate-200 flex items-center gap-3">
        <p className="flex-1 text-sm text-slate-600"><b className="text-slate-900 tabular-nums">{answered} of {questions.length}</b> answered</p>
        <button type="button" disabled={busy || (answered !== questions.length && !timeUp)} onClick={onSubmit} className={submitCls}>
          {busy ? 'Submitting…' : 'Submit answers'}
        </button>
      </div>
    </div>
  )
}

const LETTERS = 'ABCDE'

function Options({ q, label, picked, busy, onPick, className }) {
  return (
    <div className={className} role="radiogroup" aria-label={label}>
      {q.options.map((opt, oi) => {
        const checked = picked === oi
        return (
          <label key={oi} className={`flex items-center gap-3 min-h-[48px] rounded-xl border px-3.5 py-2.5 text-sm transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[#1e3a5f]/40 ${busy ? 'cursor-default' : 'cursor-pointer'} ${checked ? 'border-[#1e3a5f] bg-blue-50 text-slate-900 font-semibold ring-1 ring-[#1e3a5f]' : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'}`}>
            <input type="radio" name={q.id} checked={checked} disabled={busy} onChange={() => onPick(q.id, oi)} className="sr-only" />
            <span aria-hidden className={`w-7 h-7 flex-shrink-0 rounded-full flex items-center justify-center text-xs font-bold ${checked ? 'bg-[#1e3a5f] text-white' : 'border border-slate-300 text-slate-500'}`}>
              {checked ? <Check size={15} strokeWidth={3} /> : LETTERS[oi]}
            </span>
            <span className="min-w-0 break-words">{opt}</span>
          </label>
        )
      })}
    </div>
  )
}

function OneQuestionPaper({ questions, answers, onPick, busy = false, error = '', onSubmit, timeUp }) {
  const [idx, setIdx] = useState(0)
  const [showGrid, setShowGrid] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const topRef = useRef(null)
  const total = questions.length
  const i = Math.min(idx, total - 1)
  const q = questions[i]
  const answered = questions.filter((x) => answers[x.id] !== undefined).length
  const missing = questions.map((x, n) => (answers[x.id] === undefined ? n : -1)).filter((n) => n >= 0)
  const isLast = i === total - 1

  const goTo = (n) => {
    setIdx(Math.max(0, Math.min(total - 1, n)))
    setShowGrid(false)
    setConfirming(false)
    topRef.current?.scrollIntoView({ block: 'nearest' })
  }
  const submit = () => (missing.length && !timeUp ? setConfirming(true) : onSubmit())

  return (
    <div className="flex flex-col">
      <div ref={topRef} className="px-4 pt-4 pb-3 border-b border-slate-100 space-y-2 scroll-mt-2">
        <div className="flex items-center gap-2">
          <p className="flex-1 text-sm font-bold text-slate-800">Question {i + 1} of {total}</p>
          <button type="button" onClick={() => setShowGrid((v) => !v)} aria-expanded={showGrid}
            className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50">
            <LayoutGrid size={14} aria-hidden /> All questions
          </button>
        </div>
        <div className="h-2 rounded-full bg-slate-200 overflow-hidden" role="progressbar" aria-label="Answered"
          aria-valuemin={0} aria-valuemax={total} aria-valuenow={answered}>
          <div className="h-full bg-[#1e3a5f] transition-all" style={{ width: `${total ? (answered / total) * 100 : 0}%` }} />
        </div>
        <p className="text-xs text-slate-600">{answered} of {total} answered</p>
        {showGrid && (
          <div className="pt-1">
            <div className="grid grid-cols-5 gap-2">
              {questions.map((x, n) => {
                const done = answers[x.id] !== undefined
                return (
                  <button key={x.id} type="button" onClick={() => goTo(n)} aria-current={n === i ? 'step' : undefined}
                    aria-label={`Question ${n + 1}${done ? ', answered' : ', not answered'}`}
                    className={`min-h-[44px] rounded-lg text-sm font-bold border-2 ${done ? 'bg-[#1e3a5f] border-[#1e3a5f] text-white' : 'bg-white border-slate-300 text-slate-700'} ${n === i ? 'ring-2 ring-offset-1 ring-amber-400' : ''}`}>
                    {n + 1}
                  </button>
                )
              })}
            </div>
            <p className="mt-2 text-[11px] text-slate-500">Filled = answered. Tap a number to go to that question.</p>
          </div>
        )}
      </div>

      <div className="px-4 py-4 space-y-4">
        <p className="text-base leading-snug font-semibold text-slate-900 break-words">{q.text}</p>
        <Options q={q} label={`Question ${i + 1}`} picked={answers[q.id]} busy={busy || timeUp} onPick={onPick} className="space-y-2.5" />
      </div>

      {error && <p className="px-4 pb-2 text-sm text-red-600" role="alert">{error}</p>}

      {/* Bottom bar stays on screen, so the unanswered warning sits in it, above the buttons. */}
      <div className="sticky bottom-0 px-4 py-3 bg-white/95 backdrop-blur border-t border-slate-200">
        {confirming && (
          <div className="mb-3 rounded-xl border border-amber-300 bg-amber-50 p-3 space-y-2" role="alert">
            <p className="text-sm font-bold text-amber-900">
              {missing.length === 1 ? '1 question is' : `${missing.length} questions are`} not answered: {missing.map((n) => n + 1).join(', ')}
            </p>
            <p className="text-xs text-amber-900">An unanswered question gets no mark. You can submit only once.</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => goTo(missing[0])}
                className="min-h-[44px] px-4 rounded-xl bg-white border border-amber-300 text-sm font-bold text-amber-900">
                Go to question {missing[0] + 1}
              </button>
              <button type="button" disabled={busy} onClick={onSubmit} className={submitCls}>
                {busy ? 'Submitting…' : 'Submit anyway'}
              </button>
            </div>
          </div>
        )}
      <div className="flex items-center gap-3">
        <button type="button" onClick={() => goTo(i - 1)} disabled={i === 0}
          className="inline-flex items-center gap-1 min-h-[48px] px-4 rounded-xl border border-slate-300 text-sm font-bold text-slate-700 disabled:opacity-40">
          <ChevronLeft size={18} aria-hidden /> Previous
        </button>
        <span className="flex-1" />
        {isLast ? (
          <button type="button" disabled={busy} onClick={submit} className={submitCls}>
            {busy ? 'Submitting…' : 'Submit answers'}
          </button>
        ) : (
          <button type="button" onClick={() => goTo(i + 1)}
            className="inline-flex items-center gap-1 min-h-[48px] px-5 rounded-xl bg-[#1e3a5f] text-white text-sm font-bold">
            Next <ChevronRight size={18} aria-hidden />
          </button>
        )}
      </div>
      </div>
    </div>
  )
}

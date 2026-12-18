import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ClipboardPaste, Download, ListChecks, Pencil, PlayCircle, Plus, Save, X } from 'lucide-react'
import { openBaptismExamSetPrint } from '../../utils/baptismExamPrint'
import { useAuth } from '../../context/AuthContext'
import { subscribeBaptismExamBank, saveBaptismExamSets } from '../../services/firestore'
import {
  EXAM_SET_KEYS, EXAM_QUESTIONS_PER_SET, EXAM_MIN_OPTIONS, EXAM_MAX_OPTIONS, BAPTISM_EXAM_PASS_PERCENT,
  examSetLabel, examPassCount, examQuestionProblem, examSetReadyCount,
} from '../../constants/baptismExam'
import FloatingToast from '../FloatingToast'
import BulkPasteQuestions, { ExamOptionList } from './BulkPasteQuestions'
import BulkPasteAnswers from './BulkPasteAnswers'
import BaptismExamPreview from './BaptismExamPreview'
import useFloatingToast from '../../hooks/useFloatingToast'

const clone = (v) => JSON.parse(JSON.stringify(v))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const TILE = 'rounded-2xl border border-slate-200/80 bg-white dark:bg-slate-900 dark:border-slate-700 shadow-sm'
const INPUT = 'w-full min-w-0 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-sm text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-200 focus:border-indigo-400'

/** One question: a summary line that opens into the editor. */
function QuestionRow({ q, index, open, onToggle, onChange }) {
  const problem = examQuestionProblem(q)
  const setOption = (i, v) => onChange({ ...q, options: q.options.map((o, x) => (x === i ? v : o)) })
  const removeOption = (i) => onChange({
    ...q,
    options: q.options.filter((_, x) => x !== i),
    answer: q.answer === null || q.answer === i ? null : q.answer > i ? q.answer - 1 : q.answer,
  })
  return (
    <li className={TILE}>
      <button type="button" onClick={onToggle} aria-expanded={open} className="w-full flex items-start gap-3 px-4 py-3 text-left">
        <span className={`w-7 h-7 flex-shrink-0 rounded-full flex items-center justify-center text-xs font-bold ${problem ? 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400' : 'bg-emerald-600 text-white'}`}>
          {index + 1}
        </span>
        <span className="min-w-0 flex-1">
          <span className={`block text-sm break-words ${q.text.trim() ? 'font-semibold text-slate-800 dark:text-slate-100' : 'text-slate-400'}`}>
            {q.text.trim() || 'Not written yet'}
          </span>
          {!open && q.options.some((o) => o.trim()) && <ExamOptionList q={q} />}
          {problem && <span className="block mt-1 text-xs text-amber-700 dark:text-amber-400">{problem}</span>}
        </span>
        <span className="flex-shrink-0 inline-flex items-center gap-1.5 text-sm font-semibold text-indigo-700 dark:text-indigo-300">
          {open ? 'Close' : <><Pencil size={14} aria-hidden /> Edit</>}
        </span>
      </button>
      {open && (
        <div className="px-4 pb-4 space-y-3">
          <textarea rows={2} value={q.text} onChange={(e) => onChange({ ...q, text: e.target.value })}
            placeholder="Type the question" aria-label={`Question ${index + 1}`} className={INPUT} />
          <fieldset className="space-y-2">
            <legend className="text-xs text-slate-500 dark:text-slate-400 mb-1.5">Select the circle beside the correct answer.</legend>
            {q.options.map((o, i) => (
              <div key={i} className="flex items-center gap-2">
                <input type="radio" name={`answer-${q.id}`} checked={q.answer === i} onChange={() => onChange({ ...q, answer: i })}
                  aria-label={`Option ${i + 1} is the correct answer`} className="w-5 h-5 flex-shrink-0 accent-emerald-600" />
                <input value={o} onChange={(e) => setOption(i, e.target.value)} placeholder={`Option ${i + 1}`} aria-label={`Option ${i + 1}`}
                  className={INPUT} />
                <button type="button" onClick={() => removeOption(i)} disabled={q.options.length <= EXAM_MIN_OPTIONS} aria-label={`Remove option ${i + 1}`}
                  className="w-9 h-9 flex-shrink-0 rounded-lg flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 disabled:opacity-30 disabled:pointer-events-none">
                  <X size={16} />
                </button>
              </div>
            ))}
          </fieldset>
          {q.options.length < EXAM_MAX_OPTIONS && (
            <button type="button" onClick={() => onChange({ ...q, options: [...q.options, ''] })}
              className="inline-flex items-center gap-1 min-h-[36px] text-sm font-semibold text-indigo-700 dark:text-indigo-300">
              <Plus size={14} /> Add option
            </button>
          )}
        </div>
      )}
    </li>
  )
}

/**
 * Application Questions → Baptism Confirmation Exam: the three question sets for the Baptism
 * Confirmation (Exam), 20 MCQs each for 1 mark. Unfinished sets can be saved; only
 * complete sets are given out, one per applicant, picked by the app when the exam link
 * is sent. Links already sent keep the questions they were sent with.
 */
export default function BaptismExamSetsPanel({ onDirtyChange }) {
  const { userProfile } = useAuth()
  const [saved, setSaved] = useState(null)
  const [drafts, setDrafts] = useState(null)
  const [tab, setTab] = useState(EXAM_SET_KEYS[0])
  const [openId, setOpenId] = useState('')
  const [pasting, setPasting] = useState('') // '' | 'questions' | 'answers'
  const [pasteText, setPasteText] = useState({}) // per set, so switching sets keeps it
  const [pasteAnswers, setPasteAnswers] = useState({})
  const [pasteKey, setPasteKey] = useState({}) // Paste Answers (Bulk) text, per set
  const [saving, setSaving] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const closePreview = useCallback(() => setPreviewing(false), [])
  const [loadError, setLoadError] = useState('')
  const [toast, showToast] = useFloatingToast()
  const draftsRef = useRef(null)
  const savedRef = useRef(null)
  useEffect(() => { draftsRef.current = drafts; savedRef.current = saved }, [drafts, saved])

  useEffect(() => subscribeBaptismExamBank((next) => {
    // Someone else saved: take their version of any set not being edited here.
    const cur = draftsRef.current; const prev = savedRef.current
    setDrafts(cur && prev
      ? Object.fromEntries(EXAM_SET_KEYS.map((k) => [k, same(cur[k], prev[k]) ? clone(next[k]) : cur[k]]))
      : clone(next))
    setSaved(next)
    setLoadError('')
  }, (err) => setLoadError(err?.code === 'permission-denied'
    ? 'The question sets could not be opened. You may not have access, or the database rules are not deployed yet.'
    : 'Could not load the question sets. Please check your connection.')), [])

  const dirtyKeys = useMemo(() => (drafts && saved ? EXAM_SET_KEYS.filter((k) => !same(drafts[k], saved[k])) : []), [drafts, saved])

  useEffect(() => { onDirtyChange?.(dirtyKeys) }, [dirtyKeys, onDirtyChange])

  if (loadError) return <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">{loadError}</p>
  if (!drafts || !saved) return <p className="text-sm text-slate-400 py-10 text-center">Loading…</p>

  const set = drafts[tab]
  const completeCount = EXAM_SET_KEYS.filter((k) => examSetReadyCount(saved[k]) === EXAM_QUESTIONS_PER_SET).length
  const changeQuestion = (nq) => setDrafts((d) => ({ ...d, [tab]: { questions: d[tab].questions.map((q) => (q.id === nq.id ? nq : q)) } }))

  const save = async () => {
    setSaving(true)
    try {
      await saveBaptismExamSets(Object.fromEntries(dirtyKeys.map((k) => [k, drafts[k]])), userProfile?.displayName || userProfile?.email || '')
      const unfinished = dirtyKeys.filter((k) => examSetReadyCount(drafts[k]) < EXAM_QUESTIONS_PER_SET)
      showToast(unfinished.length
        ? `Saved. ${unfinished.map(examSetLabel).join(' and ')} won't be given out until all ${EXAM_QUESTIONS_PER_SET} questions are ready.`
        : 'Saved. New exam links can use these questions.')
    } catch (err) {
      console.error('saveBaptismExamSets', err)
      showToast(err?.code === 'permission-denied'
        ? 'Not allowed to save (or the database rules are not deployed yet).'
        : 'Could not save. Please check your connection and try again.', 'error')
    }
    setSaving(false)
  }

  return (
    <div className="max-w-3xl mx-auto w-full space-y-4 pb-28">
      <div className="space-y-1">
        <h2 className="text-lg font-bold text-slate-900 dark:text-slate-50">Baptism Confirmation Exam</h2>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Each set has {EXAM_QUESTIONS_PER_SET} questions for {EXAM_QUESTIONS_PER_SET} marks; {examPassCount(EXAM_QUESTIONS_PER_SET)} marks ({BAPTISM_EXAM_PASS_PERCENT}%) is a pass.
          The app gives each applicant one complete set when their exam link is sent. Links already sent keep their questions.
        </p>
        {completeCount < EXAM_SET_KEYS.length && (
          <p className="text-sm text-amber-800 dark:text-amber-400">
            {completeCount === 0
              ? 'No saved set is complete yet, so exam links can’t be sent.'
              : `Only ${completeCount} of ${EXAM_SET_KEYS.length} saved sets ${completeCount === 1 ? 'is' : 'are'} complete, so applicants only get ${completeCount === 1 ? 'that one' : 'those'}.`}
          </p>
        )}
      </div>

      <div role="tablist" aria-label="Question sets" className="grid grid-cols-3 gap-2">
        {EXAM_SET_KEYS.map((k) => {
          const ready = examSetReadyCount(drafts[k])
          const complete = ready === EXAM_QUESTIONS_PER_SET
          const on = tab === k
          return (
            <button key={k} type="button" role="tab" aria-selected={on} onClick={() => { setTab(k); setOpenId('') }}
              className={`rounded-2xl border px-3 py-3 text-left transition-colors ${on ? 'border-indigo-600 bg-indigo-50 dark:bg-indigo-500/10' : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800'}`}>
              <span className="flex items-center gap-1.5 text-sm font-bold text-slate-900 dark:text-slate-50">
                {examSetLabel(k)}
                {dirtyKeys.includes(k) && <span className="w-2 h-2 rounded-full bg-amber-500" title="Unsaved changes" />}
              </span>
              <span className={`block text-xs mt-0.5 tabular-nums ${complete ? 'text-emerald-700 dark:text-emerald-400 font-semibold' : 'text-slate-500 dark:text-slate-400'}`}>
                {complete ? 'Complete' : `${ready} of ${EXAM_QUESTIONS_PER_SET} ready`}
              </span>
              <span className="block h-1 mt-2 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                <span className={`block h-full ${complete ? 'bg-emerald-600' : 'bg-indigo-500'}`} style={{ width: `${(ready / EXAM_QUESTIONS_PER_SET) * 100}%` }} />
              </span>
            </button>
          )
        })}
      </div>

      {pasting === 'answers' ? (
        <BulkPasteAnswers key={tab} label={examSetLabel(tab)} questions={set.questions}
          text={pasteKey[tab] || ''} onText={(t) => setPasteKey((p) => ({ ...p, [tab]: t }))}
          onClose={() => setPasting('')}
          onApply={(questions, message) => {
            setDrafts((d) => ({ ...d, [tab]: { questions } }))
            setPasteKey((p) => ({ ...p, [tab]: '' }))
            setPasting(''); setOpenId('')
            showToast(message)
          }} />
      ) : pasting ? (
        <BulkPasteQuestions key={tab} label={examSetLabel(tab)} questions={set.questions}
          text={pasteText[tab] || ''} onText={(t) => setPasteText((p) => ({ ...p, [tab]: t }))}
          answers={pasteAnswers[tab] || ''} onAnswers={(t) => setPasteAnswers((p) => ({ ...p, [tab]: t }))}
          onClose={() => setPasting('')}
          onApply={(questions, message) => {
            setDrafts((d) => ({ ...d, [tab]: { questions } }))
            setPasteText((p) => ({ ...p, [tab]: '' })); setPasteAnswers((p) => ({ ...p, [tab]: '' }))
            setPasting(''); setOpenId('')
            showToast(message)
          }} />
      ) : (
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setPasting('questions')}
            className="inline-flex items-center gap-2 min-h-[40px] px-4 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-sm font-bold text-indigo-700 dark:text-indigo-300 hover:bg-slate-50 dark:hover:bg-slate-800">
            <ClipboardPaste size={16} aria-hidden /> Paste Questions (Bulk)
          </button>
          <button type="button" onClick={() => setPasting('answers')}
            className="inline-flex items-center gap-2 min-h-[40px] px-4 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-sm font-bold text-indigo-700 dark:text-indigo-300 hover:bg-slate-50 dark:hover:bg-slate-800">
            <ListChecks size={16} aria-hidden /> Paste Answers (Bulk)
          </button>
          <button type="button" onClick={() => setPreviewing(true)}
            className="inline-flex items-center gap-2 min-h-[40px] px-4 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-sm font-bold text-emerald-700 dark:text-emerald-300 hover:bg-slate-50 dark:hover:bg-slate-800">
            <PlayCircle size={16} aria-hidden /> Preview / Demo Exam
          </button>
          <button type="button"
            onClick={() => {
              if (!openBaptismExamSetPrint(tab, saved[tab], { unsavedChanges: dirtyKeys.includes(tab) })) {
                showToast('The download window was blocked. Allow pop-ups for this site and try again.', 'error')
              }
            }}
            className="inline-flex items-center gap-2 min-h-[40px] px-4 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-sm font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800">
            <Download size={16} aria-hidden /> Download Questions (PDF)
          </button>
        </div>
      )}
      {previewing && (
        <BaptismExamPreview setKey={tab} set={saved[tab]} displayName={userProfile?.displayName || ''}
          unsavedChanges={dirtyKeys.includes(tab)} onClose={closePreview} />
      )}

      <ol className="space-y-2" hidden={!!pasting}>
        {set.questions.map((q, i) => (
          <QuestionRow key={`${tab}-${q.id}`} q={q} index={i} open={openId === q.id}
            onToggle={() => setOpenId((v) => (v === q.id ? '' : q.id))} onChange={changeQuestion} />
        ))}
      </ol>

      {dirtyKeys.length > 0 && (
        <div className="fixed left-1/2 -translate-x-1/2 bottom-24 lg:bottom-6 z-40 w-[calc(100%-2rem)] max-w-3xl">
          <div className="flex items-center gap-3 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-xl px-4 py-3">
            <p className="flex-1 min-w-0 text-xs sm:text-sm text-slate-600 dark:text-slate-300 truncate">
              Unsaved changes in {dirtyKeys.map(examSetLabel).join(', ')}
            </p>
            {dirtyKeys.includes(tab) && (
              <button type="button" onClick={() => setDrafts((d) => ({ ...d, [tab]: clone(saved[tab]) }))}
                className="min-h-[40px] px-3 rounded-xl text-sm font-semibold text-slate-500 hover:text-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap">
                Discard
              </button>
            )}
            <button type="button" onClick={save} disabled={saving}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-indigo-600 text-white text-sm font-bold hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap">
              <Save size={15} /> {saving ? 'Saving…' : 'Save Changes'}
            </button>
          </div>
        </div>
      )}
      <FloatingToast toast={toast} />
    </div>
  )
}

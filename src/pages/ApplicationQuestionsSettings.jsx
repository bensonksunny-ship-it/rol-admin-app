import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Eye, ListChecks, Pencil, Plus, Save, Trash2, X } from 'lucide-react'
import ApplicationFormsPanel from '../components/applications/ApplicationFormsPanel'
import BaptismExamSetsPanel from '../components/applications/BaptismExamSetsPanel'
import { useAuth } from '../context/AuthContext'
import { subscribeApplicationReviewTemplates, saveApplicationReviewTemplates } from '../services/firestore'
import {
  TEMPLATE_KEYS, TEMPLATE_META, DEFAULT_TEMPLATES, MCQ_DEFAULT_OPTIONS, MIN_MCQ_OPTIONS, QUESTION_TYPES, MAX_ANSWER_LENGTH, normalizeTemplate, normalizeQuestion, fillInstructions,
} from '../constants/applicationReviewTemplates'
import { FORM_KEYS, FORM_META } from '../constants/applicationFormQuestions'
import { canEditApplicationQuestions } from '../utils/access'
import ReviewQuestionFields from '../components/ReviewQuestionFields'
import FloatingToast from '../components/FloatingToast'
import useFloatingToast from '../hooks/useFloatingToast'

const clone = (v) => JSON.parse(JSON.stringify(v))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const newKey = () => `q_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

const CARD = 'rounded-2xl border border-slate-200/80 bg-white dark:bg-slate-900 dark:border-slate-700 shadow-sm'
const INPUT = 'w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-sm text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-200 focus:border-indigo-400'
const LABEL = 'block text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1'
const ICON_BTN = 'w-8 h-8 rounded-lg border border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-300 flex items-center justify-center hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-30 disabled:hover:bg-transparent'

/** Problems that block saving one template (empty question text, an MCQ without two distinct options). */
function problemsOf(t) {
  const out = []
  if (!t.questions.length) out.push('Add at least one question.')
  t.questions.forEach((q, i) => {
    if (!q.text.trim()) out.push(`Question ${i + 1} has no text.`)
    if (q.type !== 'choice') return
    const opts = q.options.map((o) => o.trim().toLowerCase()).filter(Boolean)
    if (opts.length < MIN_MCQ_OPTIONS) out.push(`Question ${i + 1} needs at least ${MIN_MCQ_OPTIONS} options.`)
    else if (new Set(opts).size !== opts.length) out.push(`Question ${i + 1} has the same option twice.`)
  })
  return out
}

function QuestionCard({ q, index, onChange, onDelete }) {
  const set = (patch) => onChange({ ...q, ...patch })
  const setOptions = (options) => set({ options })
  const isYesNo = q.options.length === 2 && q.options[0].trim() === 'Yes' && q.options[1].trim() === 'No'
  const isText = q.type === 'long' || q.type === 'short'
  // Switching to MCQ starts with Yes / No; a text type keeps no options.
  const setType = (type) => set(type === 'choice'
    ? { type, options: q.options.length >= MIN_MCQ_OPTIONS ? q.options : [...MCQ_DEFAULT_OPTIONS], placeholder: '', maxLength: 0 }
    : { type, options: [], placeholder: q.placeholder || '', maxLength: q.maxLength || 0 })
  return (
    <div id={`aq-${q.key}`} className={`${CARD} p-4 space-y-3 scroll-mt-24`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-black px-2 py-1 rounded-lg bg-indigo-100 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">Q{index + 1}</span>
        <div role="radiogroup" aria-label={`Answer type for question ${index + 1}`} className="inline-flex rounded-lg border border-slate-300 dark:border-slate-600 overflow-hidden">
          {QUESTION_TYPES.map((t) => (
            <button key={t.value} type="button" role="radio" aria-checked={q.type === t.value} title={t.hint} onClick={() => q.type !== t.value && setType(t.value)}
              className={`h-8 px-3 text-xs font-bold border-r last:border-r-0 border-slate-300 dark:border-slate-600 transition-colors ${q.type === t.value ? 'bg-indigo-600 text-white' : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700'}`}>
              {t.label}
            </button>
          ))}
        </div>
        <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer select-none">
          <input type="checkbox" checked={q.required} onChange={(e) => set({ required: e.target.checked })} className="w-4 h-4 accent-indigo-600" />
          Required
        </label>
        <div className="ml-auto flex items-center gap-1.5">
          <button type="button" className={`${ICON_BTN} text-red-600 border-red-200 hover:bg-red-50`} onClick={onDelete} aria-label="Delete question" title="Delete question"><Trash2 size={15} /></button>
        </div>
      </div>

      <label className="block">
        <span className={LABEL}>Question</span>
        <textarea rows={2} value={q.text} onChange={(e) => set({ text: e.target.value })} placeholder="e.g. Does the applicant attend the cell group regularly?" className={`${INPUT} resize-y`} />
      </label>
      <label className="block">
        <span className={LABEL}>Helper / hint text (optional)</span>
        <input value={q.hint} onChange={(e) => set({ hint: e.target.value })} placeholder="Shown in small text under the question" className={INPUT} />
      </label>

      {isText ? (
        <div className="rounded-xl bg-slate-50/70 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700 p-3 space-y-3">
          <span className={`${LABEL} mb-0`}>{q.type === 'long' ? 'Paragraph answer' : 'Short answer'} <span className="normal-case font-semibold tracking-normal text-slate-400">(the reviewer writes {q.type === 'long' ? 'a few lines' : 'one line'})</span></span>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="block sm:col-span-2">
              <span className={LABEL}>Placeholder (optional)</span>
              <input value={q.placeholder || ''} onChange={(e) => set({ placeholder: e.target.value })} placeholder={q.type === 'long' ? 'Write your answer…' : 'Your answer'} className={INPUT} />
            </label>
            <label className="block">
              <span className={LABEL}>Max characters</span>
              <input type="number" min={0} max={MAX_ANSWER_LENGTH} inputMode="numeric" value={q.maxLength || ''}
                onChange={(e) => set({ maxLength: Math.min(Math.max(parseInt(e.target.value, 10) || 0, 0), MAX_ANSWER_LENGTH) })}
                placeholder="No limit" className={INPUT} />
            </label>
          </div>
          {q.type === 'long'
            ? <textarea disabled rows={3} placeholder={q.placeholder || 'Write your answer…'} aria-label="What the reviewer sees" className={`${INPUT} resize-none opacity-70 cursor-not-allowed`} />
            : <input disabled placeholder={q.placeholder || 'Your answer'} aria-label="What the reviewer sees" className={`${INPUT} opacity-70 cursor-not-allowed`} />}
        </div>
      ) : (
      <div className="rounded-xl bg-slate-50/70 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700 p-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className={`${LABEL} mb-0`}>Options <span className="normal-case font-semibold tracking-normal text-slate-400">(the reviewer picks one · at least {MIN_MCQ_OPTIONS})</span></span>
          {!isYesNo && (
            <button type="button" onClick={() => setOptions([...MCQ_DEFAULT_OPTIONS])}
              className="text-[11px] font-bold px-2 py-1 rounded-lg border border-emerald-200 text-emerald-700 bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-500/10 dark:border-emerald-500/30 dark:text-emerald-300">
              Use Yes / No
            </button>
          )}
        </div>
        {q.options.map((opt, oi) => (
          <div key={oi} className="flex items-center gap-1.5">
            <span className="w-6 text-center text-xs font-bold text-slate-400 flex-shrink-0">{String.fromCharCode(65 + (oi % 26))}</span>
            <input value={opt} onChange={(e) => setOptions(q.options.map((o, j) => (j === oi ? e.target.value : o)))} placeholder={`Option ${oi + 1}`}
              aria-label={`Option ${oi + 1}`} className={`${INPUT} min-w-0`} />
            <button type="button" className={ICON_BTN} disabled={q.options.length <= MIN_MCQ_OPTIONS} onClick={() => setOptions(q.options.filter((_, j) => j !== oi))}
              aria-label={`Remove option ${oi + 1}`} title={q.options.length <= MIN_MCQ_OPTIONS ? `An MCQ needs at least ${MIN_MCQ_OPTIONS} options` : 'Remove option'}><X size={15} /></button>
          </div>
        ))}
        <button type="button" onClick={() => setOptions([...q.options, ''])} className="text-xs font-bold text-indigo-600 dark:text-indigo-300 hover:underline">+ Add Option</button>
      </div>
      )}
    </div>
  )
}

/** View mode: one question as the reviewer will meet it — type, required, options. */
function QuestionView({ q, index }) {
  const typeLabel = QUESTION_TYPES.find((t) => t.value === q.type)?.label || 'MCQ'
  return (
    <div className={`${CARD} p-4 sm:p-5 space-y-2.5`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-black px-2 py-1 rounded-lg bg-indigo-100 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">Q{index + 1}</span>
        <span className="text-[11px] font-bold px-2 py-1 rounded-lg bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">{typeLabel}</span>
        {q.required
          ? <span className="text-[11px] font-bold px-2 py-1 rounded-lg bg-rose-50 text-rose-600 dark:bg-rose-500/10 dark:text-rose-300">Required</span>
          : <span className="text-[11px] font-semibold px-2 py-1 rounded-lg bg-slate-50 text-slate-400 dark:bg-slate-800">Optional</span>}
      </div>
      <p className="text-sm font-semibold leading-relaxed text-slate-800 dark:text-slate-100 whitespace-pre-line">{q.text || <span className="text-slate-400 italic">No question text</span>}</p>
      {q.hint && <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">{q.hint}</p>}
      {q.type === 'choice' ? (
        <div className="flex flex-wrap gap-2 pt-0.5">
          {q.options.filter((o) => o.trim()).map((opt, oi) => (
            <span key={`${oi}-${opt}`} className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-200">
              <span className="text-slate-400">{String.fromCharCode(65 + (oi % 26))}</span> {opt}
            </span>
          ))}
        </div>
      ) : (
        <p className="text-xs text-slate-500 dark:text-slate-400 rounded-lg border border-dashed border-slate-300 dark:border-slate-600 px-3 py-2">
          {q.type === 'long' ? 'Paragraph answer' : 'Short answer'}{q.placeholder ? ` · “${q.placeholder}”` : ''}{q.maxLength > 0 ? ` · max ${q.maxLength} characters` : ''}
        </p>
      )}
    </div>
  )
}

const TABS = [
  ...FORM_KEYS.map((k) => ({ key: k, label: FORM_META[k].title, sub: 'Application form' })),
  { key: 'exam', label: 'Baptism Confirmation Exam', sub: '3 question sets' },
  { key: 'review', label: 'Reviewer Questions', sub: 'For Cell Leaders and Deacons' },
]

/**
 * Application Questions: one tab per thing being edited — the three application forms,
 * the Baptism Confirmation Exam (3 sets) and the reviewer questions (Cell Leader /
 * Deacon). An opened tab stays mounted, so switching tabs never drops unsaved edits.
 */
export default function ApplicationQuestionsSettings({ embedded = false }) {
  const { userProfile, isFounder, isSeniorPastor } = useAuth()
  const allowed = isFounder || isSeniorPastor || canEditApplicationQuestions(userProfile)
  const [tab, setTab] = useState(FORM_KEYS[0])
  const [form, setForm] = useState(FORM_KEYS[0]) // the form last shown
  const [opened, setOpened] = useState({})
  const [dirtyForms, setDirtyForms] = useState([])
  const [dirtySets, setDirtySets] = useState([])
  const [dirtyReview, setDirtyReview] = useState([])
  if (!allowed) return <ReviewerQuestions embedded={embedded} />
  const openTab = (k) => {
    setTab(k)
    if (FORM_KEYS.includes(k)) setForm(k)
    else setOpened((o) => ({ ...o, [k]: true }))
  }
  const isDirty = (k) => (k === 'exam' ? dirtySets.length > 0 : k === 'review' ? dirtyReview.length > 0 : dirtyForms.includes(k))
  return (
    <div className={`w-full space-y-5 ${embedded ? '' : 'mx-auto'}`}>
      <div>
        <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50">Application Questions</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">Choose the form or exam you want to edit.</p>
      </div>
      <div role="tablist" aria-label="Form or exam to edit" className="grid grid-cols-2 lg:grid-cols-5 gap-2">
        {TABS.map((t) => {
          const on = tab === t.key
          return (
            <button key={t.key} type="button" role="tab" aria-selected={on} onClick={() => openTab(t.key)}
              className={`min-h-[64px] rounded-xl border px-3 py-2.5 text-left transition-colors ${on
                ? 'bg-indigo-600 border-indigo-600 text-white'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800'}`}>
              <span className="block text-sm font-bold leading-snug">{t.label}</span>
              <span className={`block text-xs mt-0.5 ${on ? 'text-indigo-100' : isDirty(t.key) ? 'text-amber-700 dark:text-amber-400' : 'text-slate-500 dark:text-slate-400'}`}>
                {isDirty(t.key) ? 'Unsaved changes' : t.sub}
              </span>
            </button>
          )
        })}
      </div>
      <div hidden={!FORM_KEYS.includes(tab)}><ApplicationFormsPanel form={form} canEdit onDirtyChange={setDirtyForms} onShowForm={openTab} /></div>
      {opened.exam && <div hidden={tab !== 'exam'}><BaptismExamSetsPanel onDirtyChange={setDirtySets} /></div>}
      {opened.review && <div hidden={tab !== 'review'}><ReviewerQuestions embedded={embedded} nested onDirtyChange={setDirtyReview} /></div>}
    </div>
  )
}

/** Reviewer Questions: instructions + questions for Cell Leaders and Deacons. */
function ReviewerQuestions({ embedded = false, nested = false, onDirtyChange }) {
  const { userProfile, isFounder, isSeniorPastor } = useAuth()
  const allowed = isFounder || isSeniorPastor || canEditApplicationQuestions(userProfile)
  const [tab, setTab] = useState(TEMPLATE_KEYS[0])
  const [saved, setSaved] = useState(null) // normalized, as last loaded from Firestore
  const [drafts, setDrafts] = useState(null)
  const [loadError, setLoadError] = useState('')
  const [saving, setSaving] = useState(false)
  const [showPreview, setShowPreview] = useState(false)
  // The page opens view-only; the pencil switches to the editor.
  const [editing, setEditing] = useState(false)
  const [previewAnswers, setPreviewAnswers] = useState({})
  const [toast, showToast] = useFloatingToast()
  const draftsRef = useRef(null)
  const savedRef = useRef(null)
  useEffect(() => { draftsRef.current = drafts; savedRef.current = saved }, [drafts, saved])

  useEffect(() => subscribeApplicationReviewTemplates((data) => {
    const next = Object.fromEntries(TEMPLATE_KEYS.map((k) => [k, normalizeTemplate(k, data?.[k])]))
    // Someone else saved: take their version for any template not being edited here.
    const cur = draftsRef.current; const prev = savedRef.current
    setDrafts(cur && prev
      ? Object.fromEntries(TEMPLATE_KEYS.map((k) => [k, same(cur[k], prev[k]) ? clone(next[k]) : cur[k]]))
      : clone(next))
    setSaved(next)
    setLoadError('')
  }, (err) => setLoadError(err?.code === 'permission-denied' ? 'You do not have access to these settings.' : 'Could not load the saved questions. Showing the defaults.')), [])

  const dirtyKeys = useMemo(() => (drafts && saved ? TEMPLATE_KEYS.filter((k) => !same(drafts[k], saved[k])) : []), [drafts, saved])

  useEffect(() => { onDirtyChange?.(dirtyKeys) }, [dirtyKeys, onDirtyChange])

  if (!allowed) {
    return (
      <div className="max-w-xl mx-auto mt-10 rounded-2xl border border-slate-200 bg-white p-6 text-center">
        <p className="font-bold text-slate-800">Application Questions & Instructions</p>
        <p className="text-sm text-slate-500 mt-1">Only the Founder, Senior Pastor, Caring, First Lady and SP Office can edit these.</p>
      </div>
    )
  }

  const t = drafts?.[tab]
  const meta = TEMPLATE_META[tab]
  const setT = (patch) => setDrafts((d) => ({ ...d, [tab]: { ...d[tab], ...patch } }))
  const setQuestions = (fn) => setDrafts((d) => ({ ...d, [tab]: { ...d[tab], questions: fn(d[tab].questions) } }))
  // A new question is a Yes / No MCQ (most review questions are); it scrolls into view.
  const addQuestion = () => {
    const key = newKey()
    setQuestions((qs) => [...qs, { key, title: '', text: '', hint: '', type: 'choice', required: true, options: [...MCQ_DEFAULT_OPTIONS], placeholder: '', maxLength: 0 }])
    setTimeout(() => {
      const el = document.getElementById(`aq-${key}`)
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      el?.querySelector('textarea')?.focus({ preventScroll: true })
    }, 50)
  }
  const problems = t ? problemsOf(t) : []
  const allProblems = drafts ? dirtyKeys.flatMap((k) => problemsOf(drafts[k]).map((p) => `${TEMPLATE_META[k].title}: ${p}`)) : []

  const save = async () => {
    if (!dirtyKeys.length) return
    if (allProblems.length) { showToast(allProblems[0], 'error'); return }
    setSaving(true)
    try {
      const payload = Object.fromEntries(dirtyKeys.map((k) => [k, {
        instructions: drafts[k].instructions,
        questions: drafts[k].questions.map((q, i) => normalizeQuestion({ ...q, options: q.options.map((o) => o.trim()).filter(Boolean) }, i)),
      }]))
      await saveApplicationReviewTemplates(payload, userProfile?.displayName || userProfile?.email || '')
      showToast(`Saved — ${dirtyKeys.length === 1 ? TEMPLATE_META[dirtyKeys[0]].title : `${dirtyKeys.length} sections`} updated for reviewers.`)
      setEditing(false)
    } catch (err) {
      console.error('saveApplicationReviewTemplates', err)
      showToast(err?.code === 'permission-denied'
        ? 'Not allowed to save (or the database rules are not deployed yet).'
        : 'Could not save. Please check your connection and try again.', 'error')
    }
    setSaving(false)
  }

  const discard = () => setDrafts((d) => ({ ...d, [tab]: clone(saved[tab]) }))
  // Leaving the editor drops unsaved edits (after asking), so view mode shows what reviewers see.
  const stopEditing = () => {
    if (dirtyKeys.length && !window.confirm('Discard your unsaved changes?')) return
    setDrafts(clone(saved))
    setEditing(false)
  }

  return (
    <div className={`w-full space-y-5 pb-32 ${embedded ? '' : 'mx-auto'}`}>
      {/* Header */}
      <div className="flex items-start gap-3">
        <span className="w-11 h-11 rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white flex items-center justify-center shadow-md shadow-indigo-500/30 flex-shrink-0">
          <ListChecks size={22} />
        </span>
        <div className="min-w-0">
          <h1 className={`${nested ? 'text-base sm:text-lg' : 'text-xl sm:text-2xl'} font-bold tracking-tight text-slate-900 dark:text-slate-50`}>{nested ? 'Reviewer Questions & Instructions' : 'Application Questions & Instructions'}</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">What Cell Leaders and Deacons see when they review Baptism and Membership applications.</p>
        </div>
        {t && (editing ? (
          <button type="button" onClick={stopEditing}
            className="ml-auto flex-shrink-0 inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-600 text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800">
            <Check size={15} /> Done
          </button>
        ) : (
          <button type="button" onClick={() => setEditing(true)} aria-label="Edit questions and instructions" title="Edit"
            className="ml-auto flex-shrink-0 inline-flex items-center gap-1.5 min-h-[40px] px-3.5 rounded-xl bg-indigo-600 text-white text-sm font-bold hover:bg-indigo-700 shadow-sm">
            <Pencil size={15} /> Edit
          </button>
        ))}
      </div>

      {/* Tabs */}
      <div className="flex gap-2 overflow-x-auto scrollbar-hide -mx-1 px-1">
        {TEMPLATE_KEYS.map((k) => (
          <button key={k} type="button" onClick={() => { setTab(k); setPreviewAnswers({}) }}
            className={`flex-shrink-0 inline-flex items-center gap-2 min-h-[40px] px-4 rounded-xl text-sm font-semibold border transition-colors ${tab === k
              ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
              : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'}`}>
            {TEMPLATE_META[k].title}
            {dirtyKeys.includes(k) && <span className={`w-2 h-2 rounded-full ${tab === k ? 'bg-amber-300' : 'bg-amber-500'}`} title="Unsaved changes" />}
          </button>
        ))}
      </div>

      {loadError && <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">{loadError}</p>}

      {!t ? (
        <p className="text-sm text-slate-400 py-10 text-center">Loading…</p>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left: about + instructions (5 / 12, 4 / 12 on very wide screens) */}
          <div className="lg:col-span-5 xl:col-span-4 space-y-5 lg:sticky lg:top-24">
            <section className="rounded-xl border border-slate-200/80 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-sm p-5 leading-relaxed">
              {!editing ? (
                <>
                  <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-2">Instructions</p>
                  {t.instructions.trim()
                    ? <p className="text-sm leading-relaxed text-slate-700 dark:text-slate-200 whitespace-pre-line">{t.instructions}</p>
                    : <p className="text-sm text-slate-400 italic">No instructions.</p>}
                </>
              ) : (<>
              <label className="block">
                <textarea rows={6} value={t.instructions} onChange={(e) => setT({ instructions: e.target.value })}
                  aria-label={`Instructions shown to the ${meta.who}`} placeholder={`Instructions shown to the ${meta.who} above the questions`}
                  className="w-full min-h-[120px] p-3 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-sm leading-relaxed text-slate-800 dark:text-slate-100 resize-y focus:outline-none focus:ring-2 focus:ring-indigo-200 focus:border-indigo-400" />
              </label>
              <p className="mt-3 text-xs leading-relaxed text-slate-400">Line breaks are kept. Write <code className="px-1 rounded bg-slate-100 dark:bg-slate-800">{'{name}'}</code> for the applicant's first name.</p>
              {same(t.instructions, DEFAULT_TEMPLATES[tab].instructions) || (
                <p className="mt-2 text-xs leading-relaxed text-slate-400">Original: “{DEFAULT_TEMPLATES[tab].instructions}”</p>
              )}
              </>)}
            </section>
          </div>

          {/* Right: questions */}
          <div className="lg:col-span-7 xl:col-span-8 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-800 dark:text-slate-100">Questions <span className="text-slate-400 font-semibold">({t.questions.length})</span></h2>
              <div className="flex items-center gap-2">
              {editing && <button type="button" onClick={addQuestion}
                className="inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-lg bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700">
                <Plus size={13} /> Add Question
              </button>}
              <button type="button" onClick={() => setShowPreview((v) => !v)}
                className="inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-lg border border-slate-300 dark:border-slate-600 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800">
                <Eye size={13} /> {showPreview ? 'Hide preview' : 'Preview as reviewer'}
              </button>
              </div>
            </div>

            {showPreview && (
              <section className={`${CARD} p-4 space-y-3 ring-2 ring-indigo-100 dark:ring-indigo-500/20`}>
                <p className="text-[10px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-300">Preview — what the {meta.who} sees (for an applicant named “Daisy”)</p>
                {t.instructions.trim() && <p className="text-xs text-slate-500 whitespace-pre-line">{fillInstructions(t.instructions, 'Daisy')}</p>}
                <ReviewQuestionFields questions={t.questions.map((q) => ({ ...q, options: q.options.filter((o) => o.trim()) }))}
                  answers={previewAnswers} onChange={(k, v) => setPreviewAnswers((a) => ({ ...a, [k]: v }))}
                  notes={tab === 'membershipDeacon' ? {} : null} onNoteChange={() => {}} accent="indigo" />
              </section>
            )}

            {!editing && t.questions.map((q, i) => <QuestionView key={q.key} q={q} index={i} />)}
            {editing && t.questions.map((q, i) => (
              <QuestionCard key={q.key} q={q} index={i}
                onChange={(nq) => setQuestions((qs) => qs.map((x, j) => (j === i ? nq : x)))}
                onDelete={() => {
                  if (!window.confirm(`Delete question ${i + 1}${q.text ? `: “${q.text.slice(0, 60)}”` : ''}?`)) return
                  setQuestions((qs) => qs.filter((_, j) => j !== i))
                }} />
            ))}

            {editing && <button type="button"
              onClick={addQuestion}
              className="w-full min-h-[48px] rounded-2xl border-2 border-dashed border-indigo-200 dark:border-indigo-500/30 text-sm font-bold text-indigo-600 dark:text-indigo-300 hover:bg-indigo-50/60 dark:hover:bg-indigo-500/10 inline-flex items-center justify-center gap-1.5">
              <Plus size={16} /> Add Question
            </button>}

            {editing && problems.length > 0 && (
              <ul className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-4 py-2 list-disc list-inside">
                {problems.map((p) => <li key={p}>{p}</li>)}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* Save bar (edit mode only) */}
      {editing && <div className="fixed left-1/2 -translate-x-1/2 bottom-24 lg:bottom-6 z-40 w-[calc(100%-2rem)] max-w-3xl">
        <div className="flex items-center gap-3 rounded-2xl bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border border-slate-200/80 dark:border-slate-700 shadow-xl px-4 py-3">
          <p className="flex-1 min-w-0 text-xs sm:text-sm text-slate-600 dark:text-slate-300 truncate">
            {dirtyKeys.length
              ? <><span className="inline-block w-2 h-2 rounded-full bg-amber-500 mr-1.5" />Unsaved changes in {dirtyKeys.map((k) => TEMPLATE_META[k].title).join(', ')}</>
              : 'All changes saved. Reviewers see these questions now.'}
          </p>
          {dirtyKeys.includes(tab) && (
            <button type="button" onClick={discard}
              className="min-h-[40px] px-3 rounded-xl text-sm font-semibold text-slate-500 hover:text-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 dark:hover:text-slate-200 whitespace-nowrap">
              Discard
            </button>
          )}
          <button type="button" onClick={save} disabled={saving || !dirtyKeys.length}
            className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-indigo-600 text-white text-sm font-bold hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap">
            <Save size={15} /> {saving ? 'Saving…' : 'Save Changes'}
          </button>
        </div>
      </div>}

      <FloatingToast toast={toast} />
    </div>
  )
}

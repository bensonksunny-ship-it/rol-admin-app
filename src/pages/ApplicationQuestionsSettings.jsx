import { useEffect, useMemo, useRef, useState } from 'react'
import { Eye, ListChecks, Plus, RotateCcw, Save, Trash2, X } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { subscribeApplicationReviewTemplates, saveApplicationReviewTemplates } from '../services/firestore'
import {
  TEMPLATE_KEYS, TEMPLATE_META, DEFAULT_TEMPLATES, MCQ_DEFAULT_OPTIONS, MIN_MCQ_OPTIONS, normalizeTemplate, normalizeQuestion, fillInstructions,
} from '../constants/applicationReviewTemplates'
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
  return (
    <div id={`aq-${q.key}`} className={`${CARD} p-4 space-y-3 scroll-mt-24`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-black px-2 py-1 rounded-lg bg-indigo-100 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">Q{index + 1}</span>
        <span className="text-[11px] font-black tracking-wider px-2 py-1 rounded-lg bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300" title="Multiple choice: the reviewer picks one option">MCQ</span>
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
    </div>
  )
}

/**
 * /settings/application-questions — the instructions and questions shown to Cell
 * Leaders (Baptism sign-off, Membership call) and Deacons (Membership interview).
 * Saved to settings/application_review_templates; the reviewer forms read it live
 * (hooks/useApplicationReviewTemplate) and fall back to the built-in defaults.
 */
export default function ApplicationQuestionsSettings({ embedded = false }) {
  const { userProfile, isFounder, isSeniorPastor } = useAuth()
  const allowed = isFounder || isSeniorPastor || canEditApplicationQuestions(userProfile)
  const [tab, setTab] = useState(TEMPLATE_KEYS[0])
  const [saved, setSaved] = useState(null) // normalized, as last loaded from Firestore
  const [drafts, setDrafts] = useState(null)
  const [loadError, setLoadError] = useState('')
  const [saving, setSaving] = useState(false)
  const [showPreview, setShowPreview] = useState(false)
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
    setQuestions((qs) => [...qs, { key, title: '', text: '', hint: '', type: 'choice', required: true, options: [...MCQ_DEFAULT_OPTIONS] }])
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
    } catch (err) {
      console.error('saveApplicationReviewTemplates', err)
      showToast(err?.code === 'permission-denied'
        ? 'Not allowed to save (or the database rules are not deployed yet).'
        : 'Could not save. Please check your connection and try again.', 'error')
    }
    setSaving(false)
  }

  const resetToDefaults = () => {
    if (!window.confirm(`Reset "${meta.title}" to the original questions and instructions? Nothing changes for reviewers until you save.`)) return
    setDrafts((d) => ({ ...d, [tab]: clone(normalizeTemplate(tab, null)) }))
  }
  const discard = () => setDrafts((d) => ({ ...d, [tab]: clone(saved[tab]) }))

  return (
    <div className={`w-full space-y-5 pb-32 ${embedded ? '' : 'max-w-6xl mx-auto'}`}>
      {/* Header */}
      <div className="flex items-start gap-3">
        <span className="w-11 h-11 rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white flex items-center justify-center shadow-md shadow-indigo-500/30 flex-shrink-0">
          <ListChecks size={22} />
        </span>
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50">Application Questions & Instructions</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">What Cell Leaders and Deacons see when they review Baptism and Membership applications.</p>
        </div>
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
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
          {/* Left: about + instructions */}
          <div className="space-y-4 lg:sticky lg:top-24">
            <section className={`${CARD} p-4 space-y-2 bg-slate-50/70`}>
              <p className="text-[10px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-300">Seen by: {meta.who}</p>
              <p className="text-sm text-slate-600 dark:text-slate-300">{meta.blurb}</p>
              <div className="flex flex-wrap gap-2 pt-1">
                <button type="button" onClick={resetToDefaults} className="inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-lg border border-slate-300 dark:border-slate-600 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800">
                  <RotateCcw size={13} /> Reset to defaults
                </button>
                {dirtyKeys.includes(tab) && (
                  <button type="button" onClick={discard} className="min-h-[34px] px-3 rounded-lg text-xs font-semibold text-slate-500 hover:text-slate-700">Discard changes</button>
                )}
              </div>
            </section>

            <section className={`${CARD} p-4 space-y-2`}>
              <label className="block">
                <span className={LABEL}>Instructions / guidelines</span>
                <textarea rows={6} value={t.instructions} onChange={(e) => setT({ instructions: e.target.value })}
                  placeholder={`Shown to the ${meta.who} above the questions`} className={`${INPUT} resize-y`} />
              </label>
              <p className="text-[11px] text-slate-400">Line breaks are kept. Write <code className="px-1 rounded bg-slate-100 dark:bg-slate-800">{'{name}'}</code> for the applicant's first name.</p>
              {same(t.instructions, DEFAULT_TEMPLATES[tab].instructions) || (
                <p className="text-[11px] text-slate-400">Original: “{DEFAULT_TEMPLATES[tab].instructions}”</p>
              )}
            </section>
          </div>

          {/* Right: questions */}
          <div className="lg:col-span-2 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-800 dark:text-slate-100">Questions <span className="text-slate-400 font-semibold">({t.questions.length})</span></h2>
              <div className="flex items-center gap-2">
              <button type="button" onClick={addQuestion}
                className="inline-flex items-center gap-1.5 min-h-[34px] px-3 rounded-lg bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700">
                <Plus size={13} /> Add Question
              </button>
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

            {t.questions.map((q, i) => (
              <QuestionCard key={q.key} q={q} index={i}
                onChange={(nq) => setQuestions((qs) => qs.map((x, j) => (j === i ? nq : x)))}
                onDelete={() => {
                  if (!window.confirm(`Delete question ${i + 1}${q.text ? `: “${q.text.slice(0, 60)}”` : ''}?`)) return
                  setQuestions((qs) => qs.filter((_, j) => j !== i))
                }} />
            ))}

            <button type="button"
              onClick={addQuestion}
              className="w-full min-h-[48px] rounded-2xl border-2 border-dashed border-indigo-200 dark:border-indigo-500/30 text-sm font-bold text-indigo-600 dark:text-indigo-300 hover:bg-indigo-50/60 dark:hover:bg-indigo-500/10 inline-flex items-center justify-center gap-1.5">
              <Plus size={16} /> Add Question
            </button>

            {problems.length > 0 && (
              <ul className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-4 py-2 list-disc list-inside">
                {problems.map((p) => <li key={p}>{p}</li>)}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* Save bar */}
      <div className="fixed left-1/2 -translate-x-1/2 bottom-24 lg:bottom-6 z-40 w-[calc(100%-2rem)] max-w-3xl">
        <div className="flex items-center gap-3 rounded-2xl bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border border-slate-200/80 dark:border-slate-700 shadow-xl px-4 py-3">
          <p className="flex-1 min-w-0 text-xs sm:text-sm text-slate-600 dark:text-slate-300 truncate">
            {dirtyKeys.length
              ? <><span className="inline-block w-2 h-2 rounded-full bg-amber-500 mr-1.5" />Unsaved changes in {dirtyKeys.map((k) => TEMPLATE_META[k].title).join(', ')}</>
              : 'All changes saved. Reviewers see these questions now.'}
          </p>
          <button type="button" onClick={save} disabled={saving || !dirtyKeys.length}
            className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-indigo-600 text-white text-sm font-bold hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap">
            <Save size={15} /> {saving ? 'Saving…' : 'Save Changes'}
          </button>
        </div>
      </div>

      <FloatingToast toast={toast} />
    </div>
  )
}

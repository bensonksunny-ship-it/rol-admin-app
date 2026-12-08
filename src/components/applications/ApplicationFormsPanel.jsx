import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Eye, EyeOff, Lock, Pencil, Plus, RotateCcw, Save, Trash2, X } from 'lucide-react'
import { useAuth } from '../../context/AuthContext'
import { subscribeApplicationFormQuestions, saveApplicationFormQuestions } from '../../services/firestore'
import {
  FORM_KEYS, FORM_META, FIELD_SOURCES, INPUT_LABELS, CUSTOM_INPUT_TYPES, MIN_SELECT_OPTIONS,
  normalizeFormQuestions, normalizeCustomQuestion, newCustomQuestionKey, customQuestionProblems,
} from '../../constants/applicationFormQuestions'
import {
  FORM_SECTIONS, EXTRA_SECTION, acceptingSections, questionSection, normalizeFormLayouts, normalizeLayout,
  effectiveBuiltIn, sortByOrder, questionItemId,
} from '../../constants/applicationFormLayout'
import FloatingToast from '../FloatingToast'
import useFloatingToast from '../../hooks/useFloatingToast'

// Application Questions → Application Forms (Dec 2026, user's call): ONE editable
// question list per form (Baptism, Membership, Marriage), split into the form's
// sections. Built-in fields: wording, helper text, Required / Optional, Hide / Restore
// and order (input type + data source stay fixed; certificate / PCS fields can't be
// hidden). Fixed form blocks are shown locked. Added questions: fully editable, in any
// section that takes questions. Saved changes reach the live apply pages at once
// (settings/application_form_public). Labels only; no internal ids.

const clone = (v) => JSON.parse(JSON.stringify(v))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

const TILE = 'rounded-2xl border border-slate-200/80 bg-white dark:bg-slate-900 dark:border-slate-700 shadow-sm'
const INPUT = 'w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-sm text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-200 focus:border-indigo-400'
const LABEL = 'block text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1'
const ICON_BTN = 'w-8 h-8 rounded-lg border border-slate-200 dark:border-slate-600 text-slate-600 dark:text-slate-300 flex items-center justify-center hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-30 disabled:hover:bg-transparent disabled:cursor-not-allowed'

const ACCENT = {
  sky: { on: 'bg-sky-600 text-white border-sky-600', dot: 'bg-sky-500' },
  amber: { on: 'bg-amber-600 text-white border-amber-600', dot: 'bg-amber-500' },
  rose: { on: 'bg-rose-600 text-white border-rose-600', dot: 'bg-rose-500' },
}
const REQ_BADGE = {
  required: { label: 'Required', cls: 'bg-rose-50 text-rose-600 border-rose-200' },
  optional: { label: 'Optional', cls: 'bg-slate-50 text-slate-500 border-slate-200' },
  conditional: { label: 'Conditional', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
}
const CORE_TITLE = 'Certificates, the PCS profile or the printed form need this field, so it stays on the form and keeps its Required setting.'

const Badge = ({ cls, children, title }) => (
  <span title={title} className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full border whitespace-nowrap ${cls}`}>{children}</span>
)
const reqKey = (r) => (r === true ? 'required' : r === false ? 'optional' : r)

/** Movable items of one section (built-in fields + added questions), in the saved order. */
function movableItems(form, section, layout, questions) {
  const fields = section.items.filter((i) => i.kind === 'field').map((i) => ({ type: 'field', id: i.id, item: i }))
  const qs = (questions || []).filter((q) => questionSection(form, q) === section.key).map((q) => ({ type: 'question', id: questionItemId(q.key), q }))
  return sortByOrder([...fields, ...qs], (x) => x.id, layout.order)
}
/** The whole form's order (every movable item, section by section). */
const fullOrder = (form, layout, questions) =>
  FORM_SECTIONS[form].flatMap((s) => movableItems(form, s, layout, questions).map((x) => x.id))

/** Fixed block: locked reference row. */
function FixedRow({ item }) {
  const src = FIELD_SOURCES[item.source] || FIELD_SOURCES.applicant
  const rq = REQ_BADGE[reqKey(item.required)] || REQ_BADGE.optional
  return (
    <li className="flex items-start gap-2 px-3 py-2 rounded-xl bg-slate-50/80 dark:bg-slate-800/40 border border-slate-200/70 dark:border-slate-700">
      <Lock size={13} className="mt-1 text-slate-400 flex-shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-semibold text-slate-600 dark:text-slate-300 leading-snug">{item.label}</p>
        <div className="flex flex-wrap items-center gap-1.5 mt-1">
          <Badge cls="bg-slate-100 text-slate-600 border-slate-200">{INPUT_LABELS[item.input] || 'Text'}</Badge>
          <Badge cls={rq.cls}>{rq.label}</Badge>
          <Badge cls={src.cls} title={src.hint}>{src.label}</Badge>
          <span className="text-[11px] text-slate-400">Fixed part of the form{item.note ? ` · ${item.note}` : ''}</span>
        </div>
      </div>
    </li>
  )
}

/** Built-in field row: wording, helper text, Required, Hide / Restore, order. */
function FieldRow({ form, item, layout, open, onToggle, onPatch, onReset, onMove, first, last, canEdit }) {
  const e = effectiveBuiltIn(form, item, layout)
  const o = layout.fields[item.key] || {}
  const src = FIELD_SOURCES[item.source] || FIELD_SOURCES.applicant
  const rq = REQ_BADGE[reqKey(e.required)]
  return (
    <li className={`rounded-xl border ${e.hidden ? 'border-dashed border-slate-300 bg-slate-50/70 dark:bg-slate-800/40 dark:border-slate-600' : 'border-slate-200 bg-white dark:bg-slate-900 dark:border-slate-700'}`}>
      <div className="flex items-start gap-2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <p className={`text-[13px] font-semibold leading-snug ${e.hidden ? 'text-slate-400 line-through' : 'text-slate-800 dark:text-slate-100'}`}>{e.label}</p>
          {e.hint && !e.hidden && <p className="text-[11px] text-slate-500 leading-snug">{e.hint}</p>}
          <div className="flex flex-wrap items-center gap-1.5 mt-1">
            <Badge cls="bg-slate-100 text-slate-700 border-slate-200" title="Input type (fixed for built-in fields)">{INPUT_LABELS[item.input] || 'Text'}</Badge>
            <Badge cls={rq.cls}>{rq.label}</Badge>
            <Badge cls={src.cls} title={`${src.hint} (fixed for built-in fields)`}>{src.label}</Badge>
            {item.core && <Badge cls="bg-indigo-50 text-indigo-700 border-indigo-200" title={CORE_TITLE}><Lock size={10} /> Always on form</Badge>}
            {e.hidden && <Badge cls="bg-slate-200 text-slate-600 border-slate-300">Hidden</Badge>}
            {e.edited && !e.hidden && <Badge cls="bg-violet-50 text-violet-700 border-violet-200">Edited</Badge>}
            {item.note && <span className="text-[11px] text-slate-400">{item.note}</span>}
          </div>
        </div>
        {canEdit && (
          <div className="flex items-center gap-1 flex-shrink-0">
            <button type="button" className={ICON_BTN} disabled={first} onClick={() => onMove(-1)} aria-label={`Move ${e.label} up`} title="Move up"><ArrowUp size={14} /></button>
            <button type="button" className={ICON_BTN} disabled={last} onClick={() => onMove(1)} aria-label={`Move ${e.label} down`} title="Move down"><ArrowDown size={14} /></button>
            <button type="button" className={ICON_BTN} onClick={onToggle} aria-expanded={open} aria-label={`Edit ${e.label}`} title="Edit"><Pencil size={14} /></button>
            <button type="button" className={ICON_BTN} disabled={item.core} title={item.core ? CORE_TITLE : e.hidden ? 'Restore to the form' : 'Hide from the form'}
              aria-label={e.hidden ? `Restore ${e.label}` : `Hide ${e.label}`} onClick={() => onPatch({ hidden: !e.hidden })}>
              {e.hidden ? <Eye size={14} /> : <EyeOff size={14} />}
            </button>
          </div>
        )}
      </div>
      {canEdit && open && (
        <div className="border-t border-slate-100 dark:border-slate-800 px-3 py-3 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block">
              <span className={LABEL}>Question / label</span>
              <input value={o.label ?? ''} placeholder={item.label} onChange={(ev) => onPatch({ label: ev.target.value })} className={INPUT} />
            </label>
            <label className="block">
              <span className={LABEL}>Helper text (optional)</span>
              <input value={o.hint ?? ''} placeholder="Shown in small text under the field" onChange={(ev) => onPatch({ hint: ev.target.value })} className={INPUT} />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <label className={`inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 select-none ${item.core ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`} title={item.core ? CORE_TITLE : ''}>
              <input type="checkbox" disabled={item.core} checked={!!e.required} onChange={(ev) => onPatch({ required: ev.target.checked })} className="w-4 h-4 accent-rose-600" /> Required
            </label>
            <span className="text-[11px] text-slate-400">Input type and data source are fixed for built-in fields.</span>
            {(o.label || o.hint || typeof o.required === 'boolean' || o.hidden) && (
              <button type="button" onClick={onReset} className="ml-auto inline-flex items-center gap-1 text-xs font-bold text-slate-500 hover:text-slate-700">
                <RotateCcw size={12} /> Reset to original
              </button>
            )}
          </div>
        </div>
      )}
    </li>
  )
}

/** Added question row: everything editable. */
function QuestionRow({ form, q, open, onToggle, onChange, onMove, onDelete, first, last, canEdit }) {
  const set = (patch) => onChange({ ...q, ...patch })
  const typeLabel = CUSTOM_INPUT_TYPES.find((t) => t.value === q.type)?.label || 'Text'
  return (
    <li id={`fq-${q.key}`} className={`rounded-xl border scroll-mt-24 ${q.active ? 'border-indigo-200 bg-indigo-50/30 dark:bg-indigo-500/5 dark:border-indigo-500/30' : 'border-dashed border-slate-300 bg-slate-50/70 dark:bg-slate-800/40 dark:border-slate-600'}`}>
      <div className="flex items-start gap-2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <p className={`text-[13px] font-semibold leading-snug ${q.active ? 'text-slate-800 dark:text-slate-100' : 'text-slate-400 line-through'}`}>
            {q.text.trim() || <span className="italic text-slate-400">New question</span>}
          </p>
          {q.hint && q.active && <p className="text-[11px] text-slate-500 leading-snug">{q.hint}</p>}
          <div className="flex flex-wrap items-center gap-1.5 mt-1">
            <Badge cls="bg-slate-100 text-slate-700 border-slate-200">{typeLabel}</Badge>
            <Badge cls={q.required ? REQ_BADGE.required.cls : REQ_BADGE.optional.cls}>{q.required ? 'Required' : 'Optional'}</Badge>
            <Badge cls={FIELD_SOURCES.applicant.cls}>Applicant-Editable</Badge>
            <Badge cls="bg-indigo-100 text-indigo-700 border-indigo-200">Added question</Badge>
            {!q.active && <Badge cls="bg-slate-200 text-slate-600 border-slate-300">Hidden</Badge>}
          </div>
        </div>
        {canEdit && (
          <div className="flex items-center gap-1 flex-shrink-0">
            <button type="button" className={ICON_BTN} disabled={first} onClick={() => onMove(-1)} aria-label="Move up" title="Move up"><ArrowUp size={14} /></button>
            <button type="button" className={ICON_BTN} disabled={last} onClick={() => onMove(1)} aria-label="Move down" title="Move down"><ArrowDown size={14} /></button>
            <button type="button" className={ICON_BTN} onClick={onToggle} aria-expanded={open} aria-label="Edit question" title="Edit"><Pencil size={14} /></button>
            <button type="button" className={ICON_BTN} onClick={() => set({ active: !q.active })} aria-label={q.active ? 'Hide question' : 'Show question'} title={q.active ? 'Hide from the form' : 'Show on the form'}>
              {q.active ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
            <button type="button" className={`${ICON_BTN} text-red-600 border-red-200 hover:bg-red-50`} onClick={onDelete} aria-label="Delete question" title="Delete question"><Trash2 size={14} /></button>
          </div>
        )}
      </div>
      {canEdit && open && (
        <div className="border-t border-indigo-100 dark:border-slate-800 px-3 py-3 space-y-3">
          <label className="block">
            <span className={LABEL}>{q.type === 'declaration' ? 'Declaration text (the applicant ticks to agree)' : 'Question'}</span>
            <textarea rows={2} value={q.text} onChange={(e) => set({ text: e.target.value })} className={`${INPUT} resize-y`}
              placeholder={q.type === 'declaration' ? 'e.g. I agree to attend the pre-baptism class.' : 'e.g. How did you come to know the Lord?'} />
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {q.type !== 'declaration' && (
              <label className="block">
                <span className={LABEL}>Helper text (optional)</span>
                <input value={q.hint} onChange={(e) => set({ hint: e.target.value })} className={INPUT} placeholder="Shown in small text under the question" />
              </label>
            )}
            <label className="block">
              <span className={LABEL}>Section</span>
              <select value={questionSection(form, q)} onChange={(e) => set({ section: e.target.value === EXTRA_SECTION ? '' : e.target.value, _moved: true })} className={INPUT}>
                {acceptingSections(form).map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
              </select>
            </label>
          </div>
          <div>
            <span className={LABEL}>Input type</span>
            <div role="radiogroup" aria-label="Input type" className="flex flex-wrap gap-1.5">
              {CUSTOM_INPUT_TYPES.map((t) => (
                <button key={t.value} type="button" role="radio" aria-checked={q.type === t.value}
                  onClick={() => set({ type: t.value, options: t.value === 'select' ? (q.options.length ? q.options : ['', '']) : [] })}
                  className={`h-8 px-3 rounded-lg text-xs font-bold border ${q.type === t.value ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-600 hover:bg-slate-50'}`}>
                  {t.label}
                </button>
              ))}
            </div>
            {q.type === 'file' && <p className="text-[11px] text-slate-400 mt-1.5">The applicant attaches a photo or scan (stored small with the application).</p>}
          </div>
          {q.type === 'select' && (
            <div className="rounded-xl bg-white/70 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700 p-3 space-y-2">
              <span className={`${LABEL} mb-0`}>Options <span className="normal-case font-semibold tracking-normal text-slate-400">(at least {MIN_SELECT_OPTIONS})</span></span>
              {q.options.map((opt, oi) => (
                <div key={oi} className="flex items-center gap-1.5">
                  <input value={opt} onChange={(e) => set({ options: q.options.map((o, j) => (j === oi ? e.target.value : o)) })} placeholder={`Option ${oi + 1}`}
                    aria-label={`Option ${oi + 1}`} className={`${INPUT} min-w-0`} />
                  <button type="button" className={ICON_BTN} disabled={q.options.length <= MIN_SELECT_OPTIONS} aria-label={`Remove option ${oi + 1}`}
                    onClick={() => set({ options: q.options.filter((_, j) => j !== oi) })}><X size={14} /></button>
                </div>
              ))}
              <button type="button" onClick={() => set({ options: [...q.options, ''] })} className="text-xs font-bold text-indigo-600 dark:text-indigo-300 hover:underline">+ Add Option</button>
            </div>
          )}
          <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer select-none">
            <input type="checkbox" checked={q.required} onChange={(e) => set({ required: e.target.checked })} className="w-4 h-4 accent-rose-600" /> Required
          </label>
        </div>
      )}
    </li>
  )
}

export default function ApplicationFormsPanel({ canEdit = false }) {
  const { userProfile } = useAuth()
  const [form, setForm] = useState(FORM_KEYS[0])
  const [saved, setSaved] = useState(null) // { questions: {form: [q]}, layouts: {form: layout} }
  const [drafts, setDrafts] = useState(null)
  const [openId, setOpenId] = useState('')
  const [saving, setSaving] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [toast, showToast] = useFloatingToast()
  const draftsRef = useRef(null)
  const savedRef = useRef(null)
  useEffect(() => { draftsRef.current = drafts; savedRef.current = saved }, [drafts, saved])

  const formSlice = (d, k) => (d ? { questions: d.questions[k], layout: d.layouts[k] } : null)
  useEffect(() => subscribeApplicationFormQuestions((data) => {
    const next = { questions: normalizeFormQuestions(data), layouts: normalizeFormLayouts(data, FORM_KEYS) }
    // Someone else saved: take their version for any form not being edited here.
    const cur = draftsRef.current; const prev = savedRef.current
    if (cur && prev) {
      const merged = { questions: {}, layouts: {} }
      for (const k of FORM_KEYS) {
        const keep = !same(formSlice(cur, k), formSlice(prev, k))
        merged.questions[k] = keep ? cur.questions[k] : clone(next.questions[k])
        merged.layouts[k] = keep ? cur.layouts[k] : clone(next.layouts[k])
      }
      setDrafts(merged)
    } else setDrafts(clone(next))
    setSaved(next)
    setLoadError('')
  }, (err) => setLoadError(err?.code === 'permission-denied' ? 'You do not have access to these settings.' : 'Could not load the form settings.')), [])

  const dirtyKeys = useMemo(() => (drafts && saved ? FORM_KEYS.filter((k) => !same(formSlice(drafts, k), formSlice(saved, k))) : []), [drafts, saved])
  const meta = FORM_META[form]
  const accent = ACCENT[meta.accent]
  const sections = FORM_SECTIONS[form]
  const questions = drafts?.questions[form] || []
  const layout = drafts?.layouts[form] || normalizeLayout(null)
  const builtIns = sections.flatMap((s) => s.items.filter((i) => i.kind === 'field'))
  const effective = builtIns.map((i) => effectiveBuiltIn(form, i, layout))
  const stats = [
    { label: 'On the form', value: effective.filter((e) => !e.hidden).length + questions.filter((q) => q.active).length },
    { label: 'Required', value: effective.filter((e) => !e.hidden && e.required).length + questions.filter((q) => q.active && q.required).length },
    { label: 'Hidden', value: effective.filter((e) => e.hidden).length + questions.filter((q) => !q.active).length },
    { label: 'Edited fields', value: effective.filter((e) => e.edited).length },
    { label: 'Added questions', value: questions.length },
  ]

  // ── Draft editing ─────────────────────────────────────────────────────────
  const setFormDraft = (fn) => setDrafts((d) => {
    const next = fn({ questions: d.questions[form], layout: d.layouts[form] })
    return { questions: { ...d.questions, [form]: next.questions }, layouts: { ...d.layouts, [form]: next.layout } }
  })
  const patchField = (item, patch) => setFormDraft(({ questions: qs, layout: l }) => {
    const cur = { ...(l.fields[item.key] || {}), ...patch }
    if (!String(cur.label || '').trim() || cur.label === item.label) delete cur.label
    if (!String(cur.hint || '').trim()) delete cur.hint
    if (typeof cur.required !== 'boolean' || cur.required === item.required || item.core) delete cur.required
    if (!cur.hidden || item.core) delete cur.hidden
    const fields = { ...l.fields }
    if (Object.keys(cur).length) fields[item.key] = cur; else delete fields[item.key]
    return { questions: qs, layout: { ...l, fields } }
  })
  const resetField = (item) => setFormDraft(({ questions: qs, layout: l }) => {
    const fields = { ...l.fields }; delete fields[item.key]
    return { questions: qs, layout: { ...l, fields } }
  })
  const move = (section, id, dir) => setFormDraft(({ questions: qs, layout: l }) => {
    const ids = movableItems(form, section, l, qs).map((x) => x.id)
    const i = ids.indexOf(id); const j = i + dir
    if (i < 0 || j < 0 || j >= ids.length) return { questions: qs, layout: l }
    ;[ids[i], ids[j]] = [ids[j], ids[i]]
    // Re-write the whole order with this section's new sequence.
    const order = FORM_SECTIONS[form].flatMap((s) => (s.key === section.key ? ids : movableItems(form, s, l, qs).map((x) => x.id)))
    return { questions: qs, layout: { ...l, order } }
  })
  const changeQuestion = (q, nq) => setFormDraft(({ questions: qs, layout: l }) => {
    const moved = !!nq._moved
    const clean = { ...nq }; delete clean._moved
    const nextQs = qs.map((x) => (x.key === q.key ? clean : x))
    if (!moved) return { questions: nextQs, layout: l }
    // Section changed: it goes to the end of its new section.
    const id = questionItemId(q.key)
    const order = [...fullOrder(form, l, qs).filter((x) => x !== id), id]
    return { questions: nextQs, layout: { ...l, order } }
  })
  const deleteQuestion = (q) => {
    if (!window.confirm(`Delete the question${q.text ? ` “${q.text.slice(0, 60)}”` : ''}? Answers already submitted keep it.`)) return
    setFormDraft(({ questions: qs, layout: l }) => ({
      questions: qs.filter((x) => x.key !== q.key),
      layout: { ...l, order: l.order.filter((x) => x !== questionItemId(q.key)) },
    }))
  }
  const addQuestion = (sectionKey = EXTRA_SECTION) => {
    const key = newCustomQuestionKey()
    setFormDraft(({ questions: qs, layout: l }) => ({
      questions: [...qs, normalizeCustomQuestion({ key, text: '', type: 'short', required: true, active: true, section: sectionKey === EXTRA_SECTION ? '' : sectionKey })],
      layout: { ...l, order: [...fullOrder(form, l, qs), questionItemId(key)] },
    }))
    setOpenId(questionItemId(key))
    setTimeout(() => {
      const el = document.getElementById(`fq-${key}`)
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      el?.querySelector('textarea')?.focus({ preventScroll: true })
    }, 60)
  }
  const problems = customQuestionProblems(questions)

  const save = async () => {
    if (!dirtyKeys.length) return
    const all = dirtyKeys.flatMap((k) => customQuestionProblems(drafts.questions[k]).map((p) => `${FORM_META[k].short}: ${p}`))
    if (all.length) { showToast(all[0], 'error'); return }
    setSaving(true)
    try {
      const qPayload = Object.fromEntries(dirtyKeys.map((k) => [k, drafts.questions[k].map((q, i) => normalizeCustomQuestion({
        ...q, text: q.text.trim(), hint: q.hint.trim(), options: q.options.map((o) => o.trim()).filter(Boolean),
      }, i))]))
      const lPayload = Object.fromEntries(dirtyKeys.map((k) => [k, { ...drafts.layouts[k], order: fullOrder(k, drafts.layouts[k], drafts.questions[k]) }]))
      await saveApplicationFormQuestions(qPayload, userProfile?.displayName || userProfile?.email || '', lPayload)
      showToast('Saved. The live application forms show these changes now.')
    } catch (err) {
      console.error('saveApplicationFormQuestions', err)
      showToast(err?.code === 'permission-denied'
        ? 'Not allowed to save (or the database rules are not deployed yet).'
        : 'Could not save. Please check your connection and try again.', 'error')
    }
    setSaving(false)
  }

  return (
    <div className="space-y-5 pb-28">
      {/* Form switcher + Add Question */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex gap-2 overflow-x-auto scrollbar-hide -mx-1 px-1 min-w-0">
          {FORM_KEYS.map((k) => {
            const on = form === k
            return (
              <button key={k} type="button" onClick={() => { setForm(k); setOpenId('') }}
                className={`flex-shrink-0 inline-flex items-center gap-2 min-h-[40px] px-4 rounded-xl text-sm font-semibold border transition-colors ${on
                  ? `${ACCENT[FORM_META[k].accent].on} shadow-sm`
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800'}`}>
                {FORM_META[k].title}
                {dirtyKeys.includes(k) && <span className={`w-2 h-2 rounded-full ${on ? 'bg-white' : 'bg-amber-500'}`} title="Unsaved changes" />}
              </button>
            )
          })}
        </div>
        {canEdit && drafts && (
          <button type="button" onClick={() => addQuestion()}
            className="ml-auto inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-indigo-600 text-white text-sm font-bold hover:bg-indigo-700 shadow-sm">
            <Plus size={16} /> Add Question
          </button>
        )}
      </div>

      {loadError && <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">{loadError}</p>}

      {/* Bento: stats */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {stats.map((s) => (
          <div key={s.label} className={`${TILE} px-4 py-3`}>
            <p className="text-2xl font-black text-slate-900 dark:text-slate-50 tabular-nums">{s.value}</p>
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">{s.label}</p>
          </div>
        ))}
      </div>

      <div className={`${TILE} px-4 py-3 flex flex-wrap items-center gap-x-4 gap-y-1.5`}>
        <span className="text-sm font-bold text-slate-800 dark:text-slate-100 flex items-center gap-2"><span className={`w-2 h-2 rounded-full ${accent.dot}`} />{meta.title}</span>
        <span className="text-xs text-slate-500 dark:text-slate-400">{meta.blurb}</span>
        <span className="text-[11px] text-slate-400 w-full">
          Edit, hide or reorder any field, and add your own questions. Saved changes show on the live form straight away.
          Built-in fields keep their input type and data source (they feed certificates, PCS and the printed form); fields marked <b>Always on form</b> can't be hidden.
        </span>
      </div>

      {!drafts ? (
        <p className="text-sm text-slate-400 py-10 text-center">Loading…</p>
      ) : (
        // One centered column, sections in form order (Dec 2026, user's call: no side-by-side split).
        <div className="max-w-3xl mx-auto w-full space-y-4">
          {sections.map((s) => {
            const fixed = s.items.filter((i) => i.kind === 'fixed')
            const movable = movableItems(form, s, layout, questions)
            return (
              <section key={s.key} className={`${TILE} p-4 space-y-2.5`}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-slate-600 dark:text-slate-300">
                      {s.label} <span className="font-bold text-slate-400">· {fixed.length + movable.length}</span>
                    </h2>
                    {s.note && <p className="text-[11px] text-slate-400 mt-0.5">{s.note}</p>}
                  </div>
                  {canEdit && s.accepts && (
                    <button type="button" onClick={() => addQuestion(s.key)}
                      className="flex-shrink-0 inline-flex items-center gap-1 min-h-[30px] px-2.5 rounded-lg border border-indigo-200 text-indigo-700 text-[11px] font-bold hover:bg-indigo-50 dark:border-indigo-500/30 dark:text-indigo-300">
                      <Plus size={12} /> Add here
                    </button>
                  )}
                </div>
                <ul className="space-y-1.5">
                  {fixed.map((i) => <FixedRow key={i.id} item={i} />)}
                  {movable.map((x, idx) => (x.type === 'field' ? (
                    <FieldRow key={x.id} form={form} item={x.item} layout={layout} canEdit={canEdit}
                      open={openId === x.id} onToggle={() => setOpenId((v) => (v === x.id ? '' : x.id))}
                      onPatch={(p) => patchField(x.item, p)} onReset={() => resetField(x.item)}
                      onMove={(dir) => move(s, x.id, dir)} first={idx === 0} last={idx === movable.length - 1} />
                  ) : (
                    <QuestionRow key={x.id} form={form} q={x.q} canEdit={canEdit}
                      open={openId === x.id} onToggle={() => setOpenId((v) => (v === x.id ? '' : x.id))}
                      onChange={(nq) => changeQuestion(x.q, nq)} onDelete={() => deleteQuestion(x.q)}
                      onMove={(dir) => move(s, x.id, dir)} first={idx === 0} last={idx === movable.length - 1} />
                  )))}
                  {!fixed.length && !movable.length && (
                    <li className="text-xs text-slate-400 text-center py-4 rounded-xl border border-dashed border-slate-300 dark:border-slate-600">
                      No questions here yet{canEdit ? ' — use Add here.' : '.'}
                    </li>
                  )}
                </ul>
              </section>
            )
          })}
        </div>
      )}

      {canEdit && problems.length > 0 && (
        <ul className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-4 py-2 list-disc list-inside">
          {problems.map((p) => <li key={p}>{p}</li>)}
        </ul>
      )}

      {/* Save bar */}
      {canEdit && dirtyKeys.length > 0 && (
        <div className="fixed left-1/2 -translate-x-1/2 bottom-24 lg:bottom-6 z-40 w-[calc(100%-2rem)] max-w-3xl">
          <div className="flex items-center gap-3 rounded-2xl bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border border-slate-200/80 dark:border-slate-700 shadow-xl px-4 py-3">
            <p className="flex-1 min-w-0 text-xs sm:text-sm text-slate-600 dark:text-slate-300 truncate">
              <span className="inline-block w-2 h-2 rounded-full bg-amber-500 mr-1.5" />Unsaved changes in {dirtyKeys.map((k) => FORM_META[k].short).join(', ')}
            </p>
            {dirtyKeys.includes(form) && (
              <button type="button" onClick={() => setDrafts((d) => ({
                questions: { ...d.questions, [form]: clone(saved.questions[form]) },
                layouts: { ...d.layouts, [form]: clone(saved.layouts[form]) },
              }))}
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

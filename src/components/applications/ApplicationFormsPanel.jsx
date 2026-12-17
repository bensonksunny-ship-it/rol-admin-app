import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Eye, EyeOff, Lock, Pencil, Plus, RotateCcw, Save, Trash2, X } from 'lucide-react'
import { useAuth } from '../../context/AuthContext'
import { subscribeApplicationFormQuestions, saveApplicationFormQuestions } from '../../services/firestore'
import {
  FORM_KEYS, FORM_META, FIELD_SOURCE_TEXT, ANSWER_TYPE_LABELS, CUSTOM_INPUT_TYPES, MIN_SELECT_OPTIONS,
  normalizeFormQuestions, normalizeCustomQuestion, newCustomQuestionKey, customQuestionProblem,
} from '../../constants/applicationFormQuestions'
import {
  FORM_SECTIONS, EXTRA_SECTION, acceptingSections, questionSection, normalizeFormLayouts, normalizeLayout,
  effectiveBuiltIn, sortByOrder, questionItemId,
} from '../../constants/applicationFormLayout'
import FloatingToast from '../FloatingToast'
import useFloatingToast from '../../hooks/useFloatingToast'

// Application Questions → one application form (Baptism, Membership or Marriage) as a
// plain list of questions, split into the form's sections. Each row shows the question,
// its answer type and options, a Required switch and Edit, which opens the editor in
// place. No badges or field jargon (Dec 2026, user's call): a question whose Required
// setting can't change shows a lock ("Standard field") instead.
//   • Standard questions: wording, helper text, Required, hide and order. Answer type
//     and options stay fixed (certificates, PCS and the printed forms use them).
//   • Fixed parts of the form (photo, signature, …): shown, not editable.
//   • Added questions: everything is editable.
// Saved changes reach the live apply pages at once (settings/application_form_public).

const clone = (v) => JSON.parse(JSON.stringify(v))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

const TILE = 'rounded-2xl border border-slate-200 bg-white dark:bg-slate-900 dark:border-slate-700'
const INPUT = 'w-full min-w-0 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-sm text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-200 focus:border-indigo-400'
const LABEL = 'block text-sm font-semibold text-slate-700 dark:text-slate-200 mb-1'
const HELP = 'text-xs text-slate-500 dark:text-slate-400'
const ACTION = 'inline-flex items-center gap-1.5 min-h-[36px] px-2.5 rounded-lg text-sm font-semibold disabled:opacity-40 disabled:pointer-events-none'
const ACTION_PLAIN = `${ACTION} text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-700`

/** Movable items of one section (built-in fields + added questions), in the saved order. */
function movableItems(form, section, layout, questions) {
  const fields = section.items.filter((i) => i.kind === 'field').map((i) => ({ type: 'field', id: i.id, item: i }))
  const qs = (questions || []).filter((q) => questionSection(form, q) === section.key).map((q) => ({ type: 'question', id: questionItemId(q.key), q }))
  return sortByOrder([...fields, ...qs], (x) => x.id, layout.order)
}
/** The whole form's order (every movable item, section by section). */
const fullOrder = (form, layout, questions) =>
  FORM_SECTIONS[form].flatMap((s) => movableItems(form, s, layout, questions).map((x) => x.id))

/** Lock with a "Standard field" tooltip (hover, keyboard focus or tap). */
function StandardLock() {
  return (
    <span tabIndex={0} role="img" aria-label="Standard field"
      className="group relative inline-flex w-7 h-7 items-center justify-center rounded-lg text-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400">
      <Lock size={14} aria-hidden />
      <span aria-hidden className="pointer-events-none absolute left-0 sm:left-auto sm:right-0 bottom-full mb-1 z-20 hidden group-hover:block group-focus:block whitespace-nowrap rounded-lg bg-slate-800 px-2 py-1 text-xs font-medium text-white">
        Standard field
      </span>
    </span>
  )
}

function RequiredSwitch({ checked, onChange, label }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={`Required: ${label}`} onClick={() => onChange(!checked)}
      className="inline-flex items-center gap-2 min-h-[36px] rounded-lg text-sm text-slate-600 dark:text-slate-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400">
      Required
      <span className={`relative w-9 h-5 flex-shrink-0 rounded-full transition-colors ${checked ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-slate-600'}`}>
        <span className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow-sm transition-transform ${checked ? 'translate-x-4' : ''}`} />
      </span>
    </button>
  )
}

/** Required setting that can't be changed: plain words + the lock. */
const LockedRequired = ({ required }) => (
  <span className="inline-flex items-center gap-1 min-h-[36px] text-sm text-slate-500 dark:text-slate-400">
    {required === 'conditional' ? 'If needed' : required === true || required === 'required' ? 'Required' : 'Optional'}
    <StandardLock />
  </span>
)

/** The question as the applicant reads it, then its answer type and options. */
function QuestionSummary({ text, hint, type, options = [], note, hidden, problem }) {
  const shown = options.filter((o) => o.trim())
  return (
    <>
      <span className={`block text-sm font-semibold leading-snug break-words ${hidden || !text ? 'text-slate-400' : 'text-slate-900 dark:text-slate-50'}`}>{text || 'New question'}</span>
      {hint && <span className={`block mt-0.5 ${HELP}`}>{hint}</span>}
      <span className={`block mt-1 ${HELP}`}>
        {ANSWER_TYPE_LABELS[type] || 'Short Text'}{note ? ` · ${note}` : ''}{hidden ? ' · Hidden from the form' : ''}
      </span>
      {shown.length > 0 && (
        <span className="mt-1.5 flex flex-wrap gap-1.5">
          {shown.map((o, i) => (
            <span key={`${i}-${o}`} className="px-2 py-0.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-200">{o}</span>
          ))}
        </span>
      )}
      {problem && <span className="block mt-1 text-xs text-amber-700 dark:text-amber-400">{problem}</span>}
    </>
  )
}

/** Row shell: the question (opens the editor), the Required control, Edit. */
function Row({ id, summary, required, label, open = false, onToggle, canEdit = false, children }) {
  return (
    <li id={id} className={`scroll-mt-24 ${open ? 'bg-slate-50 dark:bg-slate-800/40' : ''}`}>
      <div className="flex flex-col sm:flex-row sm:items-start gap-x-4 gap-y-1 px-4 py-3">
        {canEdit
          ? <button type="button" onClick={onToggle} aria-expanded={open} className="min-w-0 flex-1 text-left rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400">{summary}</button>
          : <div className="min-w-0 flex-1">{summary}</div>}
        <div className="flex flex-shrink-0 items-center justify-between sm:justify-end gap-3">
          {required}
          {canEdit && (
            <button type="button" onClick={onToggle} aria-label={`${open ? 'Close' : 'Edit'}: ${label}`}
              className="inline-flex items-center justify-center gap-1.5 min-h-[36px] w-[76px] rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800">
              {open ? 'Close' : <><Pencil size={14} aria-hidden /> Edit</>}
            </button>
          )}
        </div>
      </div>
      {canEdit && open && <div className="px-4 pb-4 space-y-4">{children}</div>}
    </li>
  )
}

/** Bottom of an editor: order, hide / show, then whatever else the row offers. */
function EditorActions({ onMove, first, last, hidden, onHide, children }) {
  return (
    <div className="flex flex-wrap items-center gap-1 -mx-2.5">
      <button type="button" className={ACTION_PLAIN} disabled={first} onClick={() => onMove(-1)}><ArrowUp size={14} aria-hidden /> Move up</button>
      <button type="button" className={ACTION_PLAIN} disabled={last} onClick={() => onMove(1)}><ArrowDown size={14} aria-hidden /> Move down</button>
      {onHide && (
        <button type="button" className={ACTION_PLAIN} onClick={onHide}>
          {hidden ? <><Eye size={14} aria-hidden /> Show on the form</> : <><EyeOff size={14} aria-hidden /> Hide from the form</>}
        </button>
      )}
      {children}
    </div>
  )
}

/** Fixed part of the form (photo, signature, …): for reference only. */
function FixedRow({ item }) {
  return (
    <Row label={item.label} required={<LockedRequired required={item.required} />}
      summary={<QuestionSummary text={item.label} type={item.input} options={item.options} note={item.note} />} />
  )
}

/** Standard question: wording, helper text, Required, hide and order. */
function FieldRow({ form, item, layout, open, onToggle, onPatch, onReset, onMove, first, last, canEdit }) {
  const e = effectiveBuiltIn(form, item, layout)
  const o = layout.fields[item.key] || {}
  return (
    <Row label={e.label} open={open} onToggle={onToggle} canEdit={canEdit}
      summary={<QuestionSummary text={e.label} hint={e.hint} type={item.input} options={item.options} note={item.note} hidden={e.hidden} />}
      required={canEdit && !item.core
        ? <RequiredSwitch checked={!!e.required} label={e.label} onChange={(required) => onPatch({ required })} />
        : <LockedRequired required={e.required} />}>
      <label className="block">
        <span className={LABEL}>Question text</span>
        <input value={o.label ?? item.label} placeholder={item.label} className={INPUT}
          onChange={(ev) => onPatch({ label: ev.target.value })}
          onBlur={() => { if (o.label !== undefined && !o.label.trim()) onPatch({ label: undefined }) }} />
      </label>
      <label className="block">
        <span className={LABEL}>Helper text (optional)</span>
        <input value={o.hint ?? ''} placeholder="Small text shown under the question" onChange={(ev) => onPatch({ hint: ev.target.value })} className={INPUT} />
      </label>
      <div>
        <span className={LABEL}>Answer type</span>
        <p className="flex items-center gap-1.5 text-sm text-slate-700 dark:text-slate-200">
          <Lock size={14} className="flex-shrink-0 text-slate-400" aria-hidden />
          {ANSWER_TYPE_LABELS[item.input] || 'Short Text'}{item.options.length ? `: ${item.options.join(', ')}` : ''}
        </p>
        <p className={`mt-1 ${HELP}`}>
          This is a standard field used in church records and printed forms, so its answer type can’t be changed
          {item.core ? ' and it always stays on the form' : ''}. {FIELD_SOURCE_TEXT[item.source] || ''}
        </p>
      </div>
      <EditorActions onMove={onMove} first={first} last={last} hidden={e.hidden} onHide={item.core ? null : () => onPatch({ hidden: !e.hidden })}>
        {Object.keys(o).length > 0 && (
          <button type="button" onClick={onReset} className={ACTION_PLAIN}><RotateCcw size={14} aria-hidden /> Reset to original</button>
        )}
      </EditorActions>
    </Row>
  )
}

/** Added question: everything is editable. */
function QuestionRow({ form, q, open, onToggle, onChange, onMove, onDelete, first, last, canEdit }) {
  const set = (patch) => onChange({ ...q, ...patch })
  const label = q.text.trim() || 'New question'
  // Options stay in the draft while another type is tried; only a dropdown saves them.
  const setType = (type) => set({ type, options: type === 'select' && !q.options.length ? ['', ''] : q.options })
  return (
    <Row id={`fq-${q.key}`} label={label} open={open} onToggle={onToggle} canEdit={canEdit}
      summary={<QuestionSummary text={q.text.trim()} hint={q.hint} type={q.type} options={q.type === 'select' ? q.options : []} hidden={!q.active} problem={customQuestionProblem(q)} />}
      required={canEdit
        ? <RequiredSwitch checked={q.required} label={label} onChange={(required) => set({ required })} />
        : <span className="text-sm text-slate-500">{q.required ? 'Required' : 'Optional'}</span>}>
      <label className="block">
        <span className={LABEL}>{q.type === 'declaration' ? 'Statement the applicant agrees to' : 'Question text'}</span>
        <textarea rows={2} value={q.text} onChange={(e) => set({ text: e.target.value })} className={`${INPUT} resize-y`}
          placeholder={q.type === 'declaration' ? 'e.g. I agree to attend the pre-baptism class.' : 'e.g. How did you come to know the Lord?'} />
      </label>
      <div>
        <span className={LABEL}>Answer type</span>
        <div role="radiogroup" aria-label="Answer type" className="flex flex-wrap gap-1.5">
          {CUSTOM_INPUT_TYPES.map((t) => (
            <button key={t.value} type="button" role="radio" aria-checked={q.type === t.value} onClick={() => setType(t.value)}
              className={`min-h-[36px] px-3 rounded-lg text-sm font-semibold border ${q.type === t.value ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-700'}`}>
              {t.label}
            </button>
          ))}
        </div>
      </div>
      {q.type === 'select' && (
        <div className="space-y-2">
          <span className={LABEL}>Dropdown options</span>
          {q.options.map((opt, oi) => (
            <div key={oi} className="flex items-center gap-1.5">
              <input value={opt} onChange={(e) => set({ options: q.options.map((o, j) => (j === oi ? e.target.value : o)) })}
                placeholder={`Option ${oi + 1}`} aria-label={`Option ${oi + 1}`} className={INPUT} />
              <button type="button" disabled={q.options.length <= MIN_SELECT_OPTIONS} aria-label={`Remove option ${oi + 1}`}
                onClick={() => set({ options: q.options.filter((_, j) => j !== oi) })}
                className="w-9 h-9 flex-shrink-0 rounded-lg flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 disabled:opacity-30 disabled:pointer-events-none"><X size={16} /></button>
            </div>
          ))}
          <button type="button" onClick={() => set({ options: [...q.options, ''] })}
            className="inline-flex items-center gap-1 min-h-[36px] text-sm font-semibold text-indigo-700 dark:text-indigo-300"><Plus size={14} /> Add option</button>
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {q.type !== 'declaration' && (
          <label className="block">
            <span className={LABEL}>Helper text (optional)</span>
            <input value={q.hint} onChange={(e) => set({ hint: e.target.value })} className={INPUT} placeholder="Small text shown under the question" />
          </label>
        )}
        <label className="block">
          <span className={LABEL}>Where it appears</span>
          <select value={questionSection(form, q)} onChange={(e) => set({ section: e.target.value === EXTRA_SECTION ? '' : e.target.value, _moved: true })} className={INPUT}>
            {acceptingSections(form).map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
        </label>
      </div>
      <EditorActions onMove={onMove} first={first} last={last} hidden={!q.active} onHide={() => set({ active: !q.active })}>
        <button type="button" onClick={onDelete} className={`${ACTION} text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10`}><Trash2 size={14} aria-hidden /> Delete</button>
      </EditorActions>
    </Row>
  )
}

/** What a save writes for one form. Two drafts with the same payload count as unchanged. */
function formPayload(k, { questions, layout }) {
  const fields = normalizeLayout(layout).fields
  return {
    questions: questions.map((q, i) => normalizeCustomQuestion({
      ...q, text: q.text.trim(), hint: q.hint.trim(), options: q.options.map((o) => o.trim()).filter(Boolean),
    }, i)),
    layout: {
      order: fullOrder(k, layout, questions),
      fields: Object.fromEntries(Object.keys(fields).sort().map((key) => {
        const f = { ...fields[key] }
        if (f.label) f.label = f.label.trim()
        if (f.hint) f.hint = f.hint.trim()
        return [key, f]
      })),
    },
  }
}
const formSlice = (d, k) => ({ questions: d.questions[k], layout: d.layouts[k] })
const sameForm = (a, b, k) => same(formPayload(k, formSlice(a, k)), formPayload(k, formSlice(b, k)))

/**
 * `form` is picked by the tabs on the page. Drafts for all three forms live here, so
 * switching tabs keeps unsaved edits; `onDirtyChange` reports which forms have them and
 * `onShowForm` opens a form that needs fixing before a save.
 */
export default function ApplicationFormsPanel({ form, canEdit = false, onDirtyChange, onShowForm }) {
  const { userProfile } = useAuth()
  const [saved, setSaved] = useState(null) // { questions: {form: [q]}, layouts: {form: layout} }
  const [drafts, setDrafts] = useState(null)
  const [openId, setOpenId] = useState('')
  const [saving, setSaving] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [toast, showToast] = useFloatingToast()
  const draftsRef = useRef(null)
  const savedRef = useRef(null)
  useEffect(() => { draftsRef.current = drafts; savedRef.current = saved }, [drafts, saved])

  useEffect(() => subscribeApplicationFormQuestions((data) => {
    const next = { questions: normalizeFormQuestions(data), layouts: normalizeFormLayouts(data, FORM_KEYS) }
    // Someone else saved: take their version for any form not being edited here.
    const cur = draftsRef.current; const prev = savedRef.current
    if (cur && prev) {
      const merged = { questions: {}, layouts: {} }
      for (const k of FORM_KEYS) {
        const keep = !sameForm(cur, prev, k)
        merged.questions[k] = keep ? cur.questions[k] : clone(next.questions[k])
        merged.layouts[k] = keep ? cur.layouts[k] : clone(next.layouts[k])
      }
      setDrafts(merged)
    } else setDrafts(clone(next))
    setSaved(next)
    setLoadError('')
  }, (err) => setLoadError(err?.code === 'permission-denied' ? 'You do not have access to these settings.' : 'Could not load the form settings.')), [])

  const dirtyKeys = useMemo(() => (drafts && saved ? FORM_KEYS.filter((k) => !sameForm(drafts, saved, k)) : []), [drafts, saved])
  useEffect(() => { onDirtyChange?.(dirtyKeys) }, [dirtyKeys, onDirtyChange])
  const meta = FORM_META[form]
  const sections = FORM_SECTIONS[form]
  const questions = drafts?.questions[form] || []
  const layout = drafts?.layouts[form] || normalizeLayout(null)

  // ── Draft editing ─────────────────────────────────────────────────────────
  const setFormDraft = (fn) => setDrafts((d) => {
    const next = fn({ questions: d.questions[form], layout: d.layouts[form] })
    return { questions: { ...d.questions, [form]: next.questions }, layouts: { ...d.layouts, [form]: next.layout } }
  })
  const patchField = (item, patch) => setFormDraft(({ questions: qs, layout: l }) => {
    const cur = { ...(l.fields[item.key] || {}), ...patch }
    // A label being retyped may be blank for a moment; the original is used if it stays blank.
    if (cur.label === undefined || cur.label === item.label) delete cur.label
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
    setOpenId(`${form}|${questionItemId(key)}`)
    setTimeout(() => {
      const el = document.getElementById(`fq-${key}`)
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      el?.querySelector('textarea')?.focus({ preventScroll: true })
    }, 60)
  }

  const save = async () => {
    if (!dirtyKeys.length) return
    for (const k of dirtyKeys) {
      const bad = drafts.questions[k].find((q) => customQuestionProblem(q))
      if (!bad) continue
      onShowForm?.(k)
      setOpenId(`${k}|${questionItemId(bad.key)}`)
      setTimeout(() => document.getElementById(`fq-${bad.key}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60)
      showToast(customQuestionProblem(bad), 'error')
      return
    }
    setSaving(true)
    try {
      const payloads = dirtyKeys.map((k) => [k, formPayload(k, formSlice(drafts, k))])
      const qPayload = Object.fromEntries(payloads.map(([k, p]) => [k, p.questions]))
      const lPayload = Object.fromEntries(payloads.map(([k, p]) => [k, p.layout]))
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
      <div className="max-w-3xl mx-auto w-full flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <h2 className="text-lg font-bold text-slate-900 dark:text-slate-50">{meta.title}</h2>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {canEdit ? 'Select a question to change it. Saved changes show on the live form straight away.' : meta.blurb}
          </p>
        </div>
        {canEdit && drafts && (
          <button type="button" onClick={() => addQuestion()}
            className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-indigo-600 text-white text-sm font-bold hover:bg-indigo-700">
            <Plus size={16} /> Add Question
          </button>
        )}
      </div>

      {loadError && <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">{loadError}</p>}

      {!drafts ? (
        <p className="text-sm text-slate-400 py-10 text-center">Loading…</p>
      ) : (
        // One centered column, sections in form order (Dec 2026, user's call: no side-by-side split).
        <div className="max-w-3xl mx-auto w-full space-y-4">
          {sections.map((s) => {
            const fixed = s.items.filter((i) => i.kind === 'fixed')
            const movable = movableItems(form, s, layout, questions)
            return (
              <section key={s.key} className={`${TILE} overflow-hidden`}>
                <div className="px-4 pt-4 pb-3 border-b border-slate-200 dark:border-slate-700">
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-50">{s.label}</h3>
                  {s.note && <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{s.note}</p>}
                </div>
                <ul className="divide-y divide-slate-200 dark:divide-slate-700">
                  {fixed.map((i) => <FixedRow key={i.id} item={i} />)}
                  {movable.map((x, idx) => {
                    const openKey = `${form}|${x.id}`
                    const common = {
                      form, canEdit, open: openId === openKey, onToggle: () => setOpenId((v) => (v === openKey ? '' : openKey)),
                      onMove: (dir) => move(s, x.id, dir), first: idx === 0, last: idx === movable.length - 1,
                    }
                    return x.type === 'field'
                      ? <FieldRow key={openKey} {...common} item={x.item} layout={layout} onPatch={(p) => patchField(x.item, p)} onReset={() => resetField(x.item)} />
                      : <QuestionRow key={openKey} {...common} q={x.q} onChange={(nq) => changeQuestion(x.q, nq)} onDelete={() => deleteQuestion(x.q)} />
                  })}
                  {!fixed.length && !movable.length && (
                    <li className="px-4 py-4 text-sm text-slate-500 dark:text-slate-400">No questions here yet.</li>
                  )}
                </ul>
                {canEdit && s.accepts && (
                  <button type="button" onClick={() => addQuestion(s.key)}
                    className="w-full min-h-[44px] px-4 inline-flex items-center gap-1.5 border-t border-slate-200 dark:border-slate-700 text-left text-sm font-semibold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 dark:hover:bg-indigo-500/10">
                    <Plus size={15} className="flex-shrink-0" /> Add a question here
                  </button>
                )}
              </section>
            )
          })}
        </div>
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

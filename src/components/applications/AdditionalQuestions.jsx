// The questions Caring adds to an application form (Application Questions →
// Application Forms): the applicant's inputs on the public apply pages, and the
// saved answers on the staff views. Questions come from the live form settings
// (hooks/useApplicationFormConfig), else from the application itself
// (app.customQuestions, copied when the link was made).
import { useState } from 'react'
import { imageFileToDataUrl } from '../../utils/imageDataUrl'

const INPUT = 'w-full px-3 py-2.5 rounded-xl border border-slate-300 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-200'

/** File Upload: a photo / scan, shrunk to a small JPEG (the form is one Firestore doc). */
function FileAnswer({ value, onChange }) {
  const [err, setErr] = useState('')
  return (
    <div className="flex items-center gap-3 flex-wrap">
      {value && <img src={value} alt="" className="w-16 h-16 object-cover rounded-lg border border-slate-200" />}
      <label className="min-h-[40px] px-4 inline-flex items-center rounded-xl border border-slate-300 text-sm font-semibold text-blue-700 cursor-pointer hover:bg-slate-50">
        {value ? 'Replace file' : 'Attach a photo / scan'}
        <input type="file" accept="image/*" className="hidden" onChange={async (e) => {
          const file = e.target.files?.[0]; if (!file) return
          setErr('')
          try { onChange(await imageFileToDataUrl(file, 900, 0.6)) } catch { setErr('Could not read that image.') }
        }} />
      </label>
      {value && <button type="button" onClick={() => onChange('')} className="text-xs font-semibold text-slate-500 hover:text-red-600">Remove</button>}
      {err && <p className="w-full text-xs text-red-600">{err}</p>}
    </div>
  )
}

/** One question's input. */
export function QuestionInput({ q, value, onChange }) {
  if (q.type === 'declaration') {
    return (
      <label className={`flex items-start gap-3 rounded-xl border px-3 py-3 cursor-pointer ${value === true ? 'border-emerald-300 bg-emerald-50/60' : 'border-slate-300 bg-white'}`}>
        <input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 w-5 h-5 accent-emerald-600 flex-shrink-0" />
        <span className="text-sm text-slate-700 leading-snug">{q.text}{q.required && <span className="text-red-500"> *</span>}</span>
      </label>
    )
  }
  const choices = q.type === 'yesno' ? ['Yes', 'No'] : q.type === 'select' ? q.options : null
  return (
    <div>
      <p className="text-sm font-semibold text-slate-800 mb-1.5">{q.text}{q.required && <span className="text-red-500"> *</span>}</p>
      {q.hint && <p className="text-xs text-slate-500 -mt-1 mb-1.5">{q.hint}</p>}
      {choices ? (
        <div className="flex flex-wrap gap-2">
          {choices.map((o) => (
            <button key={o} type="button" aria-pressed={value === o} onClick={() => onChange(o)}
              className={`min-h-[40px] px-4 rounded-xl border text-sm font-semibold ${value === o ? 'bg-blue-700 text-white border-blue-700' : 'bg-white text-slate-700 border-slate-300'}`}>{o}</button>
          ))}
        </div>
      ) : q.type === 'file' ? (
        <FileAnswer value={value || ''} onChange={onChange} />
      ) : q.type === 'long' ? (
        <textarea rows={3} value={value || ''} onChange={(e) => onChange(e.target.value)} className={`${INPUT} resize-y`} />
      ) : (
        <input type={q.type === 'date' ? 'date' : 'text'} value={value || ''} onChange={(e) => onChange(e.target.value)} className={INPUT} />
      )}
    </div>
  )
}

/** An added question placed inside a form section's field grid (spans both columns). */
export function InlineQuestion({ q, answers, onChange }) {
  return (
    <div className="sm:col-span-2">
      <QuestionInput q={q} value={answers?.[q.key]} onChange={(v) => onChange(q.key, v)} />
    </div>
  )
}

/** Applicant side: renders nothing when there are no questions for this section. */
export function AdditionalQuestionsSection({ questions, answers, onChange, title = 'Additional Questions', disabled = false }) {
  if (!questions?.length) return null
  return (
    <fieldset disabled={disabled} className={disabled ? 'opacity-70 pointer-events-none select-none' : ''}>
      <section>
        <h2 className="text-[11px] font-extrabold uppercase tracking-[0.15em] text-indigo-700 border-b-2 border-indigo-700 pb-1">{title}</h2>
        <div className="space-y-4 mt-3">
          {questions.map((q) => (
            <QuestionInput key={q.key} q={q} value={answers?.[q.key]} onChange={(v) => onChange(q.key, v)} />
          ))}
        </div>
      </section>
    </fieldset>
  )
}

/** Staff side: the saved answers (question text + answer). Nothing when there are none. */
export function CustomAnswersView({ app, className = '' }) {
  const list = app?.applicant?.customAnswers || []
  if (!list.length) return null
  return (
    <div className={`rounded-xl border border-indigo-200 bg-indigo-50/40 px-3 py-2.5 ${className}`}>
      <p className="text-[10px] font-bold uppercase tracking-wider text-indigo-700 mb-1.5">Additional Questions</p>
      <dl className="space-y-1.5">
        {list.map((a) => (
          <div key={a.key}>
            <dt className="text-[11px] text-slate-500 leading-snug">{a.question}</dt>
            <dd className="text-[13px] font-semibold text-slate-800 whitespace-pre-line">
              {a.type === 'declaration' ? '✓ Agreed'
                : a.type === 'file' && String(a.answer).startsWith('data:image')
                  ? <img src={a.answer} alt={a.question} className="mt-1 max-h-40 rounded-lg border border-slate-200" />
                  : a.answer}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

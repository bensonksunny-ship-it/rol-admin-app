// Renders a reviewer form's questions (Application Questions & Instructions
// settings) by type: MCQ as clickable radio pills (the picked option's label is the
// answer), Paragraph as a multi-line text box, Short Answer as a one-line box.
// `answers` is { [questionKey]: label | text }; `notes` (optional) adds a
// "Notes (optional)" line under each MCQ — the Deacon interview.
import { isYesAnswer } from '../constants/applicationReviewTemplates'

const ON = {
  yes: 'bg-emerald-600 text-white border-emerald-600',
  no: 'bg-rose-600 text-white border-rose-600',
  other: ['bg-indigo-600 text-white border-indigo-600', 'bg-amber-500 text-white border-amber-500', 'bg-sky-600 text-white border-sky-600', 'bg-violet-600 text-white border-violet-600'],
}
const onClass = (opt, i) => (isYesAnswer(opt) ? ON.yes : /^\s*no\b/i.test(opt) ? ON.no : ON.other[i % ON.other.length])

export default function ReviewQuestionFields({ questions, answers, onChange, notes = null, onNoteChange = null, accent = 'emerald' }) {
  const ring = { emerald: 'focus:ring-emerald-200', violet: 'focus:ring-violet-200', sky: 'focus:ring-sky-200', indigo: 'focus:ring-indigo-200' }[accent] || 'focus:ring-slate-200'
  const field = `w-full px-3 rounded-xl border border-slate-300 bg-white text-sm focus:outline-none focus:ring-2 ${ring}`
  return (
    <div className="space-y-2">
      {questions.map((q, i) => {
        const v = answers?.[q.key]
        const isText = q.type === 'long' || q.type === 'short'
        const labelId = `rq-${q.key}`
        const label = (
          <span id={labelId} className="block text-sm text-slate-700">
            {i + 1}. {q.title ? <b>{q.title}: </b> : null}{q.text}
            {q.required && <span className="text-red-500"> *</span>}
            {q.hint && <span className="block text-xs text-slate-500 mt-0.5">{q.hint}</span>}
          </span>
        )

        if (isText) {
          const text = typeof v === 'string' ? v : ''
          const max = q.maxLength > 0 ? q.maxLength : undefined
          const props = {
            value: text, maxLength: max, 'aria-labelledby': labelId, placeholder: q.placeholder || (q.type === 'long' ? 'Write your answer…' : 'Your answer'),
            onChange: (e) => onChange(q.key, e.target.value),
          }
          return (
            <div key={q.key} className={`rounded-xl border px-3 py-2.5 space-y-2 ${text.trim() ? 'border-slate-300 bg-slate-50/60' : 'border-slate-200'}`}>
              {label}
              {q.type === 'long'
                ? <textarea rows={4} {...props} className={`${field} py-2 resize-y min-h-[96px]`} />
                : <input {...props} className={`${field} h-10`} />}
              {max && <p className="text-[11px] text-slate-400 text-right">{text.length} / {max}</p>}
            </div>
          )
        }

        const picked = v === true ? q.options.find(isYesAnswer) : v // a legacy tick reads as the "Yes" option
        const options = (q.options || []).filter((o) => String(o).trim())
        return (
          <div key={q.key} className={`rounded-xl border px-3 py-2.5 space-y-2 ${picked ? 'border-slate-300 bg-slate-50/60' : 'border-slate-200'}`}>
            {label}
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-labelledby={labelId}>
              {options.map((opt, oi) => {
                const on = picked === opt
                return (
                  <button key={`${oi}-${opt}`} type="button" role="radio" aria-checked={on} onClick={() => onChange(q.key, opt)}
                    className={`min-h-[40px] px-4 rounded-full border text-sm font-semibold transition-colors inline-flex items-center gap-2 ${on ? onClass(opt, oi) : 'bg-white text-slate-700 border-slate-300 hover:border-slate-400'}`}>
                    <span className={`w-3.5 h-3.5 rounded-full border-2 flex-shrink-0 ${on ? 'border-white bg-white/40' : 'border-slate-400'}`} aria-hidden="true" />
                    {opt}
                  </button>
                )
              })}
            </div>
            {notes && (
              <input value={notes[q.key] || ''} onChange={(e) => onNoteChange(q.key, e.target.value)} placeholder="Notes (optional)" className={`${field} h-10`} />
            )}
          </div>
        )
      })}
    </div>
  )
}

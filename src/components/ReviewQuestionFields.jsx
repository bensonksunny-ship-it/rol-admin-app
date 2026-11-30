// Renders a reviewer form's questions (Application Questions & Instructions
// settings). Every question is an MCQ (Nov 2026): its options show as clickable
// radio pills and the picked option's label is the answer. `answers` is
// { [questionKey]: label }; `notes` (optional) adds a "Notes (optional)" line under
// each question — the Deacon interview.
import { isYesAnswer } from '../constants/applicationReviewTemplates'

const ON = {
  yes: 'bg-emerald-600 text-white border-emerald-600',
  no: 'bg-rose-600 text-white border-rose-600',
  other: ['bg-indigo-600 text-white border-indigo-600', 'bg-amber-500 text-white border-amber-500', 'bg-sky-600 text-white border-sky-600', 'bg-violet-600 text-white border-violet-600'],
}
const onClass = (opt, i) => (isYesAnswer(opt) ? ON.yes : /^\s*no\b/i.test(opt) ? ON.no : ON.other[i % ON.other.length])

export default function ReviewQuestionFields({ questions, answers, onChange, notes = null, onNoteChange = null, accent = 'emerald' }) {
  const ring = { emerald: 'focus:ring-emerald-200', violet: 'focus:ring-violet-200', sky: 'focus:ring-sky-200', indigo: 'focus:ring-indigo-200' }[accent] || 'focus:ring-slate-200'
  const field = `w-full px-3 h-10 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 ${ring}`
  return (
    <div className="space-y-2">
      {questions.map((q, i) => {
        const v = answers?.[q.key]
        const picked = v === true ? q.options.find(isYesAnswer) : v // a legacy tick reads as the "Yes" option
        const options = (q.options || []).filter((o) => String(o).trim())
        const labelId = `rq-${q.key}`
        return (
          <div key={q.key} className={`rounded-xl border px-3 py-2.5 space-y-2 ${picked ? 'border-slate-300 bg-slate-50/60' : 'border-slate-200'}`}>
            <span id={labelId} className="block text-sm text-slate-700">
              {i + 1}. {q.title ? <b>{q.title}: </b> : null}{q.text}
              {q.required && <span className="text-red-500"> *</span>}
              {q.hint && <span className="block text-xs text-slate-500 mt-0.5">{q.hint}</span>}
            </span>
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
              <input value={notes[q.key] || ''} onChange={(e) => onNoteChange(q.key, e.target.value)} placeholder="Notes (optional)" className={field} />
            )}
          </div>
        )
      })}
    </div>
  )
}

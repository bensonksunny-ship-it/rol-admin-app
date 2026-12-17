import { useMemo, useState } from 'react'
import { Check } from 'lucide-react'
import { EXAM_QUESTIONS_PER_SET, examQuestionProblem } from '../../constants/baptismExam'
import { parseMcqs } from '../../utils/parseMcqs'

const TILE = 'rounded-2xl border border-slate-200/80 bg-white dark:bg-slate-900 dark:border-slate-700 shadow-sm'
const EXAMPLE = `1. Who is the head of the Church?
A) The Senior Pastor
B) Jesus Christ *
C) The church board

2. How are we saved?
a. By good works
b. By grace, through faith
Answer: B`

const FIELD = 'w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-sm leading-relaxed text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-200 focus:border-indigo-400'

const isEmptySlot = (q) => !q.text.trim() && q.options.every((o) => !o.trim())
const count = (n) => `${n} question${n === 1 ? '' : 's'}`

/** A question's options as read-only lines, the correct one ticked. */
export function ExamOptionList({ q }) {
  return (
    <span className="mt-1.5 block space-y-1">
      {q.options.map((o, i) => o.trim() && (
        <span key={i} className={`flex items-start gap-1.5 text-sm ${q.answer === i ? 'font-semibold text-emerald-700 dark:text-emerald-400' : 'text-slate-600 dark:text-slate-300'}`}>
          <span className="w-4 h-5 flex-shrink-0 flex items-center justify-center">
            {q.answer === i ? <Check size={14} aria-label="Correct answer" /> : <span className="w-1.5 h-1.5 rounded-full bg-slate-300 dark:bg-slate-600" aria-hidden />}
          </span>
          <span className="min-w-0 break-words">{o}</span>
        </span>
      ))}
    </span>
  )
}

/**
 * Paste Questions (Bulk) for one exam set: paste → instant preview of what was read
 * (utils/parseMcqs.js; the answers may come in their own box) → apply, either into the empty slots or replacing the whole set.
 * `onApply(questions, message)` gets the set's new 20 questions; nothing is saved until
 * Save Changes.
 */
export default function BulkPasteQuestions({ label, questions, text, onText, answers, onAnswers, onApply, onClose }) {
  const [choice, setChoice] = useState('') // '' = the default for what was pasted
  const { questions: parsed, skipped, answers: key } = useMemo(() => parseMcqs(text, answers), [text, answers])
  const emptyIdx = questions.flatMap((q, i) => (isEmptySlot(q) ? [i] : []))
  const written = questions.length - emptyIdx.length
  const mode = written === 0 || emptyIdx.length === 0 ? 'replace' : choice || (parsed.length > emptyIdx.length ? 'replace' : 'fill')
  const slots = mode === 'fill' ? emptyIdx : questions.map((_, i) => i)
  const used = parsed.slice(0, slots.length)
  const attention = used.filter((q) => examQuestionProblem(q)).length
  const left = parsed.length - used.length

  const apply = () => {
    const bySlot = new Map(used.map((q, i) => [slots[i], q]))
    const next = questions.map((old, i) => {
      const q = bySlot.get(i)
      if (q) return { id: old.id, text: q.text, options: q.options, answer: q.answer }
      return mode === 'replace' ? { id: old.id, text: '', options: ['', '', '', ''], answer: null } : old
    })
    onApply(next, `${count(used.length)} added to ${label}. Press Save Changes to keep ${used.length === 1 ? 'it' : 'them'}.`)
  }

  const Mode = ({ value, title, hint }) => (
    <label className="flex items-start gap-2.5 cursor-pointer">
      <input type="radio" name="paste-mode" checked={mode === value} onChange={() => setChoice(value)} className="mt-0.5 w-4 h-4 accent-indigo-600" />
      <span className="text-sm text-slate-800 dark:text-slate-100">{title}<span className="block text-xs text-slate-500 dark:text-slate-400">{hint}</span></span>
    </label>
  )

  return (
    <section aria-label={`Paste questions into ${label}`} className="space-y-4">
      <div className={`${TILE} p-4 space-y-3`}>
        <div>
          <label htmlFor="bulk-paste" className="block text-sm font-bold text-slate-900 dark:text-slate-50">Paste questions into {label}</label>
          <p id="bulk-paste-help" className="text-sm text-slate-600 dark:text-slate-300 mt-0.5">
            Number the questions and letter the options. If the right answers are already marked, with * or “Answer: B”, they are picked up too.
          </p>
        </div>
        <textarea id="bulk-paste" aria-describedby="bulk-paste-help" autoFocus rows={10} value={text} onChange={(e) => onText(e.target.value)} placeholder={EXAMPLE} spellCheck={false} className={FIELD} />

        <div>
          <label htmlFor="bulk-answers" className="block text-sm font-bold text-slate-900 dark:text-slate-50">Correct answers</label>
          <p id="bulk-answers-help" className="text-sm text-slate-600 dark:text-slate-300 mt-0.5">
            Only needed when they aren&apos;t marked in the questions. Use numbers, like “1. B, 2. C”, or just the letters in order.
          </p>
        </div>
        <textarea id="bulk-answers" aria-describedby="bulk-answers-help" rows={3} value={answers} onChange={(e) => onAnswers(e.target.value)} placeholder="1. B, 2. C, 3. A, 4. D" spellCheck={false} className={FIELD} />

        {text.trim() && (
          <div role="status" className="text-sm text-slate-700 dark:text-slate-200 space-y-1">
            {parsed.length === 0
              ? <p className="text-amber-800 dark:text-amber-400">No questions found yet. Check that each question has a number and its options start with A), B), C).</p>
              : <p className="font-semibold">{count(parsed.length)} found{attention > 0 && <span className="text-amber-800 dark:text-amber-400">, {attention} to finish by hand</span>}</p>}
            {parsed.length > 0 && key.unused > 0 && (
              <p className="text-amber-800 dark:text-amber-400">
                {key.unused === 1 ? '1 of the correct answers has' : `${key.unused} of the correct answers have`} no matching question. Check the numbering.
              </p>
            )}
            {left > 0 && (
              <p className="text-amber-800 dark:text-amber-400">
                {mode === 'fill' ? `Only ${slots.length} slots are empty` : `A set holds ${EXAM_QUESTIONS_PER_SET}`}, so the last {count(left)} won&apos;t be added.
              </p>
            )}
            {skipped.length > 0 && <p className="text-xs text-slate-500 dark:text-slate-400 break-words">Not part of a question, left out: {skipped.slice(0, 3).join(' · ')}{skipped.length > 3 ? ` and ${skipped.length - 3} more lines` : ''}</p>}
          </div>
        )}

        {parsed.length > 0 && written > 0 && emptyIdx.length > 0 && (
          <fieldset className="space-y-2">
            <legend className="sr-only">Where the questions go</legend>
            {Mode({ value: 'fill', title: 'Fill the empty slots', hint: `Keeps the ${count(written)} already in ${label}.` })}
            {Mode({ value: 'replace', title: `Replace all of ${label}`, hint: `Removes the ${count(written)} already there.` })}
          </fieldset>
        )}
        {parsed.length > 0 && emptyIdx.length === 0 && (
          <p className="text-sm text-amber-800 dark:text-amber-400">{label} is full, so this replaces all {written} of its questions.</p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={apply} disabled={!used.length}
            className="min-h-[40px] px-4 rounded-xl bg-indigo-600 text-white text-sm font-bold hover:bg-indigo-700 disabled:opacity-50">
            {!used.length ? 'Add questions' : mode === 'replace' && written > 0 ? `Replace with ${count(used.length)}` : `Add ${count(used.length)}`}
          </button>
          <button type="button" onClick={onClose} className="min-h-[40px] px-4 rounded-xl text-sm font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">
            Cancel
          </button>
        </div>
      </div>

      {used.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-bold text-slate-900 dark:text-slate-50">Preview</h3>
          <ol className="space-y-2">
            {used.map((q, i) => {
              const problem = [...q.notes, examQuestionProblem(q)].filter(Boolean).join('. ')
              return (
                <li key={i} className={`${TILE} flex items-start gap-3 px-4 py-3`}>
                  <span title={`Goes into question ${slots[i] + 1}`} className={`w-7 h-7 flex-shrink-0 rounded-full flex items-center justify-center text-xs font-bold ${problem ? 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400' : 'bg-emerald-600 text-white'}`}>
                    {slots[i] + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold break-words text-slate-800 dark:text-slate-100">{q.text || 'No question text'}</span>
                    <ExamOptionList q={q} />
                    {problem && <span className="block mt-1 text-xs text-amber-700 dark:text-amber-400">{problem}</span>}
                  </span>
                </li>
              )
            })}
          </ol>
        </div>
      )}
    </section>
  )
}

import { useMemo } from 'react'
import { ArrowRight } from 'lucide-react'
import { EXAM_QUESTIONS_PER_SET, examQuestionProblem } from '../../constants/baptismExam'
import { readAnswerKey } from '../../utils/parseMcqs'

const TILE = 'rounded-2xl border border-slate-200/80 bg-white dark:bg-slate-900 dark:border-slate-700 shadow-sm'
const FIELD = 'w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-sm leading-relaxed text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-200 focus:border-indigo-400'
const letter = (i) => (i === null || i === undefined ? '–' : String.fromCharCode(65 + i))
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`

/**
 * Paste Answers (Bulk) for one exam set: an answer key (1. B / 2) A / 1-C / A, B, C /
 * BCAD / one letter per line) marks the correct option on the set's EXISTING questions.
 * Preview first; `onApply(questions, message)` gets the updated set. Nothing is saved
 * until Save Changes.
 */
export default function BulkPasteAnswers({ label, questions, text, onText, onApply, onClose }) {
  const { rows, given, unused } = useMemo(() => readAnswerKey(questions, text), [questions, text])
  const good = rows.filter((r) => r.answer !== null)
  const changes = good.filter((r) => questions[r.index].answer !== r.answer)
  const bad = rows.filter((r) => r.answer === null)
  const readyAfter = questions.filter((q, i) => {
    const r = good.find((x) => x.index === i)
    return !examQuestionProblem(r ? { ...q, answer: r.answer } : q)
  }).length

  const apply = () => {
    const byIndex = new Map(good.map((r) => [r.index, r.answer]))
    onApply(
      questions.map((q, i) => (byIndex.has(i) ? { ...q, answer: byIndex.get(i) } : q)),
      `${plural(changes.length, 'answer')} marked in ${label}. Press Save Changes to keep them.`,
    )
  }

  return (
    <section aria-label={`Paste answers into ${label}`} className="space-y-4">
      <div className={`${TILE} p-4 space-y-3`}>
        <div>
          <label htmlFor="bulk-answer-key" className="block text-sm font-bold text-slate-900 dark:text-slate-50">Paste the answer key for {label}</label>
          <p id="bulk-answer-key-help" className="text-sm text-slate-600 dark:text-slate-300 mt-0.5">
            Marks the correct option on the questions already in {label}. Use numbers, like “1. B” or “2) A” or “3-C”, or just the letters in order: “B, A, D…” or one per line.
          </p>
        </div>
        <textarea id="bulk-answer-key" aria-describedby="bulk-answer-key-help" autoFocus rows={6} value={text} onChange={(e) => onText(e.target.value)}
          placeholder={'1. B\n2. A\n3. D'} spellCheck={false} className={FIELD} />

        {text.trim() && (
          <div role="status" className="text-sm text-slate-700 dark:text-slate-200 space-y-1">
            {given === 0
              ? <p className="text-amber-800 dark:text-amber-400">No answers found yet. Write a letter for each question, like “1. B”.</p>
              : <p className="font-semibold">{plural(good.length, 'answer')} read, {changes.length} to mark. After this: {readyAfter} of {EXAM_QUESTIONS_PER_SET} ready.</p>}
            {bad.length > 0 && <p className="text-amber-800 dark:text-amber-400">{plural(bad.length, 'answer')} couldn&apos;t be used, shown below.</p>}
            {unused > 0 && <p className="text-amber-800 dark:text-amber-400">{plural(unused, 'answer')} {unused === 1 ? 'has' : 'have'} no matching question. {label} has {questions.length} questions.</p>}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={apply} disabled={!changes.length}
            className="min-h-[40px] px-4 rounded-xl bg-indigo-600 text-white text-sm font-bold hover:bg-indigo-700 disabled:opacity-50">
            {changes.length ? `Mark ${plural(changes.length, 'answer')}` : 'Mark answers'}
          </button>
          <button type="button" onClick={onClose} className="min-h-[40px] px-4 rounded-xl text-sm font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">
            Cancel
          </button>
        </div>
      </div>

      {rows.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-bold text-slate-900 dark:text-slate-50">Preview</h3>
          <ol className="space-y-2">
            {rows.map((r) => {
              const q = questions[r.index]
              const before = q.answer
              return (
                <li key={r.index} className={`${TILE} flex items-start gap-3 px-4 py-3`}>
                  <span className={`w-7 h-7 flex-shrink-0 rounded-full flex items-center justify-center text-xs font-bold ${r.answer === null ? 'bg-amber-100 text-amber-800' : 'bg-emerald-600 text-white'}`}>
                    {r.index + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={`block text-sm break-words ${q.text.trim() ? 'font-semibold text-slate-800 dark:text-slate-100' : 'text-slate-400'}`}>{q.text.trim() || 'Not written yet'}</span>
                    {r.answer === null ? (
                      <span className="block mt-1 text-xs text-amber-700 dark:text-amber-400">{r.note}. Not changed.</span>
                    ) : (
                      <span className="mt-1 flex items-start gap-1.5 text-sm">
                        {before !== null && before !== r.answer && (
                          <><span className="text-slate-400 line-through tabular-nums">{letter(before)}</span><ArrowRight size={14} className="mt-0.5 text-slate-400 flex-shrink-0" aria-label="changes to" /></>
                        )}
                        <span className="font-semibold text-emerald-700 dark:text-emerald-400 break-words min-w-0">
                          {letter(r.answer)}. {q.options[r.answer]}
                          {before === r.answer && <span className="font-normal text-slate-500 dark:text-slate-400"> (already marked)</span>}
                        </span>
                      </span>
                    )}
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

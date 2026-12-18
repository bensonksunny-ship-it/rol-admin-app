import { useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, ClipboardPaste, Trash2, X } from 'lucide-react'
import {
  parseProgramPaste, parseDurationMinutes, rowProblem, formatTime12, addMinutesHHmm, formatMinutes,
} from '../../utils/parseProgramPaste'

const INPUT = 'w-full min-w-0 px-2.5 py-2 border border-slate-300 bg-white rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500'
const EXAMPLE = 'Sl No\tProgram\tDuration\n1\tOpening Prayer\t5 min\n2\tPraise & Worship\t00:20\n3\tWord\t1 hr 10 min'

const newId = () => (typeof crypto !== 'undefined' && crypto.randomUUID
  ? crypto.randomUUID()
  : `${Date.now()}-${Math.random().toString(36).slice(2)}`)

/**
 * Event Management → Program → Bulk Paste Program. Paste rows (Sl No, Program, Duration,
 * optional By) → editable preview with each row's Start – End worked out from the
 * event's "Schedule starts at" → Save writes them in one go (onSave gets the full,
 * sorted program list). Add to the end keeps current programs (pasted rows are
 * numbered after them); Replace swaps the whole list.
 */
export default function BulkPasteProgram({ existingPrograms = [], scheduleStart, onSave, onClose }) {
  const existing = useMemo(() => [...existingPrograms].sort((a, b) => Number(a.programNo ?? 0) - Number(b.programNo ?? 0)), [existingPrograms])
  const [text, setText] = useState('')
  const [rows, setRows] = useState(null) // null = still pasting
  const [mode, setMode] = useState('append')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const appending = mode === 'append' && existing.length > 0
  const existingMins = existing.reduce((s, p) => s + (Number(p.duration) || 0), 0)
  const maxNo = existing.reduce((m, p) => Math.max(m, Number(p.programNo) || 0), 0)
  const lastEnd = scheduleStart ? addMinutesHHmm(scheduleStart, existingMins) : ''

  // Start – End for each row, in the order shown (= Sl No order).
  const timed = useMemo(() => {
    if (!rows) return []
    let t = scheduleStart ? (appending ? addMinutesHHmm(scheduleStart, existingMins) : scheduleStart) : ''
    return rows.map((r) => {
      const mins = parseDurationMinutes(r.durationText)
      const start = t
      const end = t && mins ? addMinutesHHmm(t, mins) : ''
      if (t) t = end || t
      return { ...r, mins, start, end, problem: rowProblem(r) }
    })
  }, [rows, scheduleStart, appending, existingMins])

  const problems = timed.filter((r) => r.problem).length
  const totalMins = timed.reduce((s, r) => s + (r.mins || 0), 0)
  const dupNos = useMemo(() => {
    const seen = new Map()
    ;(rows || []).forEach((r) => seen.set(Number(r.slNo), (seen.get(Number(r.slNo)) || 0) + 1))
    return [...seen].filter(([, n]) => n > 1).map(([k]) => k)
  }, [rows])

  const read = () => {
    const parsed = parseProgramPaste(text)
    if (!parsed.length) { setError('No program rows found. Paste rows like: 1 | Opening Prayer | 5 min'); return }
    setError(''); setRows(parsed)
  }
  const change = (key, patch) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)))
  const sortBySl = () => setRows((rs) => [...rs].sort((a, b) => Number(a.slNo) - Number(b.slNo)))
  // Move a row up/down: it swaps places and Sl Nos with its neighbour.
  const move = (i, dir) => setRows((rs) => {
    const j = i + dir
    if (j < 0 || j >= rs.length) return rs
    const next = [...rs]
    const a = next[i]; const b = next[j]
    next[i] = { ...b, slNo: a.slNo }
    next[j] = { ...a, slNo: b.slNo }
    return next
  })

  const save = async () => {
    if (problems || !timed.length) return
    setSaving(true); setError('')
    const sorted = [...timed].sort((a, b) => Number(a.slNo) - Number(b.slNo))
    const pasted = sorted.map((r, i) => ({
      id: newId(),
      programNo: appending ? maxNo + i + 1 : Number(r.slNo),
      programName: r.program.trim(),
      programBy: String(r.by || '').trim(),
      duration: r.mins,
      realtime: { durationMinutes: null, time: null, startAtMs: null },
    }))
    const all = (appending ? [...existing, ...pasted] : pasted).sort((a, b) => Number(a.programNo ?? 0) - Number(b.programNo ?? 0))
    try {
      await onSave(all, pasted.length)
    } catch (e) {
      console.error('BulkPasteProgram save', e)
      setError('Could not save the programs. Please check your connection and try again.')
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-3 sm:p-4" role="dialog" aria-modal="true" aria-label="Bulk Paste Program">
      <div className="bg-white border border-slate-200 rounded-2xl shadow-2xl w-full max-w-4xl max-h-[92vh] flex flex-col">
        <div className="flex items-center gap-3 px-4 sm:px-6 py-4 border-b border-slate-200">
          <ClipboardPaste size={18} className="text-indigo-600 flex-shrink-0" aria-hidden />
          <h3 className="flex-1 font-semibold text-slate-900">Bulk Paste Program</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100">
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-4">
          {rows === null ? (
            <>
              <p className="text-sm text-slate-600">
                Copy the rows from Excel or Google Sheets and paste them here, or type one program per line with <b>|</b> or commas between columns:
                {' '}<b>Sl No</b>, <b>Program</b>, <b>Duration</b> (an optional 4th column, <b>By</b>, is also read). A header row is skipped.
              </p>
              <textarea rows={10} value={text} onChange={(e) => setText(e.target.value)} autoFocus
                placeholder={EXAMPLE} aria-label="Pasted program rows"
                className={`${INPUT} font-mono text-[13px] leading-relaxed`} />
              <p className="text-xs text-slate-500">Duration can be 15, 15 min, 15m, 00:15 or 1 hr 10 min.</p>
              {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
            </>
          ) : (
            <>
              {existing.length > 0 && (
                <fieldset className="flex flex-wrap gap-2">
                  <legend className="sr-only">How to add the pasted programs</legend>
                  {[
                    { k: 'append', label: `Add after the ${existing.length} current program${existing.length === 1 ? '' : 's'}` },
                    { k: 'replace', label: 'Replace the current program list' },
                  ].map(({ k, label }) => (
                    <label key={k} className={`inline-flex items-center gap-2 min-h-[40px] px-3 rounded-lg border text-sm cursor-pointer ${mode === k ? 'border-indigo-500 bg-indigo-50 text-indigo-800 font-semibold' : 'border-slate-300 text-slate-700'}`}>
                      <input type="radio" name="bulk-program-mode" checked={mode === k} onChange={() => setMode(k)} className="accent-indigo-600" />
                      {label}
                    </label>
                  ))}
                </fieldset>
              )}
              {mode === 'replace' && existing.length > 0 && (
                <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  The current programs, and any Live Control times recorded for them, will be removed when you save.
                </p>
              )}
              <p className="text-sm text-slate-600">
                {scheduleStart
                  ? <>Times start at <b>{formatTime12(appending ? lastEnd : scheduleStart)}</b>{appending ? ', when the current programs end' : ' (Schedule starts at)'} and follow Sl No order. Edit any cell; times update as you type.</>
                  : <span className="text-amber-800">Set <b>Schedule starts at</b> on the Program tab to see start and end times.</span>}
                {appending && ' Pasted rows are numbered after the current programs.'}
              </p>

              <ol className="space-y-2">
                {timed.map((r, i) => (
                  <li key={r.key} className={`rounded-xl border p-3 ${r.problem ? 'border-red-200 bg-red-50/40' : 'border-slate-200 bg-white'}`}>
                    <div className="grid grid-cols-[4.5rem_1fr] sm:grid-cols-[4.5rem_minmax(0,1fr)_9rem_minmax(0,10rem)] gap-2 items-start">
                      <label className="block">
                        <span className="block text-[11px] font-semibold text-slate-500 mb-0.5">Sl No</span>
                        <input type="number" min="1" value={r.slNo} onChange={(e) => change(r.key, { slNo: e.target.value === '' ? '' : Number(e.target.value) })}
                          onBlur={sortBySl} className={`${INPUT} tabular-nums ${dupNos.includes(Number(r.slNo)) ? 'border-amber-400' : ''}`} />
                      </label>
                      <label className="block min-w-0">
                        <span className="block text-[11px] font-semibold text-slate-500 mb-0.5">Program</span>
                        <input value={r.program} onChange={(e) => change(r.key, { program: e.target.value })} className={INPUT} />
                      </label>
                      <label className="block">
                        <span className="block text-[11px] font-semibold text-slate-500 mb-0.5">Duration</span>
                        <input value={r.durationText} onChange={(e) => change(r.key, { durationText: e.target.value })} placeholder="15 min" className={INPUT} />
                      </label>
                      <label className="block min-w-0">
                        <span className="block text-[11px] font-semibold text-slate-500 mb-0.5">By (optional)</span>
                        <input value={r.by} onChange={(e) => change(r.key, { by: e.target.value })} className={INPUT} />
                      </label>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      {r.mins ? <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">{formatMinutes(r.mins)}</span> : null}
                      {r.start && r.end && (
                        <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-sky-50 text-sky-700 tabular-nums">
                          {formatTime12(r.start)} – {formatTime12(r.end)}
                        </span>
                      )}
                      {r.problem && <span className="text-xs font-semibold text-red-700">{r.problem}</span>}
                      <span className="flex-1" />
                      <button type="button" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move ${r.program || 'row'} up`}
                        className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100 disabled:opacity-30"><ArrowUp size={16} /></button>
                      <button type="button" onClick={() => move(i, 1)} disabled={i === timed.length - 1} aria-label={`Move ${r.program || 'row'} down`}
                        className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-500 hover:bg-slate-100 disabled:opacity-30"><ArrowDown size={16} /></button>
                      <button type="button" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} aria-label={`Remove ${r.program || 'row'}`}
                        className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50"><Trash2 size={16} /></button>
                    </div>
                  </li>
                ))}
              </ol>
              {dupNos.length > 0 && (
                <p className="text-xs text-amber-800">Sl No {dupNos.join(', ')} is used more than once. They are kept in the order shown.</p>
              )}
              {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 px-4 sm:px-6 py-3 border-t border-slate-200">
          {rows === null ? (
            <>
              <span className="flex-1" />
              <button type="button" onClick={onClose} className="min-h-[44px] px-4 rounded-xl border border-slate-300 text-sm text-slate-700 hover:bg-slate-50">Cancel</button>
              <button type="button" onClick={read} disabled={!text.trim()}
                className="min-h-[44px] px-5 rounded-xl bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50">
                Preview
              </button>
            </>
          ) : (
            <>
              <p className="flex-1 min-w-0 text-sm text-slate-600">
                <b className="text-slate-900">{timed.length}</b> program{timed.length === 1 ? '' : 's'} · {formatMinutes(totalMins)}
                {problems > 0 && <span className="text-red-700"> · {problems} to fix</span>}
              </p>
              <button type="button" onClick={() => setRows(null)} className="min-h-[44px] px-4 rounded-xl border border-slate-300 text-sm text-slate-700 hover:bg-slate-50">Back to paste</button>
              <button type="button" onClick={save} disabled={saving || problems > 0 || !timed.length}
                className="min-h-[44px] px-5 rounded-xl bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50">
                {saving ? 'Saving…' : `Save ${timed.length} program${timed.length === 1 ? '' : 's'}`}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

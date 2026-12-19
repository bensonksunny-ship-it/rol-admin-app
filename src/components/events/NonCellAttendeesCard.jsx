import { useState } from 'react'
import { UserPlus, X } from 'lucide-react'

// Live Control → Attendance: walk-in guests and people in no cell group, kept on the
// event's own record ({ id, name, eventId }) for the headcount only. Never creates a
// PCS profile or a directory entry (Dec 2026).

const newId = () => (globalThis.crypto?.randomUUID?.() || `nc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`)
const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ')

/** One name, or many pasted with commas / new lines. */
function splitNames(text) {
  return String(text || '').split(/[\n,;]+/).map(norm).filter(Boolean)
}

export default function NonCellAttendeesCard({ attendees = [], eventId, canEdit, onChange }) {
  const [input, setInput] = useState('')
  const [note, setNote] = useState('')

  const add = () => {
    const names = splitNames(input)
    if (!canEdit || !eventId || !names.length) return
    const have = new Set(attendees.map((a) => norm(a.name).toLowerCase()))
    const fresh = []
    let skipped = 0
    for (const name of names) {
      const k = name.toLowerCase()
      if (have.has(k)) { skipped++; continue }
      have.add(k)
      fresh.push({ id: newId(), name, eventId })
    }
    if (fresh.length) onChange([...attendees, ...fresh])
    setNote(skipped ? `${skipped} name${skipped > 1 ? 's were' : ' was'} already on the list.` : '')
    setInput('')
  }
  const remove = (id) => { if (canEdit) onChange(attendees.filter((a) => a.id !== id)) }

  return (
    <section className="w-full max-w-none rounded-xl border border-emerald-200 bg-emerald-50/40 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-8 h-8 rounded-lg bg-emerald-600 text-white flex items-center justify-center flex-shrink-0"><UserPlus className="w-4 h-4" /></span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-slate-800 text-sm leading-tight">Visitors / Non-Cell Attendees</p>
          <p className="text-xs text-slate-500">Walk-ins and people in no cell group. Counted for this event only; no PCS profile is created.</p>
        </div>
        <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200 whitespace-nowrap">{attendees.length} added</span>
      </div>

      {canEdit && (
        <div className="mt-3 flex flex-col sm:flex-row gap-2 sm:items-start">
          <textarea
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); add() } }}
            aria-label="Visitor or non-cell attendee names"
            placeholder="Type a name and press Enter, or paste several (comma or one per line)"
            className="w-full min-w-0 flex-1 min-h-[44px] max-h-40 px-3 py-2.5 rounded-lg border border-slate-300 bg-white text-sm resize-y focus:outline-none focus:ring-2 focus:ring-emerald-300"
          />
          <button type="button" disabled={!splitNames(input).length || !eventId} onClick={add}
            className="min-h-[44px] px-5 rounded-lg bg-emerald-600 text-white text-sm font-bold hover:bg-emerald-700 disabled:opacity-60">
            Add
          </button>
        </div>
      )}
      {note && <p className="mt-1.5 text-xs text-amber-700">{note}</p>}

      {attendees.length > 0 ? (
        <ul className="mt-3 flex flex-wrap gap-2">
          {attendees.map((a) => (
            <li key={a.id} className="inline-flex items-center gap-1 pl-3 pr-1 py-1 rounded-full bg-white border border-emerald-200 text-sm text-slate-800">
              <span className="max-w-[16rem] truncate">{a.name}</span>
              {canEdit && (
                <button type="button" onClick={() => remove(a.id)} aria-label={`Remove ${a.name}`} title="Remove"
                  className="w-7 h-7 rounded-full flex items-center justify-center text-slate-400 hover:bg-red-50 hover:text-red-600">
                  <X className="w-4 h-4" />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-xs text-slate-500">No visitors added yet.</p>
      )}
    </section>
  )
}

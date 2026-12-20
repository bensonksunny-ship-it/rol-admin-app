import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { runOfShow, eventStartTime } from '../../utils/eventRunOfShow'
import { formatDMY } from '../../utils/date'

// Published Event Program — its own read-only window, opened from the banner
// (PublishedEventsBanner) by any login. Separate from the Sunday Plan on purpose
// (Dec 2026, user's call): event programs never feed Sunday Plan / Sunday Ministry.
// Follows Live Control as it runs. BY is the name typed in Event Management, never an id.

const STATUS = {
  live: { label: 'Live', chip: 'bg-pink-500 text-white border-pink-500', bar: 'bg-pink-500' },
  done: { label: 'Completed', chip: 'bg-emerald-50 text-emerald-700 border-emerald-200', bar: 'bg-emerald-500' },
  ready: { label: 'Not started', chip: 'bg-slate-100 text-slate-600 border-slate-200', bar: 'bg-indigo-500' },
}

export default function PublishedEventModal({ event, onClose }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = overflow }
  }, [onClose])

  const show = runOfShow(event)
  const status = STATUS[show.status] || STATUS.ready
  const start = eventStartTime(event)
  const percent = show.total ? Math.round((show.completed / show.total) * 100) : 0

  return createPortal(
    <div className="fixed inset-0 z-[70] bg-black/50 flex items-center justify-center"
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div role="dialog" aria-modal="true" aria-labelledby="published-event-title"
        className="w-full max-w-4xl mx-2 sm:mx-auto max-h-[90vh] overflow-y-auto bg-white rounded-2xl shadow-2xl">
        <div className="sticky top-0 z-10 bg-white border-b border-slate-200 px-4 sm:px-5 py-4">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Published Event Program</p>
              <h2 id="published-event-title" className="text-lg font-bold text-slate-900 break-words">{event.name || 'Event'}</h2>
              <p className="text-sm text-slate-500">{[event.date && formatDMY(event.date), start && `Starts ${start}`].filter(Boolean).join(' · ')}</p>
            </div>
            <button type="button" onClick={onClose} aria-label="Close" autoFocus
              className="w-9 h-9 flex-shrink-0 rounded-full bg-slate-100 text-slate-500 hover:bg-slate-200 flex items-center justify-center">
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>
          <div className="mt-3 flex items-center gap-3">
            <span className={`text-xs font-bold px-2.5 py-1 rounded-full border whitespace-nowrap ${status.chip}`}>{status.label}</span>
            <div className="flex-1 h-2 rounded-full bg-slate-100 overflow-hidden">
              <div className={`h-full rounded-full transition-all ${status.bar}`} style={{ width: `${percent}%` }} />
            </div>
            <span className="text-sm font-bold tabular-nums text-slate-700 whitespace-nowrap">{show.completed} / {show.total}</span>
          </div>
          {show.current && (
            <p className="mt-2 text-xs font-semibold text-pink-700 break-words">
              Now: {show.current.name || 'Program'}{show.current.by ? ` · ${show.current.by}` : ''}
            </p>
          )}
        </div>

        {show.total === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-slate-500">The program has not been added yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="text-left px-3 sm:px-4 py-2 font-semibold w-10">#</th>
                  <th className="text-left px-3 sm:px-4 py-2 font-semibold min-w-[9rem]">Program</th>
                  <th className="text-left px-3 sm:px-4 py-2 font-semibold min-w-[9rem]">By</th>
                  <th className="text-left px-3 sm:px-4 py-2 font-semibold">Duration</th>
                  <th className="text-left px-3 sm:px-4 py-2 font-semibold">Start</th>
                  <th className="text-left px-3 sm:px-4 py-2 font-semibold">End</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {show.rows.map((r) => (
                  <tr key={r.key} className={r.state === 'live' ? 'bg-pink-50' : r.state === 'done' ? 'text-slate-500' : ''}>
                    <td className="px-3 sm:px-4 py-2 font-bold tabular-nums text-slate-500">{r.no}</td>
                    <td className="px-3 sm:px-4 py-2">
                      <span className={`font-semibold break-words ${r.state === 'done' ? 'text-slate-500' : 'text-slate-900'}`}>{r.name || '—'}</span>
                      {r.state === 'live' && <span className="ml-2 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-pink-500 text-white align-middle whitespace-nowrap">Live now</span>}
                      {r.state === 'done' && <span className="ml-2 text-[10px] font-bold text-emerald-700 align-middle">✓</span>}
                    </td>
                    <td className="px-3 sm:px-4 py-2 break-words">{r.by || '—'}</td>
                    <td className="px-3 sm:px-4 py-2 whitespace-nowrap tabular-nums">{r.duration ? `${r.duration} min` : '—'}</td>
                    <td className="px-3 sm:px-4 py-2 whitespace-nowrap tabular-nums">{r.start || '—'}</td>
                    <td className="px-3 sm:px-4 py-2 whitespace-nowrap tabular-nums">{r.end || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}

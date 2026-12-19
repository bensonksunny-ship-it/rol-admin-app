import { useEffect, useMemo, useState } from 'react'
import { CalendarDays, ChevronDown, Radio } from 'lucide-react'
import { subscribePublishedDepartmentEvents } from '../../services/firestore'
import { runOfShow, eventStartTime, isUpcomingOrActive } from '../../utils/eventRunOfShow'

// App-wide, read-only (MainLayout, every department and login): each published
// upcoming / running event from Event Management with its Run of Show, updating live
// as the Events team edits or runs it in Live Control. Names only, never ids.

const todayIso = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const ddmmyyyy = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''))
  return m ? `${m[3]}/${m[2]}/${m[1]}` : ''
}
const OPEN_KEY = (id) => `published_event_open_${id}`

function EventCard({ ev }) {
  const show = runOfShow(ev)
  const [openPref, setOpenPref] = useState(() => {
    try { const v = sessionStorage.getItem(OPEN_KEY(ev.id)); return v == null ? null : v === '1' } catch { return null }
  })
  const open = openPref ?? show.status === 'live' // open by itself while it is running
  const toggle = () => {
    const next = !open
    setOpenPref(next)
    try { sessionStorage.setItem(OPEN_KEY(ev.id), next ? '1' : '0') } catch { /* private mode */ }
  }
  const start = eventStartTime(ev)
  const line = [ev.name || 'Event', ddmmyyyy(ev.date), start && `Starts ${start}`].filter(Boolean).join(' · ')
  const live = show.status === 'live'

  return (
    <section className={`w-full max-w-none rounded-2xl border shadow-sm overflow-hidden ${live ? 'border-pink-300 bg-pink-50/40' : 'border-indigo-200 bg-white'}`}>
      <button type="button" onClick={toggle} aria-expanded={open}
        className="w-full text-left px-4 py-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 hover:bg-slate-50/70">
        <span className={`w-9 h-9 flex-shrink-0 rounded-xl text-white flex items-center justify-center ${live ? 'bg-pink-500' : 'bg-gradient-to-br from-indigo-600 to-purple-600'}`}>
          {live ? <Radio className="w-5 h-5" /> : <CalendarDays className="w-5 h-5" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-400">Published Event Program</span>
          <span className="block font-bold text-slate-900 truncate">{line}</span>
          {live && show.current && <span className="block text-xs font-semibold text-pink-700 truncate">Now: {show.current.name || 'Program'}{show.current.by ? ` · ${show.current.by}` : ''}</span>}
        </span>
        {show.total > 0 && (
          <span className={`text-xs font-bold px-2.5 py-1 rounded-full border whitespace-nowrap ${
            live ? 'bg-pink-500 text-white border-pink-500'
              : show.status === 'done' ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
              : 'bg-indigo-50 text-indigo-700 border-indigo-200'}`}>
            {live ? `Live · ${show.completed} / ${show.total} done` : show.status === 'done' ? `Completed ${show.total} / ${show.total}` : `${show.total} program${show.total === 1 ? '' : 's'}`}
          </span>
        )}
        <ChevronDown className={`w-5 h-5 text-slate-400 flex-shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>

      {open && (
        <div className="border-t border-slate-200 bg-white">
          {show.total === 0 ? (
            <p className="px-4 py-3 text-sm text-slate-500">The program has not been added yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="text-left px-3 sm:px-4 py-2 font-semibold w-10">#</th>
                    <th className="text-left px-3 sm:px-4 py-2 font-semibold min-w-[10rem]">Program</th>
                    <th className="text-left px-3 sm:px-4 py-2 font-semibold">By</th>
                    <th className="text-left px-3 sm:px-4 py-2 font-semibold whitespace-nowrap">Duration</th>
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
                        {r.state === 'live' && <span className="ml-2 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-pink-500 text-white align-middle">Live now</span>}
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
      )}
    </section>
  )
}

export default function PublishedEventsBanner({ className = '' }) {
  const [events, setEvents] = useState([])
  useEffect(() => subscribePublishedDepartmentEvents(setEvents), [])
  const shown = useMemo(() => {
    const today = todayIso()
    return events.filter((ev) => isUpcomingOrActive(ev, today))
      .sort((a, b) => String(a.date || '9999').localeCompare(String(b.date || '9999')))
  }, [events])
  if (!shown.length) return null
  return (
    <div className={`w-full max-w-none space-y-2 ${className}`}>
      {shown.map((ev) => <EventCard key={ev.id} ev={ev} />)}
    </div>
  )
}

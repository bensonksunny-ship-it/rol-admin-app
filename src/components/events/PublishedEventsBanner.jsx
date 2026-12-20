import { useCallback, useEffect, useMemo, useState } from 'react'
import { CalendarDays, ChevronRight, Radio } from 'lucide-react'
import { subscribePublishedDepartmentEvents } from '../../services/firestore'
import { runOfShow, eventStartTime, isUpcomingOrActive } from '../../utils/eventRunOfShow'
import { formatDMY } from '../../utils/date'
import PublishedEventModal from './PublishedEventModal'

// App-wide, read-only (MainLayout, every department and login): one banner per
// published upcoming / running event from Event Management. Clicking it opens the
// event's program in its own window (PublishedEventModal). Names only, never ids.

const todayIso = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function EventBanner({ ev, onOpen }) {
  const show = runOfShow(ev)
  const start = eventStartTime(ev)
  const line = [ev.name || 'Event', ev.date && formatDMY(ev.date), start && `Starts ${start}`].filter(Boolean).join(' · ')
  const live = show.status === 'live'

  return (
    <button type="button" onClick={onOpen} aria-haspopup="dialog"
      className={`w-full text-left rounded-2xl border shadow-sm px-4 py-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 transition-colors ${live ? 'border-pink-300 bg-pink-50 hover:bg-pink-100/70' : 'border-indigo-200 bg-white hover:bg-slate-50'}`}>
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
      <ChevronRight className="w-5 h-5 text-slate-400 flex-shrink-0" aria-hidden="true" />
    </button>
  )
}

export default function PublishedEventsBanner({ className = '' }) {
  const [events, setEvents] = useState([])
  const [openId, setOpenId] = useState(null)
  const close = useCallback(() => setOpenId(null), [])
  useEffect(() => subscribePublishedDepartmentEvents(setEvents), [])
  const shown = useMemo(() => {
    const today = todayIso()
    return events.filter((ev) => isUpcomingOrActive(ev, today))
      .sort((a, b) => String(a.date || '9999').localeCompare(String(b.date || '9999')))
  }, [events])
  // Looked up live, so the open window follows edits and closes if it is unpublished.
  const openEvent = shown.find((ev) => ev.id === openId)
  if (!shown.length) return null
  return (
    <div className={`w-full max-w-none space-y-2 ${className}`}>
      {shown.map((ev) => <EventBanner key={ev.id} ev={ev} onOpen={() => setOpenId(ev.id)} />)}
      {openEvent && <PublishedEventModal event={openEvent} onClose={close} />}
    </div>
  )
}

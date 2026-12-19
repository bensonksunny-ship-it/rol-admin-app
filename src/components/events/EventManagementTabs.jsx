import { useEffect, useState } from 'react'
import { format } from 'date-fns'
import {
  getDepartmentEvents,
  addDepartmentEvent,
  updateDepartmentEvent,
  deleteDepartmentEvent,
  syncChristmasAppTheme,
  eventChristmasThemeOn,
  getCellGroups,
  getCellGroupMembers,
} from '../../services/firestore'
import LiveElapsedTimer from '../LiveElapsedTimer'
import ProgramConfirmSheet from '../ProgramConfirmSheet'
import BulkPasteProgram from './BulkPasteProgram'
import { formatTime12 } from '../../utils/parseProgramPaste'
import NonCellAttendeesCard from './NonCellAttendeesCard'
import EventLiveShareButton from './EventLiveShareButton'
import EventPublishButton from './EventPublishButton'
import useEventLiveSync from './useEventLiveSync'
import { CalendarDays, CheckCircle2, ClipboardPaste, Clock, Pencil, PartyPopper, Play, RotateCcw, SkipForward, Timer as TimerIcon, ListChecks, Plus, Radio, Sparkles, Trash2, Users, Wallet } from 'lucide-react'

// ── Events tab look: a colour per event (by type word in the name, else a stable pick) ──
const EVENT_ACCENTS = {
  rose: { stripe: 'bg-rose-500', badge: 'bg-gradient-to-br from-rose-500 to-pink-500', soft: 'bg-rose-50 text-rose-700', ring: 'ring-rose-300 border-rose-200 bg-rose-50/60' },
  emerald: { stripe: 'bg-emerald-500', badge: 'bg-gradient-to-br from-emerald-500 to-teal-500', soft: 'bg-emerald-50 text-emerald-700', ring: 'ring-emerald-300 border-emerald-200 bg-emerald-50/60' },
  amber: { stripe: 'bg-amber-500', badge: 'bg-gradient-to-br from-amber-500 to-orange-500', soft: 'bg-amber-50 text-amber-700', ring: 'ring-amber-300 border-amber-200 bg-amber-50/60' },
  violet: { stripe: 'bg-violet-500', badge: 'bg-gradient-to-br from-violet-500 to-indigo-500', soft: 'bg-violet-50 text-violet-700', ring: 'ring-violet-300 border-violet-200 bg-violet-50/60' },
  sky: { stripe: 'bg-sky-500', badge: 'bg-gradient-to-br from-sky-500 to-blue-500', soft: 'bg-sky-50 text-sky-700', ring: 'ring-sky-300 border-sky-200 bg-sky-50/60' },
}
const ACCENT_RULES = [
  [/anniversar|wedding|valentine|love/i, 'rose'],
  [/christmas|carol|harvest|thanks/i, 'emerald'],
  [/easter|good friday|new year|watch ?night|festival|celebrat/i, 'amber'],
  [/conference|camp|retreat|seminar|revival|crusade|convention/i, 'violet'],
  [/youth|kids|children|vbs|sports|outing|picnic/i, 'sky'],
]
function eventAccent(ev) {
  const name = String(ev?.name || '')
  const hit = ACCENT_RULES.find(([re]) => re.test(name))
  if (hit) return EVENT_ACCENTS[hit[1]]
  const keys = Object.keys(EVENT_ACCENTS)
  let h = 0
  for (const ch of String(ev?.id || name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return EVENT_ACCENTS[keys[h % keys.length]]
}

/** The event's day: its set date ('YYYY-MM-DD'), else when it was created. */
function eventDay(ev) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ev?.date || ''))
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return ev?.createdAt instanceof Date ? ev.createdAt : null
}

/** The event nearest to today: the soonest upcoming (today counts), else the latest past one. */
function nearestEventId(events) {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  let best = null
  let bestScore = Infinity
  for (const ev of events || []) {
    const d = eventDay(ev)
    if (!d) continue
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
    const diff = day - today.getTime()
    // Upcoming events always win over past ones; then the closest.
    const score = diff >= 0 ? diff : 1e15 - diff
    if (score < bestScore) { bestScore = score; best = ev.id }
  }
  return best || events?.[0]?.id || null
}

/** Live stage of an event from its programs' recorded start times. */
function eventLiveStatus(ev) {
  const programs = Array.isArray(ev?.programs) ? ev.programs : []
  if (!programs.length) return { key: 'empty', label: 'No programs', detail: 'Add programs to run it live', pill: 'bg-slate-100 text-slate-500' }
  const sorted = [...programs].sort((a, b) => Number(a.programNo ?? 0) - Number(b.programNo ?? 0))
  const started = sorted.filter((p) => p.realtime?.startAtMs != null)
  if (!started.length) return { key: 'ready', label: 'Not started', detail: `${sorted.length} program${sorted.length === 1 ? '' : 's'} ready`, pill: 'bg-indigo-50 text-indigo-600' }
  if (started.length === sorted.length) return { key: 'done', label: 'All run', detail: 'All programs timed', pill: 'bg-emerald-50 text-emerald-700' }
  const now = sorted[sorted.findIndex((p) => p.realtime?.startAtMs == null) - 1]
  return { key: 'live', label: 'Live', detail: `Now: ${now?.programName || 'Program'}`, pill: 'bg-pink-100 text-pink-700' }
}

/** "1h 05m" / "12m 30s" since startMs, ticking every second. */
function ElapsedSince({ startMs }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  const secs = Math.max(0, Math.floor((now - startMs) / 1000))
  const h = Math.floor(secs / 3600)
  const m = Math.floor((secs % 3600) / 60)
  const sec = secs % 60
  return <>{h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m ${String(sec).padStart(2, '0')}s`}</>
}

const firstLine = (text) => String(text || '').split(/\n/).map((l) => l.trim()).find(Boolean) || ''


/**
 * Event-M department's Events + Live Control tabs (moved out of DepartmentHub).
 * Mounted for both tabs so the selected event carries across when switching between them.
 */
export default function EventManagementTabs({ activeTab, department, canEdit, userProfile, onEditProgram }) {
  const [deptEvents, setDeptEvents] = useState([])
  const [eventsLoading, setEventsLoading] = useState(false)
  const [selectedEventId, setSelectedEventId] = useState(null)
  const [eventSubTab, setEventSubTab] = useState('program')
  const [eventForm, setEventForm] = useState({
    name: '',
    budget: '',
    team: '',
    programs: [],
    liveCellAttendance: {},
    liveNonCellAttendees: [],
    programScheduleStartTime: '',
  })
  const [newEventModalOpen, setNewEventModalOpen] = useState(false)
  const [newEventName, setNewEventName] = useState('')

  // Live Control
  const [liveControlTab, setLiveControlTab] = useState('timer')
  const [liveConfirmOpen, setLiveConfirmOpen] = useState(false)
  const [eventProgramModalOpen, setEventProgramModalOpen] = useState(false)
  const [bulkProgramOpen, setBulkProgramOpen] = useState(false)
  const [eventProgramEditingId, setEventProgramEditingId] = useState(null)
  const [eventProgramForm, setEventProgramForm] = useState({
    programNo: '',
    programName: '',
    programBy: '',
    duration: '',
  })

  const [liveCellGroups, setLiveCellGroups] = useState([])
  const [liveCellGroupsLoading, setLiveCellGroupsLoading] = useState(false)
  const [liveExpandedCellId, setLiveExpandedCellId] = useState(null)
  const [liveMembersForCell, setLiveMembersForCell] = useState([])
  const [liveMembersLoading, setLiveMembersLoading] = useState(false)
  const [liveAddNameInput, setLiveAddNameInput] = useState('')

  // Share Live Link: volunteer changes on the event's public link (/live/{id}?token=…)
  // are merged into this event and shown here as they happen.
  const selectedEventFull = deptEvents.find((e) => e.id === selectedEventId) || null
  const { link: liveLink, live: liveShared } = useEventLiveSync(selectedEventId, {
    enabled: !!canEdit,
    getEvent: () => (selectedEventFull ? { ...selectedEventFull, ...eventForm, id: selectedEventId } : null),
    onApply: (merged) => {
      setEventForm((f) => ({ ...f, ...merged }))
      setDeptEvents((prev) => prev.map((ev) => (ev.id === selectedEventId ? { ...ev, ...merged } : ev)))
    },
  })
  const openEditProgram = (p) => {
    setEventProgramEditingId(p.id || null)
    setEventProgramForm({
      programNo: p.programNo ?? '',
      programName: p.programName ?? '',
      programBy: p.programBy ?? '',
      duration: p.duration ?? '',
    })
    setEventProgramModalOpen(true)
  }

  useEffect(() => {
    if ((activeTab !== 'events' && activeTab !== 'liveControl') || !department) return
    setEventsLoading(true)
    getDepartmentEvents(department.name)
      .then((list) => {
        setDeptEvents(list)
        // Default to the event nearest today; keep a choice already made.
        setSelectedEventId((cur) => (cur && list.some((e) => e.id === cur) ? cur : nearestEventId(list)))
      })
      .catch(() => setDeptEvents([]))
      .finally(() => setEventsLoading(false))
  }, [activeTab, department])


  useEffect(() => { setLiveConfirmOpen(false) }, [selectedEventId])

  useEffect(() => {
    const ev = deptEvents.find((e) => e.id === selectedEventId)
    if (ev) {
      setEventForm({
        name: ev.name || '',
        budget: ev.budget || '',
        team: ev.team || '',
        programs: Array.isArray(ev.programs) ? ev.programs : [],
        liveCellAttendance: ev.liveCellAttendance && typeof ev.liveCellAttendance === 'object' ? ev.liveCellAttendance : {},
        liveNonCellAttendees: Array.isArray(ev.liveNonCellAttendees) ? ev.liveNonCellAttendees : [],
        programScheduleStartTime: ev.programScheduleStartTime || '',
      })
    } else {
      setEventForm({
        name: '',
        budget: '',
        team: '',
        programs: [],
        liveCellAttendance: {},
        liveNonCellAttendees: [],
        programScheduleStartTime: '',
      })
    }
  }, [selectedEventId, deptEvents])

  // Live Control – load cell groups for attendance
  useEffect(() => {
    if (activeTab !== 'liveControl' || liveControlTab !== 'attendance' || !department) return
    let alive = true
    setLiveCellGroupsLoading(true)
    getCellGroups('Cell')
      .then((groups) => {
        if (!alive) return
        setLiveCellGroups((groups || []).filter((g) => g.status !== 'inactive'))
      })
      .catch(() => {
        if (!alive) return
        setLiveCellGroups([])
      })
      .finally(() => {
        if (!alive) return
        setLiveCellGroupsLoading(false)
      })
    return () => {
      alive = false
    }
  }, [activeTab, liveControlTab, department])

  // Live Control – load members for the expanded cell tile
  useEffect(() => {
    if (activeTab !== 'liveControl' || liveControlTab !== 'attendance') return
    if (!liveExpandedCellId) {
      setLiveMembersForCell([])
      return
    }
    let alive = true
    setLiveMembersLoading(true)
    getCellGroupMembers(liveExpandedCellId)
      .then((list) => {
        if (!alive) return
        setLiveMembersForCell((list || []).filter((m) => m.status !== 'inactive'))
      })
      .catch(() => {
        if (!alive) return
        setLiveMembersForCell([])
      })
      .finally(() => {
        if (!alive) return
        setLiveMembersLoading(false)
      })
    return () => {
      alive = false
    }
  }, [activeTab, liveControlTab, liveExpandedCellId])

function formatHHmm(dateLike) {
  const d = dateLike instanceof Date ? dateLike : new Date(dateLike)
  if (Number.isNaN(d.getTime())) return ''
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

function addMinutesToHHmm(hhmm, minutes) {
  if (!hhmm) return ''
  const m = Number(minutes) || 0
  const parts = String(hhmm).split(':')
  if (parts.length < 2) return ''
  const hh = Number(parts[0])
  const mm = Number(parts[1])
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return ''
  const total = hh * 60 + mm + m
  const day = 24 * 60
  const normalized = ((total % day) + day) % day
  const outH = Math.floor(normalized / 60)
  const outM = normalized % 60
  return `${String(outH).padStart(2, '0')}:${String(outM).padStart(2, '0')}`
}

/** Normalize time from `<input type="time">`, Firestore, or "HH:mm:ss" → "HH:mm". */
function normalizeTimeToHHmm(input) {
  if (input == null || input === '') return ''
  if (typeof input === 'object' && input?.seconds != null) {
    const d = new Date(input.seconds * 1000)
    if (Number.isNaN(d.getTime())) return ''
    return format(d, 'HH:mm')
  }
  const s = String(input).trim()
  if (!s) return ''
  const m = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?/)
  if (!m) return ''
  const hh = Math.min(23, Math.max(0, Number(m[1])))
  const mm = Math.min(59, Math.max(0, Number(m[2])))
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return ''
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
}

/** Planned segment start from one event-level “Schedule starts at” + prior durations. */
function plannedSegmentStartHHmm(sortedPrograms, anchorHHmm, index) {
  const a = normalizeTimeToHHmm(anchorHHmm)
  if (!a || !sortedPrograms?.length) return ''
  let t = a
  for (let i = 0; i < index; i++) {
    t = addMinutesToHHmm(t, Number(sortedPrograms[i]?.duration) || 0)
  }
  return t
}

function plannedSegmentEndHHmm(sortedPrograms, anchorHHmm, index) {
  const start = plannedSegmentStartHHmm(sortedPrograms, anchorHHmm, index)
  const dur = Number(sortedPrograms[index]?.duration) || 0
  if (!start || !dur) return ''
  return addMinutesToHHmm(start, dur)
}

  return (
    <>
          {activeTab === 'events' && (
            <div className="space-y-4">
              <div className="relative overflow-hidden rounded-2xl border border-indigo-100 bg-gradient-to-r from-indigo-50 via-violet-50 to-pink-50 shadow-sm p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-indigo-500 via-purple-500 to-pink-500" aria-hidden="true" />
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-11 h-11 flex-shrink-0 rounded-xl bg-gradient-to-br from-indigo-600 via-purple-600 to-pink-500 text-white flex items-center justify-center shadow-sm">
                    <CalendarDays size={22} />
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-lg font-bold text-slate-900">Event Management</h2>
                      <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-white/80 border border-indigo-200 text-indigo-700">
                        {deptEvents.length} event{deptEvents.length === 1 ? '' : 's'}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500">Plan programs, budget and team, then run them live.</p>
                  </div>
                </div>
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => {
                      setNewEventName('')
                      setNewEventModalOpen(true)
                    }}
                    className="w-full sm:w-auto justify-center inline-flex items-center gap-1.5 px-4 min-h-[44px] py-2 rounded-xl bg-gradient-to-r from-indigo-600 via-purple-600 to-pink-500 text-white text-sm font-bold shadow-sm hover:opacity-95 active:scale-[0.98] transition"
                  >
                    <Plus size={16} /> Add Event
                  </button>
                )}
              </div>
              {newEventModalOpen && canEdit && (
                <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-3 sm:p-4">
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl w-full max-w-full sm:max-w-md max-h-[90vh] overflow-y-auto p-4 sm:p-6">
                    <h3 className="font-semibold text-slate-900 dark:text-white mb-3">Add event</h3>
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault()
                        const n = newEventName.trim()
                        if (!n || !department) return
                        try {
                          const id = await addDepartmentEvent(
                            department.name,
                            n,
                            userProfile?.email || userProfile?.displayName || 'unknown'
                          )
                          setDeptEvents((prev) => [
                            {
                              id,
                              name: n,
                              budget: '',
                              team: '',
                              programs: [],
                              liveCellAttendance: {},
                              programScheduleStartTime: '',
                              createdAt: new Date(),
                            },
                            ...prev,
                          ])
                          setSelectedEventId(id)
                          setNewEventModalOpen(false)
                          setNewEventName('')
                        } catch {
                          alert('Failed to create event')
                        }
                      }}
                      className="space-y-3"
                    >
                      <input
                        value={newEventName}
                        onChange={(e) => setNewEventName(e.target.value)}
                        className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                        placeholder="Event name"
                        required
                      />
                      <div className="flex gap-2">
                        <button type="submit" className="px-4 min-h-[44px] py-2 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white rounded-xl text-sm font-medium shadow-sm transition-colors">
                          Create
                        </button>
                        <button
                          type="button"
                          onClick={() => setNewEventModalOpen(false)}
                          className="px-4 py-2 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-xl text-sm transition-colors"
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  </div>
                </div>
              )}
              {eventsLoading ? (
                <p className="text-slate-500 px-2">Loading…</p>
              ) : (
                <div className="space-y-4">
                  {/* Dec 2026, user's call: events are picked from a dropdown on top (not a side list), nearest event by default. */}
                  {deptEvents.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-indigo-200 bg-indigo-50/40 p-5 text-center">
                      <CalendarDays size={22} className="mx-auto text-indigo-400" />
                      <p className="mt-2 text-sm font-semibold text-slate-600">No events yet</p>
                      {canEdit && <p className="text-xs text-slate-500">Use + Add Event to create the first one.</p>}
                    </div>
                  ) : (() => {
                    const cur = deptEvents.find((e) => e.id === selectedEventId)
                    const acc = cur ? eventAccent(cur) : null
                    const live = cur ? eventLiveStatus(cur) : null
                    const day = cur ? eventDay(cur) : null
                    const count = cur?.programs?.length || 0
                    return (
                      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-3 sm:p-4 flex flex-col sm:flex-row sm:items-center gap-3">
                        <label className="flex-1 min-w-0 flex flex-col gap-1">
                          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Event</span>
                          <select
                            value={selectedEventId || ''}
                            onChange={(e) => setSelectedEventId(e.target.value || null)}
                            className="w-full sm:max-w-md min-w-0 min-h-[44px] px-3 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                          >
                            {!selectedEventId && <option value="" disabled>Choose an event…</option>}
                            {deptEvents.map((ev) => {
                              const d = eventDay(ev)
                              return (
                                <option key={ev.id} value={ev.id}>
                                  {ev.name || 'Untitled'}{d ? ` · ${format(d, 'd MMM yyyy')}` : ''}
                                </option>
                              )
                            })}
                          </select>
                        </label>
                        {cur && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {day && (
                              <span className={`text-[11px] font-semibold px-2.5 py-1 rounded-full ${acc.soft}`}>{format(day, 'd MMM yyyy')}</span>
                            )}
                            <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-slate-100 text-slate-600">
                              {count} program{count === 1 ? '' : 's'}
                            </span>
                            <span className={`inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1 rounded-full ${live.pill}`}>
                              {live.key === 'live' && <span className="w-1.5 h-1.5 rounded-full bg-pink-500 animate-pulse" aria-hidden="true" />}
                              {live.label}
                            </span>
                          </div>
                        )}
                      </div>
                    )
                  })()}
                  <div className="w-full min-w-0 bg-white rounded-2xl border border-slate-200 shadow-sm p-3 sm:p-6">
                    {!selectedEventId ? (
                      <div className="space-y-4">
                        <div className="rounded-2xl bg-gradient-to-br from-indigo-50 via-violet-50 to-pink-50 border border-indigo-100 p-6 text-center">
                          <span className="mx-auto w-12 h-12 rounded-2xl bg-gradient-to-br from-indigo-600 via-purple-600 to-pink-500 text-white flex items-center justify-center shadow-sm">
                            <Sparkles size={22} />
                          </span>
                          <p className="mt-3 text-base font-bold text-slate-800">Select an event or add one</p>
                          <p className="text-sm text-slate-500">Pick an event on the left to see its schedule, budget, programs and live status.</p>
                        </div>
                        <div className="grid grid-cols-2 xl:grid-cols-4 gap-3">
                          {[
                            { icon: Clock, label: 'Schedule', text: 'Start time & date', cls: 'bg-sky-50 border-sky-100 text-sky-700' },
                            { icon: Wallet, label: 'Budget', text: 'Plan & expenses', cls: 'bg-emerald-50 border-emerald-100 text-emerald-700' },
                            { icon: ListChecks, label: 'Programs', text: 'Running order', cls: 'bg-amber-50 border-amber-100 text-amber-700' },
                            { icon: Radio, label: 'Live stage', text: 'Timer & attendance', cls: 'bg-purple-50 border-purple-100 text-purple-700' },
                          ].map(({ icon, label, text, cls }) => { const Icon = icon; return (
                            <div key={label} className={`rounded-xl border p-3 opacity-70 ${cls}`}>
                              <Icon size={16} />
                              <p className="mt-1.5 text-xs font-bold">{label}</p>
                              <p className="text-[11px] text-slate-500">{text}</p>
                            </div>
                          ) })}
                        </div>
                      </div>
                    ) : (
                      <>
                        {(() => {
                          const ev = deptEvents.find((e) => e.id === selectedEventId) || {}
                          const acc = eventAccent(ev)
                          const live = eventLiveStatus({ programs: eventForm.programs })
                          const totalMins = eventForm.programs.reduce((s, p) => s + (Number(p.duration) || 0), 0)
                          const start = normalizeTimeToHHmm(eventForm.programScheduleStartTime)
                          const budgetLine = firstLine(eventForm.budget)
                          const teamLine = firstLine(eventForm.team)
                          const cards = [
                            {
                              key: 'schedule', icon: Clock, label: 'Date & schedule', tab: 'program',
                              cls: 'from-sky-50 to-blue-50 border-sky-200', iconCls: 'bg-sky-500', labelCls: 'text-sky-700',
                              value: start ? `Starts ${start}` : 'Start time —',
                              sub: ev.createdAt ? `Created ${format(ev.createdAt, 'd MMM yyyy')}` : '',
                            },
                            {
                              key: 'budget', icon: Wallet, label: 'Budget', tab: 'budget',
                              cls: 'from-emerald-50 to-teal-50 border-emerald-200', iconCls: 'bg-emerald-500', labelCls: 'text-emerald-700',
                              value: budgetLine || 'Not planned',
                              sub: teamLine ? `Team: ${teamLine}` : 'Team not set',
                            },
                            {
                              key: 'programs', icon: ListChecks, label: 'Programs', tab: 'program',
                              cls: 'from-amber-50 to-orange-50 border-amber-200', iconCls: 'bg-amber-500', labelCls: 'text-amber-700',
                              value: `${eventForm.programs.length} program${eventForm.programs.length === 1 ? '' : 's'}`,
                              sub: totalMins ? `${totalMins} min planned` : 'No durations yet',
                            },
                            {
                              key: 'live', icon: Radio, label: 'Live stage', tab: null,
                              cls: 'from-purple-50 to-pink-50 border-purple-200', iconCls: 'bg-gradient-to-br from-purple-500 to-pink-500', labelCls: 'text-purple-700',
                              value: live.label, sub: live.detail,
                            },
                          ]
                          return (
                            <div className="mb-5 space-y-4">
                              <div className="flex items-center gap-3 min-w-0">
                                <span className={`w-10 h-10 flex-shrink-0 rounded-xl text-white flex items-center justify-center shadow-sm ${acc.badge}`}>
                                  <Sparkles size={18} />
                                </span>
                                <div className="min-w-0">
                                  <h3 className="text-lg font-bold text-slate-900 truncate">{ev.name || eventForm.name || 'Untitled'}</h3>
                                  <span className={`inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full ${live.pill}`}>
                                    {live.key === 'live' && <span className="w-1.5 h-1.5 rounded-full bg-pink-500 animate-pulse" aria-hidden="true" />}
                                    {live.label}
                                  </span>
                                </div>
                              </div>
                              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
                                {cards.map(({ key, icon, label, tab, cls, iconCls, labelCls, value, sub }) => {
                                  const Icon = icon
                                  const body = (
                                    <>
                                      <div className="flex items-center gap-2">
                                        <span className={`w-7 h-7 rounded-lg text-white flex items-center justify-center ${iconCls}`}><Icon size={14} /></span>
                                        <span className={`text-[11px] font-bold uppercase tracking-wide ${labelCls}`}>{label}</span>
                                      </div>
                                      <p className="mt-2.5 text-sm font-bold leading-snug text-slate-900 break-words line-clamp-2" title={value}>{value}</p>
                                      {sub && <p className="mt-0.5 text-xs leading-snug text-slate-500 break-words line-clamp-2" title={sub}>{sub}</p>}
                                    </>
                                  )
                                  const base = `block w-full h-full min-w-0 text-left rounded-xl border bg-gradient-to-br p-4 ${cls}`
                                  return tab ? (
                                    <button key={key} type="button" onClick={() => setEventSubTab(tab)} className={`${base} transition-all hover:-translate-y-0.5 hover:shadow-md`}>{body}</button>
                                  ) : (
                                    <div key={key} className={base}>{body}</div>
                                  )
                                })}
                              </div>
                            </div>
                          )
                        })()}
                        {canEdit && selectedEventFull && (() => {
                          // Publish Event + Enable Christmas App Theme: a published event with the
                          // theme on (default on when its name says Christmas) turns on snow + Santa
                          // for every signed-in user until its date passes.
                          const ev = selectedEventFull
                          const themeOn = eventChristmasThemeOn(ev)
                          const live = ev.isPublished && themeOn && (!ev.date || ev.date >= format(new Date(), 'yyyy-MM-dd'))
                          const save = async (patch) => {
                            const next = { ...ev, ...patch }
                            setDeptEvents((prev) => prev.map((e) => (e.id === ev.id ? next : e)))
                            try {
                              await updateDepartmentEvent(ev.id, patch)
                              await syncChristmasAppTheme(next, userProfile?.displayName || userProfile?.name || '')
                            } catch {
                              setDeptEvents((prev) => prev.map((e) => (e.id === ev.id ? ev : e)))
                              alert('Could not save. Please try again.')
                            }
                          }
                          const Switch = ({ on, label, hint, onClick, tone }) => (
                            <button type="button" role="switch" aria-checked={on} onClick={onClick}
                              className={`flex items-center justify-between gap-3 min-h-[52px] px-3 py-2 rounded-xl border text-left transition ${on ? tone : 'border-slate-200 bg-white hover:bg-slate-50'}`}>
                              <span className="min-w-0">
                                <span className="block text-sm font-semibold text-slate-800">{label}</span>
                                <span className="block text-xs text-slate-500">{hint}</span>
                              </span>
                              <span aria-hidden="true" className={`relative w-11 h-6 flex-shrink-0 rounded-full transition ${on ? 'bg-emerald-600' : 'bg-slate-300'}`}>
                                <span className={`absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all ${on ? 'left-[22px]' : 'left-0.5'}`} />
                              </span>
                            </button>
                          )
                          return (
                            <div className="mb-4 space-y-2">
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <Switch on={ev.isPublished} label="Publish Event" tone="border-emerald-200 bg-emerald-50/60"
                                  hint={ev.isPublished ? `Published${ev.publishedBy ? ` by ${ev.publishedBy}` : ''}${ev.publishedAt instanceof Date ? ` on ${format(ev.publishedAt, 'dd/MM/yyyy')}` : ''} · every department sees the program` : 'Draft: not published yet'}
                                  onClick={() => (!ev.isPublished || window.confirm('Unpublish this event? Other departments stop seeing its program until it is published again.')) && save({ isPublished: !ev.isPublished, publishedBy: userProfile?.displayName || userProfile?.name || '', ...(!ev.isPublished ? { publishedAt: new Date() } : {}) })} />
                                <Switch on={themeOn} label="🎄 Enable Christmas App Theme" tone="border-red-200 bg-red-50/60"
                                  hint="Snow, Santa and festive colours for everyone while published"
                                  onClick={() => save({ christmasTheme: !themeOn })} />
                              </div>
                              {live ? (
                                <p className="text-xs font-semibold text-red-700 bg-gradient-to-r from-red-50 via-amber-50 to-emerald-50 border border-red-100 rounded-lg px-3 py-2">
                                  🎅 Christmas theme is on across the app for every user until 25/12/{(ev.date || format(new Date(), 'yyyy')).slice(0, 4)}.
                                </p>
                              ) : themeOn && !ev.isPublished ? (
                                <p className="text-xs text-slate-500 px-1">Publish the event to turn the Christmas theme on for everyone.</p>
                              ) : null}
                            </div>
                          )
                        })()}
                        <div className="flex items-center gap-2 overflow-x-auto scrollbar-hide whitespace-nowrap border-b border-slate-200 pb-3 mb-4">
                          {[
                            { k: 'program', icon: ListChecks, on: 'bg-amber-500 text-white shadow-sm', off: 'bg-amber-50 text-amber-700 hover:bg-amber-100' },
                            { k: 'budget', icon: Wallet, on: 'bg-emerald-600 text-white shadow-sm', off: 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100' },
                            { k: 'team', icon: Users, on: 'bg-sky-600 text-white shadow-sm', off: 'bg-sky-50 text-sky-700 hover:bg-sky-100' },
                          ].map(({ k, icon, on, off }) => { const Icon = icon; return (
                            <button
                              key={k}
                              type="button"
                              onClick={() => setEventSubTab(k)}
                              className={`flex-shrink-0 inline-flex items-center gap-1.5 px-3.5 min-h-[44px] rounded-lg text-sm font-semibold capitalize transition-colors ${
                                eventSubTab === k ? on : off
                              }`}
                            >
                              <Icon size={14} /> {k}
                            </button>
                          ) })}
                          {canEdit && (
                            <button
                              type="button"
                              onClick={async () => {
                                if (!window.confirm('Delete this event?')) return
                                try {
                                  await deleteDepartmentEvent(selectedEventId)
                                  const rest = deptEvents.filter((e) => e.id !== selectedEventId)
                                  setDeptEvents(rest)
                                  setSelectedEventId(nearestEventId(rest))
                                } catch {
                                  alert('Failed to delete')
                                }
                              }}
                              className="ml-auto flex-shrink-0 inline-flex items-center gap-1 px-2.5 min-h-[44px] rounded-lg text-red-600 text-sm font-medium hover:bg-red-50"
                            >
                              <Trash2 size={14} /> Delete event
                            </button>
                          )}
                        </div>
                        {eventSubTab === 'program' && (
                          <div className="space-y-4">
                            <div className="flex flex-wrap items-center justify-between gap-3">
                              <h3 className="text-sm font-semibold text-slate-800">Program</h3>
                              {canEdit && (
                                <div className="flex flex-wrap gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setBulkProgramOpen(true)}
                                    className="inline-flex items-center gap-1.5 px-4 min-h-[44px] py-2 rounded-lg border border-indigo-200 bg-white text-indigo-700 text-sm font-medium hover:bg-indigo-50 transition-colors"
                                  >
                                    <ClipboardPaste size={15} aria-hidden /> Bulk Paste Program
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEventProgramForm({ programNo: '', programName: '', programBy: '', duration: '' })
                                      setEventProgramEditingId(null)
                                      setEventProgramModalOpen(true)
                                    }}
                                    className="px-4 min-h-[44px] py-2 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 active:bg-indigo-800 transition-colors"
                                  >
                                    Add Program
                                  </button>
                                </div>
                              )}
                            </div>

                            <div className="bg-sky-50/60 border border-sky-100 rounded-xl p-4 space-y-3">
                              <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3">
                                <label htmlFor="event-schedule-start" className="text-sm font-semibold text-slate-700">
                                  Schedule starts at <span className="font-normal text-slate-500">(set once for this event)</span>
                                </label>
                                <input
                                  id="event-schedule-start"
                                  type="time"
                                  disabled={!canEdit}
                                  value={normalizeTimeToHHmm(eventForm.programScheduleStartTime)}
                                  onChange={async (e) => {
                                    const v = e.target.value
                                    setEventForm((f) => ({ ...f, programScheduleStartTime: v }))
                                    if (!selectedEventId || !canEdit) return
                                    try {
                                      await updateDepartmentEvent(selectedEventId, { programScheduleStartTime: v })
                                      setDeptEvents((prev) =>
                                        prev.map((ev) =>
                                          ev.id === selectedEventId ? { ...ev, programScheduleStartTime: v } : ev
                                        )
                                      )
                                    } catch {
                                      alert('Failed to save schedule start time')
                                    }
                                  }}
                                  className="w-full sm:w-40 min-h-[44px] px-3 py-2 border border-slate-300 bg-white rounded-lg text-sm disabled:bg-slate-100"
                                />
                              </div>
                              <p className="text-xs leading-relaxed text-slate-500 border-t border-sky-100 pt-3">
                                Each program’s start and end are worked out from this time plus the durations, in program-number order — so Add Program only asks for a duration.
                              </p>
                            </div>

                            {eventForm.programs.length === 0 ? (
                              <p className="text-sm text-slate-500">No programs yet. Add your first program to enable Live Control timer.</p>
                            ) : (<>
                              <ul className="sm:hidden space-y-2">
                                {(() => {
                                  const sorted = [...eventForm.programs].sort(
                                    (a, b) => Number(a.programNo ?? 0) - Number(b.programNo ?? 0)
                                  )
                                  const anchor = eventForm.programScheduleStartTime
                                  return sorted.map((p, index) => {
                                    const st = plannedSegmentStartHHmm(sorted, anchor, index)
                                    const en = plannedSegmentEndHHmm(sorted, anchor, index)
                                    const rt = p.realtime || {}
                                    return (
                                      <li key={p.id || `${p.programNo}-${p.programName}`}
                                        {...(canEdit ? { role: 'button', tabIndex: 0, 'aria-label': `Edit program ${p.programName || ''}`.trim(), onClick: () => openEditProgram(p), onKeyDown: (e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openEditProgram(p) } } } : {})}
                                        className={`rounded-xl border border-slate-200 bg-white p-3${canEdit ? ' cursor-pointer hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400' : ''}`}>
                                        <div className="flex items-start gap-3">
                                          <span className="w-8 h-8 flex-shrink-0 rounded-lg bg-amber-100 text-amber-700 text-xs font-black flex items-center justify-center">{p.programNo ?? '—'}</span>
                                          <div className="min-w-0 flex-1">
                                            <p className="text-sm font-bold text-slate-900 break-words">{p.programName || '—'}</p>
                                            <p className="text-xs text-slate-500 break-words">{p.programBy || '—'}</p>
                                          </div>
                                          {canEdit && (
                                            <button type="button" aria-label="Edit program" title="Edit"
                                              onClick={(e) => { e.stopPropagation(); openEditProgram(p) }}
                                              onKeyDown={(e) => e.stopPropagation()}
                                              className="flex-shrink-0 w-10 h-10 inline-flex items-center justify-center rounded-lg text-indigo-600 hover:bg-indigo-50">
                                              <Pencil size={16} />
                                            </button>
                                          )}
                                        </div>
                                        <div className="mt-2 flex flex-wrap gap-1.5 text-[11px] font-semibold">
                                          <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600">{p.duration ?? '—'} min</span>
                                          {(st || en) && <span className="px-2 py-0.5 rounded-full bg-sky-50 text-sky-700">Planned {formatTime12(st) || '—'} – {formatTime12(en) || '—'}</span>}
                                          {(rt.time || rt.durationMinutes != null) && (
                                            <span className="px-2 py-0.5 rounded-full bg-purple-50 text-purple-700">
                                              Live {rt.time || '—'}{rt.durationMinutes != null ? ` · ${rt.durationMinutes} min` : ''}
                                            </span>
                                          )}
                                        </div>
                                      </li>
                                    )
                                  })
                                })()}
                              </ul>
                              <div className="hidden sm:block overflow-x-auto rounded-xl border border-slate-200">
                                        <table className="w-full text-sm">
                                  <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                                    <tr>
                                      <th className="text-left px-4 py-3 font-semibold w-12">#</th>
                                      <th className="text-left px-4 py-3 font-semibold min-w-[14rem]">Program</th>
                                      <th className="text-left px-4 py-3 font-semibold">By</th>
                                      <th className="text-left px-4 py-3 font-semibold whitespace-nowrap">Duration</th>
                                      <th className="text-left px-4 py-3 font-semibold" title="Planned start (auto)">Start</th>
                                      <th className="text-left px-4 py-3 font-semibold" title="Planned end (auto)">End</th>
                                      {canEdit && <th className="w-12 px-2 py-3"><span className="sr-only">Edit</span></th>}
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100">
                                    {(() => {
                                      const sorted = [...eventForm.programs].sort(
                                        (a, b) => Number(a.programNo ?? 0) - Number(b.programNo ?? 0)
                                      )
                                      const anchor = eventForm.programScheduleStartTime
                                      return sorted.map((p, index) => (
                                        <tr key={p.id || `${p.programNo}-${p.programName}`}
                                          {...(canEdit ? { tabIndex: 0, onClick: () => openEditProgram(p), onKeyDown: (e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openEditProgram(p) } } } : {})}
                                          className={`align-top hover:bg-slate-50${canEdit ? ' cursor-pointer focus-visible:outline-none focus-visible:bg-indigo-50/60' : ''}`}>
                                          <td className="px-4 py-3 font-bold text-slate-500 tabular-nums">{p.programNo ?? '—'}</td>
                                          <td className="px-4 py-3 text-slate-900 font-semibold break-words">
                                            {p.programName || '—'}
                                            {p.realtime?.time && (
                                              <span className="block mt-0.5 text-xs font-semibold text-purple-700 tabular-nums">
                                                Ran {p.realtime.time}{p.realtime?.durationMinutes != null ? ` · ${p.realtime.durationMinutes} min` : ''}
                                              </span>
                                            )}
                                          </td>
                                          <td className="px-4 py-3 text-slate-600 break-words">{p.programBy || '—'}</td>
                                          <td className="px-4 py-3 text-slate-600 whitespace-nowrap tabular-nums">{p.duration != null && p.duration !== '' ? `${p.duration} min` : '—'}</td>
                                          <td className="px-4 py-3 text-slate-700 whitespace-nowrap tabular-nums">
                                            {formatTime12(plannedSegmentStartHHmm(sorted, anchor, index)) || '—'}
                                          </td>
                                          <td className="px-4 py-3 text-slate-700 whitespace-nowrap tabular-nums">
                                            {formatTime12(plannedSegmentEndHHmm(sorted, anchor, index)) || '—'}
                                          </td>
                                          {canEdit && (
                                            <td className="px-2 py-2 text-right">
                                              <button
                                                type="button"
                                                aria-label="Edit program"
                                                title="Edit"
                                                onClick={(e) => { e.stopPropagation(); openEditProgram(p) }}
                                                onKeyDown={(e) => e.stopPropagation()}
                                                className="w-9 h-9 inline-flex items-center justify-center rounded-lg text-indigo-600 hover:bg-indigo-50"
                                              >
                                                <Pencil size={16} />
                                              </button>
                                            </td>
                                          )}
                                        </tr>
                                      ))
                                    })()}
                                  </tbody>
                                </table>
                              </div>
                            </>)}

                            {bulkProgramOpen && canEdit && (
                              <BulkPasteProgram
                                existingPrograms={eventForm.programs || []}
                                scheduleStart={normalizeTimeToHHmm(eventForm.programScheduleStartTime)}
                                onClose={() => setBulkProgramOpen(false)}
                                onSave={async (programs) => {
                                  await updateDepartmentEvent(selectedEventId, { programs })
                                  setEventForm((f) => ({ ...f, programs }))
                                  setDeptEvents((prev) => prev.map((ev) => (ev.id === selectedEventId ? { ...ev, programs } : ev)))
                                  setBulkProgramOpen(false)
                                }}
                              />
                            )}

                            {eventProgramModalOpen && canEdit && (
                              <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-3 sm:p-4">
                                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl w-full max-w-full sm:max-w-md max-h-[90vh] overflow-y-auto p-4 sm:p-6">
                                  <h3 className="font-semibold text-slate-900 dark:text-white mb-3">
                                    {eventProgramEditingId ? 'Edit Program' : 'Add Program'}
                                  </h3>
                                  <form
                                    onSubmit={async (e) => {
                                      e.preventDefault()
                                      const programNo = Number(eventProgramForm.programNo)
                                      const programName = String(eventProgramForm.programName || '').trim()
                                      const programBy = String(eventProgramForm.programBy || '').trim()
                                      const duration = Number(eventProgramForm.duration)
                                      if (!programNo || !programName || !programBy || !duration) return
                                      try {
                                        const programsNext = (eventForm.programs || []).slice().sort((a, b) => Number(a.programNo ?? 0) - Number(b.programNo ?? 0))

                                        if (eventProgramEditingId) {
                                          for (let i = 0; i < programsNext.length; i++) {
                                            const p = programsNext[i]
                                            if ((p.id || null) !== eventProgramEditingId) continue
                                            const { time: _legacyTime, ...rest } = p
                                            programsNext[i] = {
                                              ...rest,
                                              programNo,
                                              programName,
                                              programBy,
                                              duration,
                                              realtime: p.realtime ?? { durationMinutes: null, time: null, startAtMs: null },
                                            }
                                          }
                                        } else {
                                          const nextId =
                                            typeof crypto !== 'undefined' && crypto.randomUUID
                                              ? crypto.randomUUID()
                                              : `${Date.now()}-${Math.random().toString(36).slice(2)}`
                                          programsNext.push({
                                            id: nextId,
                                            programNo,
                                            programName,
                                            programBy,
                                            duration,
                                            realtime: { durationMinutes: null, time: null, startAtMs: null },
                                          })
                                        }

                                        const sorted = programsNext.sort((a, b) => Number(a.programNo ?? 0) - Number(b.programNo ?? 0))
                                        await updateDepartmentEvent(selectedEventId, { programs: sorted })
                                        setEventForm((f) => ({ ...f, programs: sorted }))
                                        setDeptEvents((prev) =>
                                          prev.map((ev) => (ev.id === selectedEventId ? { ...ev, programs: sorted } : ev))
                                        )
                                        setEventProgramEditingId(null)
                                        setEventProgramModalOpen(false)
                                      } catch {
                                        alert(eventProgramEditingId ? 'Failed to update program' : 'Failed to add program')
                                      }
                                    }}
                                    className="space-y-3"
                                  >
                                    <div>
                                      <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">Program No *</label>
                                      <input
                                        type="number"
                                        value={eventProgramForm.programNo}
                                        onChange={(e) => setEventProgramForm((f) => ({ ...f, programNo: e.target.value }))}
                                        className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                                        required
                                      />
                                    </div>
                                    <div>
                                      <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">Program Name *</label>
                                      <input
                                        type="text"
                                        value={eventProgramForm.programName}
                                        onChange={(e) => setEventProgramForm((f) => ({ ...f, programName: e.target.value }))}
                                        className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                                        required
                                      />
                                    </div>
                                    <div>
                                      <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">Program By *</label>
                                      <input
                                        type="text"
                                        value={eventProgramForm.programBy}
                                        onChange={(e) => setEventProgramForm((f) => ({ ...f, programBy: e.target.value }))}
                                        className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                                        required
                                      />
                                    </div>
                                    <div>
                                      <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">Duration (mins) *</label>
                                      <input
                                        type="number"
                                        value={eventProgramForm.duration}
                                        onChange={(e) => setEventProgramForm((f) => ({ ...f, duration: e.target.value }))}
                                        className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
                                        required
                                        min="1"
                                      />
                                    </div>
                                    <p className="text-xs text-slate-500 dark:text-slate-400">
                                      Set the event <strong>Schedule starts at</strong> once above the table. Planned start/end columns update automatically from that time + each program’s duration in order.
                                    </p>

                                    <div className="flex gap-2 pt-2">
                                      <button type="submit" className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium shadow-sm transition-colors">
                                        Add
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setEventProgramModalOpen(false)}
                                        className="px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-sm transition-colors"
                                      >
                                        Cancel
                                      </button>
                                    </div>
                                  </form>
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                        {eventSubTab === 'budget' && (
                          <div>
                            <label className="block text-sm font-medium text-slate-700 mb-2">Budget</label>
                            <textarea
                              value={eventForm.budget}
                              disabled={!canEdit}
                              onChange={(e) => setEventForm((f) => ({ ...f, budget: e.target.value }))}
                              rows={10}
                              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm disabled:bg-slate-50"
                            />
                          </div>
                        )}
                        {eventSubTab === 'team' && (
                          <div>
                            <label className="block text-sm font-medium text-slate-700 mb-2">Team</label>
                            <textarea
                              value={eventForm.team}
                              disabled={!canEdit}
                              onChange={(e) => setEventForm((f) => ({ ...f, team: e.target.value }))}
                              rows={10}
                              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm disabled:bg-slate-50"
                            />
                          </div>
                        )}
                        {canEdit && (
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await updateDepartmentEvent(selectedEventId, {
                                  name: eventForm.name,
                                  budget: eventForm.budget,
                                  team: eventForm.team,
                                  programs: eventForm.programs,
                                  liveCellAttendance: eventForm.liveCellAttendance,
                                  programScheduleStartTime: eventForm.programScheduleStartTime,
                                })
                                setDeptEvents((prev) =>
                                  prev.map((e) => (e.id === selectedEventId ? { ...e, ...eventForm } : e))
                                )
                              } catch {
                                alert('Failed to save')
                              }
                            }}
                            className="mt-4 px-4 min-h-[44px] py-2 bg-indigo-600 text-white rounded-lg text-sm font-medium hover:bg-indigo-700 active:bg-indigo-800 transition-colors"
                          >
                            Save
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'liveControl' && (
            <div className="space-y-4">
              {(() => {
                const live = eventLiveStatus({ programs: eventForm.programs })
                const sorted = [...(eventForm.programs || [])].sort((a, b) => Number(a.programNo ?? 0) - Number(b.programNo ?? 0))
                const started = sorted.filter((p) => p.realtime?.startAtMs != null)
                const completed = live.key === 'done' ? sorted.length : Math.max(0, started.length - 1)
                const firstStart = started[0]?.realtime?.startAtMs
                const lastStarted = started[started.length - 1]
                // Cell selections + Visitors / Non-Cell Attendees (NonCellAttendeesCard).
                const attendance = Object.values(eventForm.liveCellAttendance || {}).reduce((n, v) => n + (Array.isArray(v) ? v.length : 0), 0)
                  + (eventForm.liveNonCellAttendees || []).length
                const stats = [
                  { label: 'Completed programs', value: sorted.length ? `${completed} / ${sorted.length}` : '—' },
                  {
                    label: live.key === 'done' ? 'First → last start' : 'Total elapsed',
                    value: live.key === 'live' && firstStart ? <ElapsedSince startMs={firstStart} />
                      : live.key === 'done' ? `${started[0]?.realtime?.time || '—'} → ${lastStarted?.realtime?.time || '—'}` : '—',
                  },
                  { label: 'Live attendance', value: attendance },
                ]
                return (
                  <section className="relative overflow-hidden rounded-2xl bg-gradient-to-r from-indigo-600 via-purple-600 to-pink-500 text-white shadow-md p-4 sm:p-6">
                    <div className="pointer-events-none absolute -top-16 -right-12 w-56 h-56 rounded-full bg-white/10 blur-2xl" aria-hidden="true" />
                    <div className="relative flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="w-11 h-11 flex-shrink-0 rounded-xl bg-white/15 border border-white/25 flex items-center justify-center">
                          <Radio size={22} />
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h2 className="text-lg sm:text-xl font-black tracking-tight">Live Control</h2>
                            {selectedEventId && (
                              <span className={`inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-full ${
                                live.key === 'live' ? 'bg-white text-pink-600' : 'bg-white/15 text-white'
                              }`}>
                                <span className={`w-2 h-2 rounded-full ${live.key === 'live' ? 'bg-pink-500 animate-pulse' : live.key === 'done' ? 'bg-emerald-300' : 'bg-white/60'}`} aria-hidden="true" />
                                {live.key === 'live' ? 'Live now' : live.label}
                              </span>
                            )}
                          </div>
                          <p className="text-xs sm:text-sm text-white/80">Stage timer and attendance for the selected event.</p>
                        </div>
                      </div>
                      <div className="w-full lg:w-auto flex flex-col sm:flex-row sm:items-end gap-2">
                      {canEdit && selectedEventFull && (
                        <EventLiveShareButton
                          event={{ ...selectedEventFull, ...eventForm, id: selectedEventId }}
                          link={liveLink}
                          live={liveShared}
                          userProfile={userProfile}
                          className="bg-white text-indigo-700 hover:bg-indigo-50 shadow-sm"
                        />
                      )}
                      {/* Publish Event: every department sees this program live (PublishedEventsBanner). */}
                      {canEdit && selectedEventFull && (
                        <EventPublishButton tone="dark" event={selectedEventFull}
                          by={userProfile?.displayName || userProfile?.name || ''}
                          onChange={(patch) => setDeptEvents((prev) => prev.map((e) => (e.id === selectedEventId ? { ...e, ...patch } : e)))} />
                      )}
                      <label className="w-full lg:w-auto flex flex-col gap-1">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-white/75">Event</span>
                        <select
                          value={selectedEventId || ''}
                          onChange={(e) => setSelectedEventId(e.target.value || null)}
                          className="w-full lg:w-64 min-w-0 min-h-[44px] px-4 rounded-full border border-white/30 bg-white/15 text-white text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-white/60 [&>option]:text-slate-900"
                          disabled={eventsLoading || deptEvents.length === 0}
                        >
                          <option value="" disabled>
                            Choose an event…
                          </option>
                          {deptEvents.map((ev) => (
                            <option key={ev.id} value={ev.id}>
                              {ev.name || 'Untitled'}
                            </option>
                          ))}
                        </select>
                      </label>
                      </div>
                    </div>
                    {selectedEventId && (
                      <div className="relative mt-4 grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                        {stats.map((st) => (
                          <div key={st.label} className="rounded-xl bg-white/15 border border-white/20 px-4 py-3 backdrop-blur-sm">
                            <p className="text-[11px] font-bold uppercase tracking-wider text-white/75">{st.label}</p>
                            <p className="mt-0.5 text-xl font-black tabular-nums">{st.value}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                )
              })()}

              <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-3 sm:p-5">
                <div className="flex gap-2 overflow-x-auto scrollbar-hide whitespace-nowrap pb-4 mb-4 border-b border-slate-100">
                  {[
                    { k: 'timer', label: 'Timer', icon: TimerIcon, on: 'bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-md', off: 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100' },
                    { k: 'attendance', label: 'Attendance', icon: Users, on: 'bg-gradient-to-r from-emerald-500 to-teal-500 text-white shadow-md', off: 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100' },
                  ].map(({ k, label, icon, on, off }) => { const Icon = icon; return (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setLiveControlTab(k)}
                      className={`flex-shrink-0 inline-flex items-center gap-2 min-h-[44px] px-5 rounded-full text-sm font-bold transition-all ${liveControlTab === k ? on : off}`}
                    >
                      <Icon size={16} /> {label}
                    </button>
                  ) })}
                </div>

                {!selectedEventId ? (
                  <div className="rounded-2xl border border-dashed border-indigo-200 bg-indigo-50/40 p-8 text-center">
                    <Radio size={26} className="mx-auto text-indigo-400" />
                    <p className="mt-2 text-sm font-semibold text-slate-600">Choose an event above to start the stage console.</p>
                  </div>
                ) : (
                  <>
                    {liveControlTab === 'timer' && (
                      <div className="space-y-4">
                        {eventForm.programs.length === 0 ? (
                          <p className="text-sm text-slate-500">No programs found for this event. Add programs in New Event → Program.</p>
                        ) : (
                          <div className="space-y-6">
                            {(() => {
                              const programsSorted = [...(eventForm.programs || [])].sort(
                                (a, b) => Number(a.programNo ?? 0) - Number(b.programNo ?? 0)
                              )
                              const anchor = eventForm.programScheduleStartTime
                              const nextIdx = programsSorted.findIndex((p) => p.realtime?.startAtMs == null)
                              const nextProgram = nextIdx >= 0 ? programsSorted[nextIdx] : null

                              const recordStartAtIndex = async (idx) => {
                                if (!canEdit || idx < 0) return
                                const nowMs = Date.now()
                                const timeStr = formatHHmm(new Date(nowMs))
                                const prevStartMs =
                                  idx > 0 ? programsSorted[idx - 1]?.realtime?.startAtMs ?? null : null
                                const prevDurationMinutes =
                                  prevStartMs == null ? null : Math.max(0, Math.round((nowMs - prevStartMs) / 60000))

                                const programsNext = programsSorted.map((x, i) => {
                                  if (i === idx) {
                                    return {
                                      ...x,
                                      realtime: {
                                        ...(x.realtime || {}),
                                        startAtMs: nowMs,
                                        time: timeStr,
                                        durationMinutes: x.realtime?.durationMinutes ?? null,
                                      },
                                    }
                                  }
                                  if (i === idx - 1 && prevDurationMinutes != null) {
                                    const alreadyHasDuration = x.realtime?.durationMinutes != null
                                    if (alreadyHasDuration) return x
                                    return {
                                      ...x,
                                      realtime: {
                                        ...(x.realtime || {}),
                                        durationMinutes: prevDurationMinutes,
                                      },
                                    }
                                  }
                                  return x
                                })
                                try {
                                  await updateDepartmentEvent(selectedEventId, { programs: programsNext })
                                  setEventForm((f) => ({ ...f, programs: programsNext }))
                                  setDeptEvents((prev) =>
                                    prev.map((ev) => (ev.id === selectedEventId ? { ...ev, programs: programsNext } : ev))
                                  )
                                } catch {
                                  alert('Failed to record start time')
                                }
                              }

                              // Undo the latest START (pressed by mistake): clear its time, and the
                              // previous program's duration that START worked out.
                              const lastIdx = (nextIdx < 0 ? programsSorted.length : nextIdx) - 1
                              const undoLastStart = async () => {
                                if (!canEdit || lastIdx < 0) return
                                const p = programsSorted[lastIdx]
                                if (!window.confirm(`Undo the start recorded for "${p.programName || 'this program'}" at ${p.realtime?.time || '—'}?`)) return
                                const programsNext = programsSorted.map((x, i) => {
                                  if (i === lastIdx) return { ...x, realtime: { durationMinutes: null, time: null, startAtMs: null } }
                                  if (i === lastIdx - 1) return { ...x, realtime: { ...(x.realtime || {}), durationMinutes: null } }
                                  return x
                                })
                                try {
                                  await updateDepartmentEvent(selectedEventId, { programs: programsNext })
                                  setEventForm((f) => ({ ...f, programs: programsNext }))
                                  setDeptEvents((prev) =>
                                    prev.map((ev) => (ev.id === selectedEventId ? { ...ev, programs: programsNext } : ev))
                                  )
                                } catch {
                                  alert('Failed to undo the start time')
                                }
                              }
                              const running = nextIdx > 0 ? programsSorted[nextIdx - 1] : null
                              const rowStatus = (i) =>
                                programsSorted[i]?.realtime?.startAtMs == null ? 'upcoming' : running && i === nextIdx - 1 ? 'live' : 'done'
                              const STATUS = {
                                done: { label: 'Completed', pill: 'bg-emerald-50 text-emerald-700 border-emerald-200', row: '' },
                                live: { label: 'Live now', pill: 'bg-pink-500 text-white border-pink-500', row: 'bg-pink-50/70' },
                                upcoming: { label: 'Upcoming', pill: 'bg-slate-50 text-slate-500 border-slate-200', row: '' },
                              }
                              const actualPills = (p) => {
                                const rt = p.realtime || {}
                                if (rt.startAtMs == null) return <span className="text-xs text-slate-400">—</span>
                                const planned = Number(p.duration) || 0
                                const over = rt.durationMinutes != null && planned && rt.durationMinutes > planned
                                return (
                                  <div className="flex flex-wrap gap-1.5">
                                    <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-sky-50 text-sky-700 border border-sky-200 tabular-nums whitespace-nowrap">Start {rt.time || '—'}</span>
                                    {rt.durationMinutes != null && (
                                      <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full border tabular-nums whitespace-nowrap ${
                                        over ? 'bg-amber-50 text-amber-700 border-amber-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                      }`}>Ran {rt.durationMinutes}m{over ? ` (+${rt.durationMinutes - planned})` : ''}</span>
                                    )}
                                  </div>
                                )
                              }
                              const statusPill = (i) => {
                                const st = STATUS[rowStatus(i)]
                                return (
                                  <span className={`inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-0.5 rounded-full border whitespace-nowrap ${st.pill}`}>
                                    {rowStatus(i) === 'live' && <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" aria-hidden="true" />}
                                    {st.label}
                                  </span>
                                )
                              }

                              return (
                                <>
                                  {/* Program confirmation sheet */}
                                  {liveConfirmOpen && (
                                    <ProgramConfirmSheet
                                      title="Event Program"
                                      items={programsSorted.map(p => ({ name: p.programName, detail: p.duration ? `${p.duration} min` : null }))}
                                      onConfirm={() => { setLiveConfirmOpen(false); recordStartAtIndex(0) }}
                                      onEdit={() => { setLiveConfirmOpen(false); onEditProgram() }}
                                    />
                                  )}

                                  {/* ── Stage console ── */}
                                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                    {/* Now running */}
                                    <div className={`rounded-2xl p-5 flex flex-col items-center justify-center text-center gap-3 min-h-[220px] ${
                                      running ? 'bg-gradient-to-br from-slate-900 via-indigo-950 to-purple-950 text-white' : 'bg-slate-50 border border-slate-200'
                                    }`}>
                                      {running ? (
                                        <>
                                          <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-full bg-pink-500 text-white">
                                            <span className="w-2 h-2 rounded-full bg-white animate-pulse" aria-hidden="true" /> Live now
                                          </span>
                                          <p className="text-lg font-black leading-snug break-words">{running.programName || 'Program'}</p>
                                          {running.programBy && <p className="-mt-2 text-xs text-white/60">{running.programBy}</p>}
                                          <LiveElapsedTimer startedAtMs={running.realtime.startAtMs} plannedMinutes={Number(running.duration) || null} />
                                          <p className="text-xs text-white/60">Started {running.realtime.time || '—'}</p>
                                        </>
                                      ) : nextProgram ? (
                                        <>
                                          <Clock size={28} className="text-slate-300" />
                                          <p className="text-sm font-semibold text-slate-600">Nothing on stage yet</p>
                                          <p className="text-xs text-slate-500">Press START when the first program begins.</p>
                                        </>
                                      ) : (
                                        <>
                                          <span className="w-12 h-12 rounded-2xl bg-emerald-100 text-emerald-600 flex items-center justify-center"><CheckCircle2 size={24} /></span>
                                          <p className="text-sm font-semibold text-slate-600">Stage clear</p>
                                          <p className="text-xs text-slate-500">Every program has a recorded start.</p>
                                        </>
                                      )}
                                    </div>

                                    {/* Action */}
                                    {nextProgram ? (
                                      <button
                                        type="button"
                                        disabled={!canEdit}
                                        onClick={() => nextIdx === 0 ? setLiveConfirmOpen(true) : recordStartAtIndex(nextIdx)}
                                        className={`group relative overflow-hidden rounded-2xl min-h-[220px] p-5 flex flex-col items-center justify-center text-center transition active:scale-[0.98] ${
                                          canEdit
                                            ? 'bg-gradient-to-br from-indigo-600 via-purple-600 to-pink-500 text-white shadow-lg hover:shadow-xl hover:brightness-105'
                                            : 'bg-slate-200 text-slate-500 cursor-not-allowed'
                                        }`}
                                      >
                                        <span className="absolute -top-10 -right-10 w-40 h-40 rounded-full bg-white/10 blur-2xl" aria-hidden="true" />
                                        <span className="relative w-16 h-16 rounded-full bg-white/20 border-2 border-white/40 flex items-center justify-center group-hover:scale-105 transition">
                                          {nextIdx === 0 ? <Play size={30} className="ml-1" /> : <SkipForward size={28} />}
                                        </span>
                                        <span className="relative mt-3 text-3xl sm:text-4xl font-black tracking-wide">{nextIdx === 0 ? 'START' : 'NEXT PROGRAM'}</span>
                                        <span className="relative mt-2 text-sm font-semibold text-white/90 break-words">
                                          {nextProgram.programName || 'Program'}{nextProgram.duration ? ` · ${nextProgram.duration} min` : ''}
                                        </span>
                                        {!canEdit && <span className="relative mt-2 text-xs">View only</span>}
                                      </button>
                                    ) : (
                                      <div className="relative overflow-hidden rounded-2xl min-h-[220px] p-5 flex flex-col items-center justify-center text-center bg-gradient-to-br from-emerald-500 to-teal-500 text-white shadow-lg">
                                        <span className="absolute -bottom-12 -left-10 w-44 h-44 rounded-full bg-white/10 blur-2xl" aria-hidden="true" />
                                        <span className="relative w-14 h-14 rounded-full bg-white/20 flex items-center justify-center"><PartyPopper size={28} /></span>
                                        <p className="relative mt-3 text-2xl font-black">All programs recorded</p>
                                        <p className="relative mt-1 text-sm text-white/90">Realtime times are saved on this event.</p>
                                      </div>
                                    )}
                                  </div>

                                  {canEdit && lastIdx >= 0 && (
                                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                                      <span>
                                        Last recorded: <strong className="text-slate-700">{programsSorted[lastIdx].programName || 'Program'}</strong> at {programsSorted[lastIdx].realtime?.time || '—'}
                                      </span>
                                      <button type="button" onClick={undoLastStart}
                                        className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-lg font-semibold text-slate-600 hover:bg-slate-100">
                                        <RotateCcw size={13} /> Undo last start
                                      </button>
                                    </div>
                                  )}

                                  {/* ── Run of show ── */}
                                  <div className="pt-1">
                                    <h3 className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2.5">Run of show</h3>
                                    <ul className="sm:hidden space-y-2">
                                      {programsSorted.map((p, index) => {
                                        const st = STATUS[rowStatus(index)]
                                        const ps = plannedSegmentStartHHmm(programsSorted, anchor, index)
                                        const pe = plannedSegmentEndHHmm(programsSorted, anchor, index)
                                        return (
                                          <li key={p.id || `${p.programNo}-${p.programName}`} className={`rounded-xl border border-slate-200 p-3 ${st.row}`}>
                                            <div className="flex items-start gap-3">
                                              <span className="w-8 h-8 flex-shrink-0 rounded-lg bg-indigo-100 text-indigo-700 text-xs font-black flex items-center justify-center">{p.programNo ?? '—'}</span>
                                              <div className="min-w-0 flex-1">
                                                <p className="text-sm font-bold text-slate-900 break-words">{p.programName || '—'}</p>
                                                <p className="text-xs text-slate-500 break-words">{p.programBy || '—'}{ps ? ` · planned ${ps}–${pe || '—'}` : ''}</p>
                                              </div>
                                              {statusPill(index)}
                                            </div>
                                            {p.realtime?.startAtMs != null && <div className="mt-2 pl-11">{actualPills(p)}</div>}
                                          </li>
                                        )
                                      })}
                                    </ul>
                                    <div className="hidden sm:block overflow-x-auto rounded-xl border border-slate-200">
                                      <table className="w-full text-sm">
                                        <thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                                          <tr>
                                            <th className="text-left px-4 py-3 font-semibold w-12">#</th>
                                            <th className="text-left px-4 py-3 font-semibold min-w-[14rem]">Program</th>
                                            <th className="text-left px-4 py-3 font-semibold">Planned</th>
                                            <th className="text-left px-4 py-3 font-semibold">Actual</th>
                                            <th className="text-right px-4 py-3 font-semibold">Status</th>
                                          </tr>
                                        </thead>
                                        <tbody className="divide-y divide-slate-100">
                                          {programsSorted.map((p, index) => {
                                            const ps = plannedSegmentStartHHmm(programsSorted, anchor, index)
                                            const pe = plannedSegmentEndHHmm(programsSorted, anchor, index)
                                            return (
                                              <tr key={p.id || `${p.programNo}-${p.programName}`} className={`align-top ${STATUS[rowStatus(index)].row}`}>
                                                <td className="px-4 py-3 font-bold text-slate-500 tabular-nums">{p.programNo ?? '—'}</td>
                                                <td className="px-4 py-3">
                                                  <p className="font-semibold text-slate-900 break-words">{p.programName || '—'}</p>
                                                  {p.programBy && <p className="text-xs text-slate-500 break-words">{p.programBy}</p>}
                                                </td>
                                                <td className="px-4 py-3 text-slate-600 whitespace-nowrap tabular-nums">
                                                  {ps ? `${ps} – ${pe || '—'}` : '—'}
                                                  {p.duration ? <span className="block text-xs text-slate-400">{p.duration} min</span> : null}
                                                </td>
                                                <td className="px-4 py-3">{actualPills(p)}</td>
                                                <td className="px-4 py-3 text-right">{statusPill(index)}</td>
                                              </tr>
                                            )
                                          })}
                                        </tbody>
                                      </table>
                                    </div>
                                  </div>
                                </>
                              )
                            })()}
                          </div>
                        )}
                      </div>
                    )}

                    {liveControlTab === 'attendance' && (
                      <div className="space-y-4">
                        <h3 className="font-semibold text-slate-800">Attendance</h3>

                        {!canEdit && (
                          <p className="text-sm text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                            You do not have permission to control attendance for this event.
                          </p>
                        )}

                        {/* Walk-ins / people in no cell: on the event record only, counted in Live attendance. */}
                        <NonCellAttendeesCard
                          attendees={eventForm.liveNonCellAttendees || []}
                          eventId={selectedEventId}
                          canEdit={canEdit}
                          onChange={(next) => {
                            if (!selectedEventId) return
                            setEventForm((f) => ({ ...f, liveNonCellAttendees: next }))
                            setDeptEvents((prev) => prev.map((ev) => (ev.id === selectedEventId ? { ...ev, liveNonCellAttendees: next } : ev)))
                            updateDepartmentEvent(selectedEventId, { liveNonCellAttendees: next }).catch(() => {
                              alert('Failed to save visitors')
                            })
                          }}
                        />

                        {liveCellGroupsLoading ? (
                          <p className="text-sm text-slate-500">Loading cell groups…</p>
                        ) : (
                          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                            {liveCellGroups.map((g) => {
                              const expanded = liveExpandedCellId === g.id
                              const presentCount = (eventForm.liveCellAttendance?.[g.id] || []).length
                              return (
                                <div key={g.id} className={`rounded-xl border border-slate-200 overflow-hidden bg-slate-50 ${expanded ? 'col-span-2 sm:col-span-3 md:col-span-4' : ''}`}>
                                  <button
                                    type="button"
                                    onClick={() => setLiveExpandedCellId(expanded ? null : g.id)}
                                    className={`w-full text-left p-4 transition ${
                                      expanded ? 'bg-indigo-100 border-b border-indigo-200' : 'hover:bg-slate-100'
                                    }`}
                                  >
                                    <p className="font-semibold text-slate-800 text-sm leading-tight">{g.cellName || 'Unnamed'}</p>
                                    <p className="text-xs text-slate-500 mt-1">{presentCount} selected</p>
                                  </button>

                                  {expanded && (
                                    <div className="p-3 bg-white max-h-64 overflow-y-auto">
                                      {liveMembersLoading ? (
                                        <p className="text-xs text-slate-500">Loading members…</p>
                                      ) : liveMembersForCell.length === 0 ? (
                                        <p className="text-xs text-slate-500">No active members.</p>
                                      ) : (
                                        <>
                                          <div className="flex gap-2 mb-3 items-end">
                                            <div className="flex-1">
                                              <label className="block text-[11px] text-slate-500 mb-1">Add Name</label>
                                              <input
                                                type="text"
                                                value={liveAddNameInput}
                                                onChange={(e) => setLiveAddNameInput(e.target.value)}
                                                className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
                                                placeholder="Type name and click Add"
                                              />
                                            </div>
                                            <button
                                              type="button"
                                              disabled={!canEdit || !String(liveAddNameInput || '').trim()}
                                              onClick={() => {
                                                const nm = String(liveAddNameInput || '').trim()
                                                if (!canEdit || !nm) return
                                                const current = new Set(eventForm.liveCellAttendance?.[g.id] || [])
                                                current.add(nm)
                                                const nextMap = { ...(eventForm.liveCellAttendance || {}) }
                                                nextMap[g.id] = Array.from(current)
                                                setEventForm((f) => ({ ...f, liveCellAttendance: nextMap }))
                                                setDeptEvents((prev) =>
                                                  prev.map((ev) =>
                                                    ev.id === selectedEventId ? { ...ev, liveCellAttendance: nextMap } : ev
                                                  )
                                                )
                                                updateDepartmentEvent(selectedEventId, { liveCellAttendance: nextMap }).catch(() => {
                                                  alert('Failed to save attendance')
                                                })
                                                setLiveAddNameInput('')
                                              }}
                                              className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 disabled:opacity-60"
                                            >
                                              Add
                                            </button>
                                          </div>

                                          {(() => {
                                            const presentList = Array.isArray(eventForm.liveCellAttendance?.[g.id])
                                              ? eventForm.liveCellAttendance[g.id]
                                              : []
                                            const presentSet = new Set(presentList)
                                            const memberNames = liveMembersForCell
                                              .map((m) => String(m.name || '').trim())
                                              .filter(Boolean)
                                            const memberNameSet = new Set(memberNames)
                                            const extras = presentList.filter((n) => n && !memberNameSet.has(n))

                                            const pastors = []
                                            const tamil = []
                                            const children = []
                                            const newComers = []
                                            const others = []

                                            for (const m of liveMembersForCell) {
                                              const nm = String(m.name || '').trim()
                                              if (!nm) continue
                                              const roleStr = String(m.role || '').toLowerCase()
                                              if (roleStr.includes('pastor')) pastors.push(m)
                                              else if (roleStr.includes('tamil')) tamil.push(m)
                                              else if (roleStr.includes('child')) children.push(m)
                                              else if (roleStr.includes('new')) newComers.push(m)
                                              else others.push(m)
                                            }

                                            const Category = ({ title, list, showExtras = false }) => (
                                              <div className="mb-4">
                                                <div className="text-xs font-semibold text-slate-600 mb-2">{title}</div>
                                                <div className="flex flex-wrap gap-2">
                                                  {list.map((m) => {
                                                    const nm = String(m.name || '').trim()
                                                    const sel = presentSet.has(nm)
                                                    return (
                                                      <button
                                                        key={m.id}
                                                        type="button"
                                                        disabled={!canEdit || !nm}
                                                        onClick={() => {
                                                          if (!canEdit || !nm) return
                                                          const current = new Set(eventForm.liveCellAttendance?.[g.id] || [])
                                                          if (current.has(nm)) current.delete(nm)
                                                          else current.add(nm)
                                                          const nextMap = { ...(eventForm.liveCellAttendance || {}) }
                                                          nextMap[g.id] = Array.from(current)
                                                          setEventForm((f) => ({ ...f, liveCellAttendance: nextMap }))
                                                          setDeptEvents((prev) =>
                                                            prev.map((ev) =>
                                                              ev.id === selectedEventId
                                                                ? { ...ev, liveCellAttendance: nextMap }
                                                                : ev
                                                            )
                                                          )
                                                          updateDepartmentEvent(selectedEventId, { liveCellAttendance: nextMap }).catch(() => {
                                                            alert('Failed to save attendance')
                                                          })
                                                        }}
                                                        className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition ${
                                                          sel
                                                            ? 'bg-indigo-600 text-white border-indigo-700 shadow-sm'
                                                            : 'bg-slate-100 text-slate-800 border-slate-200 hover:bg-slate-200'
                                                        } ${!canEdit ? 'opacity-70 cursor-default' : ''}`}
                                                      >
                                                        {nm || '—'}
                                                      </button>
                                                    )
                                                  })}
                                                  {showExtras &&
                                                    extras.map((nm, idx) => (
                                                      <button
                                                        key={`${nm}-${idx}`}
                                                        type="button"
                                                        disabled={!canEdit}
                                                        onClick={() => {
                                                          const current = new Set(eventForm.liveCellAttendance?.[g.id] || [])
                                                          current.delete(nm)
                                                          const nextMap = { ...(eventForm.liveCellAttendance || {}) }
                                                          nextMap[g.id] = Array.from(current)
                                                          setEventForm((f) => ({ ...f, liveCellAttendance: nextMap }))
                                                          setDeptEvents((prev) =>
                                                            prev.map((ev) =>
                                                              ev.id === selectedEventId ? { ...ev, liveCellAttendance: nextMap } : ev
                                                            )
                                                          )
                                                          updateDepartmentEvent(selectedEventId, { liveCellAttendance: nextMap }).catch(() => {
                                                            alert('Failed to save attendance')
                                                          })
                                                        }}
                                                        className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition ${
                                                          'bg-indigo-600 text-white border-indigo-700 shadow-sm'
                                                        } ${!canEdit ? 'opacity-70 cursor-default' : ''}`}
                                                      >
                                                        {nm}
                                                      </button>
                                                    ))}
                                                </div>
                                              </div>
                                            )

                                            return (
                                              <div>
                                                <Category title="Pastors" list={pastors} />
                                                <Category title="Tamil" list={tamil} />
                                                <Category title="Others" list={others} showExtras />
                                                <Category title="New Comers" list={newComers} />
                                                <Category title="Children" list={children} />
                                                {pastors.length + tamil.length + others.length + newComers.length + children.length === 0 && (
                                                  <p className="text-xs text-slate-500">No members.</p>
                                                )}
                                              </div>
                                            )
                                          })()}
                                        </>
                                      )}
                                    </div>
                                  )}
                                </div>
                              )
                            })}
                            {liveCellGroups.length === 0 && <p className="text-sm text-slate-500">No cell groups found.</p>}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
    </>
  )
}

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  CalendarDays, Clock, MapPin, Sparkles, Radio, Eye, Plus, Wallet, ListChecks, Settings2, X, ChevronRight, CheckCircle2, Circle,
} from 'lucide-react'
import { getDepartmentEvents, addDepartmentEvent, updateDepartmentEvent } from '../../services/firestore'

/**
 * Event Management Hub (Event M → Summary): a Bento command center around the next
 * upcoming event — hero spotlight with countdown + readiness, four tinted KPI tiles
 * (upcoming queue, this month's spend, tasks, live control / operations) that open
 * breakdown pop-ups, and a recent-activity timeline with quick-add.
 *
 * Events come from `department_events` (date 'YYYY-MM-DD', time 'HH:mm', venue,
 * theme). Tasks / entries / this month's expenses are the ones DepartmentHub already
 * loads for every department, passed in.
 */

const todayKey = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const dayDiff = (dateKey) => {
  const [y, m, d] = String(dateKey).split('-').map(Number)
  const t = new Date(); t.setHours(0, 0, 0, 0)
  return Math.round((new Date(y, m - 1, d) - t) / 86400000)
}
const fmtDate = (dateKey) => {
  if (!dateKey) return ''
  const [y, m, d] = String(dateKey).split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' })
}
const fmtTime = (hhmm) => {
  const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/)
  if (!m) return ''
  const h = Number(m[1])
  return `${((h + 11) % 12) + 1}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`
}
const toJsDate = (v) => (v instanceof Date ? v : v?.toDate ? v.toDate() : v?.seconds ? new Date(v.seconds * 1000) : v ? new Date(v) : null)
const fmtWhen = (d) => (d && !isNaN(d) ? d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : '')
const inr = (n) => `₹${(Number(n) || 0).toLocaleString('en-IN')}`
const countdown = (dateKey) => {
  const n = dayDiff(dateKey)
  if (n === 0) return 'Happening Today'
  if (n === 1) return 'Tomorrow'
  return `In ${n} Days`
}
const taskTitle = (t) => t.title || t.task || t.name || t.description || 'Task'
const isDone = (t) => t.status === 'Completed'

/** Readiness checklist for one event (what the spotlight bar and Live Control tile show). */
function readiness(ev) {
  if (!ev) return { items: [], pct: 0 }
  const programs = Array.isArray(ev.programs) ? ev.programs : []
  const items = [
    { label: 'Date set', ok: !!ev.date },
    { label: 'Start time', ok: !!(ev.time || ev.programScheduleStartTime) },
    { label: 'Venue', ok: !!String(ev.venue || '').trim() },
    { label: 'Program items', ok: programs.length > 0 },
    { label: 'Team assigned', ok: !!String(ev.team || '').trim() },
    { label: 'Budget noted', ok: !!String(ev.budget || '').trim() },
  ]
  return { items, pct: Math.round((items.filter((i) => i.ok).length / items.length) * 100) }
}

const liveCues = (ev) => {
  const programs = Array.isArray(ev?.programs) ? ev.programs : []
  return { total: programs.length, started: programs.filter((p) => p?.realtime?.startAtMs != null).length }
}

function Modal({ title, tone = 'from-indigo-600 to-purple-600', onClose, children }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-lg max-h-[85vh] flex flex-col bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden">
        <div className={`px-5 py-4 bg-gradient-to-r ${tone} text-white flex items-center justify-between gap-3`}>
          <h3 className="font-bold text-base truncate">{title}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg hover:bg-white/20"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-5 overflow-y-auto">{children}</div>
      </div>
    </div>
  )
}

const EMPTY_FORM = { name: '', date: '', time: '', venue: '', theme: '' }
const INPUT = 'mt-1 w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-300'

/** Create an event, or edit an existing one's name / date / time / venue / theme (also used by the Events tab). */
export function EventDetailsForm({ initial, onSave, onClose }) {
  const [form, setForm] = useState(() => ({ ...EMPTY_FORM, ...(initial || {}) }))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))
  const submit = async (e) => {
    e.preventDefault()
    if (!form.name.trim()) { setError('Give the event a name.'); return }
    setBusy(true); setError('')
    try { await onSave(form); onClose() } catch (err) {
      console.error('Event details save', err)
      setError('Could not save. Please try again.')
      setBusy(false)
    }
  }
  return (
    <Modal title={initial?.id ? 'Event details' : 'Create New Event'} onClose={onClose}>
      <form onSubmit={submit} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="sm:col-span-2 text-xs font-semibold text-slate-600">Event name
          <input autoFocus value={form.name} onChange={set('name')} className={INPUT} placeholder="e.g. Youth Revival Night" />
        </label>
        <label className="text-xs font-semibold text-slate-600">Date<input type="date" value={form.date} onChange={set('date')} className={INPUT} /></label>
        <label className="text-xs font-semibold text-slate-600">Time<input type="time" value={form.time} onChange={set('time')} className={INPUT} /></label>
        <label className="sm:col-span-2 text-xs font-semibold text-slate-600">Venue<input value={form.venue} onChange={set('venue')} className={INPUT} placeholder="Main sanctuary" /></label>
        <label className="sm:col-span-2 text-xs font-semibold text-slate-600">Stage / Theme<input value={form.theme} onChange={set('theme')} className={INPUT} placeholder="Theme or stage setup" /></label>
        {error && <p className="sm:col-span-2 text-xs text-red-600">{error}</p>}
        <div className="sm:col-span-2 flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="px-4 min-h-[40px] rounded-xl border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50">Cancel</button>
          <button type="submit" disabled={busy} className="px-4 min-h-[40px] rounded-xl bg-gradient-to-r from-indigo-600 to-purple-600 text-white text-sm font-bold shadow hover:opacity-95 disabled:opacity-60">
            {busy ? 'Saving…' : initial?.id ? 'Save details' : 'Create event'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

function Ring({ pct, size = 64, stroke = 7, color = '#f59e0b', track = '#fde68a' }) {
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  return (
    <svg width={size} height={size} className="-rotate-90 flex-shrink-0" aria-hidden="true">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={track} strokeWidth={stroke} />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round"
        strokeDasharray={c} strokeDashoffset={c * (1 - pct / 100)} className="transition-all duration-500" />
    </svg>
  )
}

const TILE = 'text-left rounded-2xl border p-4 shadow-sm transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2'
const BADGE = {
  Event: 'bg-indigo-100 text-indigo-700',
  Expense: 'bg-emerald-100 text-emerald-700',
  Task: 'bg-amber-100 text-amber-800',
  'Live Cue': 'bg-rose-100 text-rose-700',
  Report: 'bg-sky-100 text-sky-700',
}

export default function EventHubSummary({
  department, canEdit, userProfile, tasks = [], entries = [], expenseEntries = [], expenseTotal = 0, loadingExpense,
  onOpenTab, onCompleteTask,
}) {
  const [events, setEvents] = useState(null)
  const [modal, setModal] = useState(null) // 'queue' | 'expense' | 'tasks' | 'live' | { event } | { form: initial }
  const [quickAdd, setQuickAdd] = useState(false)
  const name = department?.name

  const load = useCallback(() => {
    if (!name) return
    getDepartmentEvents(name).then(setEvents).catch(() => setEvents([]))
  }, [name])
  useEffect(() => { load() }, [load])

  const today = todayKey()
  const { upcoming, undated } = useMemo(() => {
    const list = events || []
    return {
      upcoming: list.filter((e) => e.date && e.date >= today)
        .sort((a, b) => `${a.date} ${a.time || ''}`.localeCompare(`${b.date} ${b.time || ''}`)),
      undated: list.filter((e) => !e.date),
    }
  }, [events, today])
  const spotlight = upcoming[0] || null
  const queue = upcoming.slice(1, 4)
  const ready = readiness(spotlight)
  const cues = liveCues(spotlight)
  const pending = tasks.filter((t) => !isDone(t))
  const done = tasks.filter(isDone)
  const taskPct = tasks.length ? Math.round((done.length / tasks.length) * 100) : 0

  const saveEvent = async (form) => {
    const details = { date: form.date, time: form.time, venue: form.venue, theme: form.theme }
    if (form.id) await updateDepartmentEvent(form.id, { name: form.name, ...details })
    else await addDepartmentEvent(name, form.name, userProfile?.email || userProfile?.displayName || 'unknown', details)
    load()
  }
  const openCreate = () => { setQuickAdd(false); setModal({ form: null }) }
  const openEdit = (ev) => setModal({ form: { id: ev.id, name: ev.name, date: ev.date, time: ev.time, venue: ev.venue, theme: ev.theme } })

  // Recent activity: events, this month's expenses, tasks, live cues and entries — newest first.
  const activity = (() => {
    const rows = []
    for (const ev of events || []) {
      const at = toJsDate(ev.createdAt)
      if (at) rows.push({ id: `ev-${ev.id}`, kind: 'Event', at, text: `Event created: ${ev.name || 'Untitled'}`, open: () => setModal({ event: ev }) })
      for (const p of ev.programs || []) {
        if (p?.realtime?.startAtMs != null) {
          rows.push({ id: `cue-${ev.id}-${p.id || p.programNo}`, kind: 'Live Cue', at: new Date(p.realtime.startAtMs), text: `${p.programName || 'Program'} started · ${ev.name || ''}`, open: () => onOpenTab('liveControl') })
        }
      }
    }
    for (const e of expenseEntries) {
      const at = toJsDate(e.date)
      if (at) rows.push({ id: `ex-${e.id}`, kind: 'Expense', at, text: `${e.item || 'Expense'} · ${inr(e.amount)}`, open: () => setModal('expense') })
    }
    for (const t of tasks) {
      const at = toJsDate(t.createdAt)
      if (at) rows.push({ id: `t-${t.id}`, kind: 'Task', at, text: `${taskTitle(t)}${isDone(t) ? ' ✓' : ''}`, open: () => setModal('tasks') })
    }
    for (const e of entries) {
      const at = toJsDate(e.createdAt)
      if (at) rows.push({ id: `r-${e.id}`, kind: 'Report', at, text: [e.period || e.type || 'Entry', e.notes].filter(Boolean).join(' — '), open: () => onOpenTab('operations') })
    }
    return rows.filter((r) => !isNaN(r.at)).sort((a, b) => b.at - a.at).slice(0, 8)
  })()

  return (
    <div className="space-y-4">
      {/* ── Hero spotlight: the next upcoming event ── */}
      <section className="relative overflow-hidden rounded-2xl bg-gradient-to-r from-indigo-600 via-purple-600 to-pink-500 text-white shadow-lg p-5 sm:p-6">
        <div className="pointer-events-none absolute -top-16 -right-10 w-56 h-56 rounded-full bg-white/10 blur-2xl" />
        <div className="pointer-events-none absolute -bottom-20 left-1/3 w-64 h-64 rounded-full bg-pink-300/20 blur-3xl" />
        {events === null ? (
          <p className="relative text-sm text-white/80 py-6">Loading events…</p>
        ) : spotlight ? (
          <div className="relative space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider bg-white/15 px-2.5 py-1 rounded-full">
                <Sparkles className="w-3.5 h-3.5" /> Next event
              </span>
              <span className={`text-[11px] font-black px-2.5 py-1 rounded-full ${dayDiff(spotlight.date) === 0 ? 'bg-amber-300 text-amber-950 animate-pulse' : 'bg-white text-purple-700'}`}>
                {countdown(spotlight.date)}
              </span>
            </div>
            <div>
              <h2 className="text-2xl sm:text-3xl font-black tracking-tight leading-tight">{spotlight.name || 'Untitled event'}</h2>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-white/90">
                <span className="inline-flex items-center gap-1.5"><CalendarDays className="w-4 h-4" />{fmtDate(spotlight.date)}</span>
                {(spotlight.time || spotlight.programScheduleStartTime) && (
                  <span className="inline-flex items-center gap-1.5"><Clock className="w-4 h-4" />{fmtTime(spotlight.time || spotlight.programScheduleStartTime)}</span>
                )}
                {spotlight.venue && <span className="inline-flex items-center gap-1.5"><MapPin className="w-4 h-4" />{spotlight.venue}</span>}
                {spotlight.theme && <span className="inline-flex items-center gap-1.5"><Sparkles className="w-4 h-4" />{spotlight.theme}</span>}
              </div>
            </div>
            <div className="max-w-md">
              <div className="flex justify-between text-[11px] font-semibold text-white/85 mb-1">
                <span>Readiness</span><span>{ready.pct}%</span>
              </div>
              <div className="h-2 rounded-full bg-white/25 overflow-hidden">
                <div className="h-full rounded-full bg-gradient-to-r from-amber-300 to-lime-300 transition-all duration-500" style={{ width: `${ready.pct}%` }} />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => onOpenTab('liveControl')}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-white text-purple-700 text-sm font-bold shadow hover:bg-purple-50">
                <Radio className="w-4 h-4" /> Open Live Control
              </button>
              <button type="button" onClick={() => setModal({ event: spotlight })}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-white/15 border border-white/30 text-sm font-bold hover:bg-white/25">
                <Eye className="w-4 h-4" /> View Event Details
              </button>
              {canEdit && (
                <button type="button" onClick={openCreate}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-white/15 border border-white/30 text-sm font-bold hover:bg-white/25">
                  <Plus className="w-4 h-4" /> Create New Event
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="relative py-4 space-y-3">
            <span className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider bg-white/15 px-2.5 py-1 rounded-full">
              <Sparkles className="w-3.5 h-3.5" /> Nothing scheduled yet
            </span>
            <h2 className="text-2xl font-black tracking-tight">What&apos;s the next big moment?</h2>
            <p className="text-sm text-white/85 max-w-md">
              Give your next event a date and it will shine here with a live countdown and its readiness.
              {undated.length > 0 && ` ${undated.length} event${undated.length > 1 ? 's have' : ' has'} no date yet.`}
            </p>
            <div className="flex flex-wrap gap-2">
              {canEdit && (
                <button type="button" onClick={openCreate}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-white text-purple-700 text-sm font-bold shadow hover:bg-purple-50">
                  <Plus className="w-4 h-4" /> Schedule Next Event
                </button>
              )}
              {canEdit && undated.slice(0, 2).map((ev) => (
                <button key={ev.id} type="button" onClick={() => openEdit(ev)}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-white/15 border border-white/30 text-sm font-bold hover:bg-white/25">
                  <CalendarDays className="w-4 h-4" /> Set date: {ev.name || 'Untitled'}
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* ── Bento KPI tiles ── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <button type="button" onClick={() => setModal('queue')}
          className={`${TILE} bg-gradient-to-br from-violet-50 via-indigo-50 to-white border-violet-200 focus-visible:ring-violet-400`}>
          <div className="flex items-center gap-2 mb-2">
            <span className="w-9 h-9 rounded-xl bg-gradient-to-br from-violet-500 to-indigo-600 text-white flex items-center justify-center shadow"><CalendarDays className="w-4 h-4" /></span>
            <p className="text-xs font-bold uppercase tracking-wider text-violet-700">Upcoming Events</p>
            <span className="ml-auto text-2xl font-black text-violet-700">{upcoming.length}</span>
          </div>
          {queue.length ? (
            <ul className="space-y-1">
              {queue.map((ev) => (
                <li key={ev.id} className="flex items-center justify-between gap-2 text-sm">
                  <span className="truncate font-semibold text-slate-800">{ev.name || 'Untitled'}</span>
                  <span className="flex-shrink-0 text-[11px] font-bold text-violet-600 bg-violet-100 px-2 py-0.5 rounded-full">{countdown(ev.date)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-violet-600/80">{spotlight ? 'Nothing else lined up after the spotlight event.' : 'No dated events yet.'}</p>
          )}
        </button>

        <button type="button" onClick={() => setModal('expense')}
          className={`${TILE} bg-gradient-to-br from-emerald-50 via-teal-50 to-white border-emerald-200 focus-visible:ring-emerald-400`}>
          <div className="flex items-center gap-2 mb-2">
            <span className="w-9 h-9 rounded-xl bg-gradient-to-br from-emerald-500 to-teal-600 text-white flex items-center justify-center shadow"><Wallet className="w-4 h-4" /></span>
            <p className="text-xs font-bold uppercase tracking-wider text-emerald-700">Event Expense · This Month</p>
          </div>
          <p className="text-3xl font-black text-emerald-700 tabular-nums">{loadingExpense ? '—' : inr(expenseTotal)}</p>
          <p className="text-xs text-emerald-600 mt-0.5">{expenseEntries.length} entr{expenseEntries.length === 1 ? 'y' : 'ies'} · tap for the breakdown</p>
        </button>

        <button type="button" onClick={() => setModal('tasks')}
          className={`${TILE} bg-gradient-to-br from-amber-50 via-orange-50 to-white border-amber-200 focus-visible:ring-amber-400`}>
          <div className="flex items-center gap-2 mb-2">
            <span className="w-9 h-9 rounded-xl bg-gradient-to-br from-amber-500 to-orange-500 text-white flex items-center justify-center shadow"><ListChecks className="w-4 h-4" /></span>
            <p className="text-xs font-bold uppercase tracking-wider text-amber-700">Tasks & Readiness</p>
          </div>
          <div className="flex items-center gap-4">
            <div className="relative">
              <Ring pct={taskPct} />
              <span className="absolute inset-0 flex items-center justify-center text-sm font-black text-amber-700">{taskPct}%</span>
            </div>
            <dl className="grid grid-cols-3 gap-3 text-center flex-1">
              <div><dt className="text-[10px] font-semibold text-slate-500 uppercase">Total</dt><dd className="text-xl font-black text-slate-800">{tasks.length}</dd></div>
              <div><dt className="text-[10px] font-semibold text-slate-500 uppercase">Pending</dt><dd className="text-xl font-black text-orange-600">{pending.length}</dd></div>
              <div><dt className="text-[10px] font-semibold text-slate-500 uppercase">Done</dt><dd className="text-xl font-black text-emerald-600">{done.length}</dd></div>
            </dl>
          </div>
        </button>

        <button type="button" onClick={() => setModal('live')}
          className={`${TILE} bg-gradient-to-br from-rose-50 via-sky-50 to-white border-rose-200 focus-visible:ring-rose-400`}>
          <div className="flex items-center gap-2 mb-2">
            <span className="w-9 h-9 rounded-xl bg-gradient-to-br from-rose-500 to-blue-600 text-white flex items-center justify-center shadow"><Radio className="w-4 h-4" /></span>
            <p className="text-xs font-bold uppercase tracking-wider text-rose-700">Live Control & Operations</p>
          </div>
          {spotlight ? (
            <>
              <p className="text-sm font-semibold text-slate-800">
                {cues.total ? `${cues.started} of ${cues.total} cues run` : 'No program cues yet'}
                <span className="text-slate-400 font-normal"> · {spotlight.name}</span>
              </p>
              <div className="mt-2 flex flex-wrap gap-1">
                {ready.items.map((i) => (
                  <span key={i.label} className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${i.ok ? 'bg-emerald-100 text-emerald-700' : 'bg-white text-slate-500 border border-slate-200'}`}>
                    {i.ok ? '✓ ' : ''}{i.label}
                  </span>
                ))}
              </div>
            </>
          ) : (
            <p className="text-xs text-rose-600/80">Schedule an event to track its cues and checklist.</p>
          )}
        </button>
      </div>

      {/* ── Recent activity & quick-add ── */}
      <section className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
          <h2 className="font-semibold text-slate-800">Recent reports & entries</h2>
          {canEdit && (
            <div className="relative">
              <button type="button" aria-expanded={quickAdd} onClick={() => setQuickAdd((v) => !v)}
                className="inline-flex items-center gap-1 min-h-[36px] px-3 rounded-xl bg-gradient-to-r from-indigo-600 to-pink-500 text-white text-xs font-bold shadow hover:opacity-95">
                <Plus className="w-3.5 h-3.5" /> Quick add
              </button>
              {quickAdd && (
                <div className="absolute right-0 mt-1 w-44 z-20 bg-white rounded-xl border border-slate-200 shadow-lg p-1">
                  {[
                    { label: 'New event', dot: 'bg-indigo-500', run: openCreate },
                    { label: 'Add expense', dot: 'bg-emerald-500', run: () => { setQuickAdd(false); onOpenTab('finance') } },
                    { label: 'Add task / report', dot: 'bg-amber-500', run: () => { setQuickAdd(false); onOpenTab('operations') } },
                  ].map((o) => (
                    <button key={o.label} type="button" onClick={o.run}
                      className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-slate-700 hover:bg-slate-50 text-left">
                      <span className={`w-2 h-2 rounded-full ${o.dot}`} />{o.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
        {activity.length === 0 ? (
          <p className="p-5 text-center text-sm text-slate-500">No activity yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {activity.map((a) => (
              <li key={a.id}>
                <button type="button" onClick={a.open} className="w-full flex items-center gap-3 px-5 py-3 text-left hover:bg-slate-50">
                  <span className={`flex-shrink-0 w-[68px] text-center text-[10px] font-bold px-2 py-0.5 rounded-full ${BADGE[a.kind]}`}>{a.kind}</span>
                  <span className="flex-1 min-w-0 text-sm text-slate-800 truncate">{a.text}</span>
                  <span className="flex-shrink-0 text-[11px] text-slate-400">{fmtWhen(a.at)}</span>
                  <ChevronRight className="w-4 h-4 text-slate-300 flex-shrink-0" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* ── Pop-ups ── */}
      {modal === 'queue' && (
        <Modal title="Upcoming events" tone="from-violet-600 to-indigo-600" onClose={() => setModal(null)}>
          {upcoming.length === 0 && undated.length === 0 && <p className="text-sm text-slate-500">No events yet.</p>}
          <ul className="space-y-2">
            {[...upcoming, ...undated].map((ev) => (
              <li key={ev.id}>
                <button type="button" onClick={() => setModal({ event: ev })}
                  className="w-full flex items-center justify-between gap-3 p-3 rounded-xl border border-violet-100 bg-violet-50/50 hover:bg-violet-50 text-left">
                  <span className="min-w-0">
                    <span className="block text-sm font-bold text-slate-800 truncate">{ev.name || 'Untitled'}</span>
                    <span className="block text-[11px] text-slate-500">{ev.date ? `${fmtDate(ev.date)}${ev.venue ? ` · ${ev.venue}` : ''}` : 'No date yet'}</span>
                  </span>
                  {ev.date && <span className="flex-shrink-0 text-[11px] font-bold text-violet-700 bg-violet-100 px-2 py-0.5 rounded-full">{countdown(ev.date)}</span>}
                </button>
              </li>
            ))}
          </ul>
          <button type="button" onClick={() => onOpenTab('events')} className="mt-4 text-sm font-bold text-violet-700 hover:underline">Open the Events tab →</button>
        </Modal>
      )}

      {modal === 'expense' && (
        <Modal title={`Event expense · ${new Date().toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}`} tone="from-emerald-600 to-teal-600" onClose={() => setModal(null)}>
          {expenseEntries.length === 0 ? <p className="text-sm text-slate-500">No expenses this month.</p> : (
            <ul className="divide-y divide-slate-100">
              {[...expenseEntries].sort((a, b) => (toJsDate(b.date) || 0) - (toJsDate(a.date) || 0)).map((e) => (
                <li key={e.id} className="py-2 flex items-center justify-between gap-3 text-sm">
                  <span className="min-w-0">
                    <span className="block font-semibold text-slate-800 truncate">{e.item || 'Expense'}</span>
                    <span className="block text-[11px] text-slate-500">{fmtWhen(toJsDate(e.date))}{e.billNo ? ` · Bill ${e.billNo}` : ''}</span>
                  </span>
                  <span className="font-bold text-emerald-700 tabular-nums">{inr(e.amount)}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-3 pt-3 border-t border-slate-100 flex items-center justify-between">
            <span className="text-sm font-bold text-slate-700">Total {inr(expenseTotal)}</span>
            <button type="button" onClick={() => onOpenTab('finance')} className="text-sm font-bold text-emerald-700 hover:underline">Open Finance →</button>
          </div>
        </Modal>
      )}

      {modal === 'tasks' && (
        <Modal title="Tasks" tone="from-amber-500 to-orange-500" onClose={() => setModal(null)}>
          {tasks.length === 0 ? <p className="text-sm text-slate-500">No tasks yet.</p> : (
            <ul className="space-y-1.5">
              {[...pending, ...done].map((t) => (
                <li key={t.id} className="flex items-center gap-2 p-2 rounded-lg hover:bg-slate-50">
                  {isDone(t) ? <CheckCircle2 className="w-4 h-4 text-emerald-500 flex-shrink-0" /> : <Circle className="w-4 h-4 text-amber-400 flex-shrink-0" />}
                  <span className={`flex-1 min-w-0 text-sm truncate ${isDone(t) ? 'text-slate-400 line-through' : 'text-slate-800'}`}>{taskTitle(t)}</span>
                  {!isDone(t) && canEdit && onCompleteTask && (
                    <button type="button" onClick={() => onCompleteTask(t)} className="text-[11px] font-bold text-emerald-700 hover:underline flex-shrink-0">Mark done</button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <button type="button" onClick={() => onOpenTab('operations')} className="mt-4 text-sm font-bold text-amber-700 hover:underline">Open Operations →</button>
        </Modal>
      )}

      {modal === 'live' && (
        <Modal title="Live Control & Operations" tone="from-rose-500 to-blue-600" onClose={() => setModal(null)}>
          {spotlight ? (
            <div className="space-y-3">
              <p className="text-sm text-slate-700"><b>{spotlight.name}</b> · {countdown(spotlight.date)}</p>
              <p className="text-sm text-slate-600">{cues.total ? `${cues.started} of ${cues.total} program cues have run.` : 'No program items yet. Add them in Events → Program.'}</p>
              <ul className="space-y-1">
                {ready.items.map((i) => (
                  <li key={i.label} className="flex items-center gap-2 text-sm">
                    {i.ok ? <CheckCircle2 className="w-4 h-4 text-emerald-500" /> : <Circle className="w-4 h-4 text-slate-300" />}
                    <span className={i.ok ? 'text-slate-800' : 'text-slate-500'}>{i.label}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : <p className="text-sm text-slate-500">No upcoming event with a date yet.</p>}
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" onClick={() => onOpenTab('liveControl')} className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-rose-600 text-white text-sm font-bold hover:bg-rose-700"><Radio className="w-4 h-4" /> Live Control</button>
            <button type="button" onClick={() => onOpenTab('operations')} className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-blue-600 text-white text-sm font-bold hover:bg-blue-700"><Settings2 className="w-4 h-4" /> Operations</button>
          </div>
        </Modal>
      )}

      {modal?.event && (() => {
        const ev = modal.event
        const r = readiness(ev)
        return (
          <Modal title={ev.name || 'Event'} onClose={() => setModal(null)}>
            <div className="space-y-3 text-sm">
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-slate-700">
                <span className="inline-flex items-center gap-1.5"><CalendarDays className="w-4 h-4 text-indigo-500" />{ev.date ? `${fmtDate(ev.date)} · ${countdown(ev.date)}` : 'No date yet'}</span>
                {(ev.time || ev.programScheduleStartTime) && <span className="inline-flex items-center gap-1.5"><Clock className="w-4 h-4 text-indigo-500" />{fmtTime(ev.time || ev.programScheduleStartTime)}</span>}
                {ev.venue && <span className="inline-flex items-center gap-1.5"><MapPin className="w-4 h-4 text-indigo-500" />{ev.venue}</span>}
                {ev.theme && <span className="inline-flex items-center gap-1.5"><Sparkles className="w-4 h-4 text-indigo-500" />{ev.theme}</span>}
              </div>
              <div>
                <div className="flex justify-between text-[11px] font-semibold text-slate-500 mb-1"><span>Readiness</span><span>{r.pct}%</span></div>
                <div className="h-2 rounded-full bg-slate-100 overflow-hidden"><div className="h-full bg-gradient-to-r from-indigo-500 to-pink-500" style={{ width: `${r.pct}%` }} /></div>
                <div className="mt-2 flex flex-wrap gap-1">
                  {r.items.map((i) => (
                    <span key={i.label} className={`text-[10px] font-semibold px-2 py-0.5 rounded-full ${i.ok ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>{i.ok ? '✓ ' : ''}{i.label}</span>
                  ))}
                </div>
              </div>
              <p className="text-slate-600">{(ev.programs || []).length} program item(s){ev.team ? ' · team noted' : ''}{ev.budget ? ' · budget noted' : ''}</p>
              <div className="flex flex-wrap gap-2 pt-1">
                {canEdit && <button type="button" onClick={() => openEdit(ev)} className="min-h-[38px] px-3 rounded-xl border border-indigo-200 text-indigo-700 text-sm font-bold hover:bg-indigo-50">Edit date & venue</button>}
                <button type="button" onClick={() => onOpenTab('events')} className="min-h-[38px] px-3 rounded-xl bg-indigo-600 text-white text-sm font-bold hover:bg-indigo-700">Program, budget & team →</button>
                <button type="button" onClick={() => onOpenTab('liveControl')} className="min-h-[38px] px-3 rounded-xl bg-rose-600 text-white text-sm font-bold hover:bg-rose-700">Live Control →</button>
              </div>
            </div>
          </Modal>
        )
      })()}

      {modal && 'form' in Object(modal) && (
        <EventDetailsForm initial={modal.form} onSave={saveEvent} onClose={() => setModal(null)} />
      )}
    </div>
  )
}

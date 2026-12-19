import { useEffect, useMemo, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { CheckCircle2, ChevronDown, Clock, Lock, PartyPopper, Play, Radio, RotateCcw, Search, SkipForward, Timer as TimerIcon, Users } from 'lucide-react'
import {
  subscribeEventLive,
  checkEventLivePin,
  volunteerSetLivePrograms,
  volunteerMarkCellAttendance,
  volunteerSetNonCellAttendees,
} from '../services/firestore'
import LiveElapsedTimer from '../components/LiveElapsedTimer'
import NonCellAttendeesCard from '../components/events/NonCellAttendeesCard'

// Public — /live/{eventId}?token=… — Event Management's Live Control for volunteers
// with no login (Event Management → Live Control → Share Live Link). The token is
// the access: it opens one public snapshot (firestore.rules → event_live) holding
// only this event's programs, timings, cell names + member names and attendance.
// Changes sync live with the staff Live Control screen.

const ddmmyyyy = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''))
  return m ? `${m[3]}/${m[2]}/${m[1]}` : ''
}
const hhmm = (ms) => {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}
const byNo = (a, b) => Number(a.programNo ?? 0) - Number(b.programNo ?? 0)

/** START / NEXT: record now as program idx's start, and the previous one's run time. */
function recordStart(programs, idx) {
  const sorted = [...programs].sort(byNo)
  if (idx < 0 || idx >= sorted.length || sorted[idx].realtime?.startAtMs != null) return null
  const now = Date.now()
  const prevStart = idx > 0 ? sorted[idx - 1]?.realtime?.startAtMs ?? null : null
  return sorted.map((p, i) => {
    if (i === idx) return { ...p, realtime: { ...(p.realtime || {}), startAtMs: now, time: hhmm(now), durationMinutes: p.realtime?.durationMinutes ?? null } }
    if (i === idx - 1 && prevStart != null && p.realtime?.durationMinutes == null) {
      return { ...p, realtime: { ...(p.realtime || {}), durationMinutes: Math.max(0, Math.round((now - prevStart) / 60000)) } }
    }
    return p
  })
}
/** Undo the latest START: clear it and the run time it worked out for the one before. */
function undoLast(programs) {
  const sorted = [...programs].sort(byNo)
  const next = sorted.findIndex((p) => p.realtime?.startAtMs == null)
  const last = (next < 0 ? sorted.length : next) - 1
  if (last < 0) return null
  return sorted.map((p, i) => {
    if (i === last) return { ...p, realtime: { startAtMs: null, time: null, durationMinutes: null } }
    if (i === last - 1) return { ...p, realtime: { ...(p.realtime || {}), durationMinutes: null } }
    return p
  })
}

function Elapsed({ since }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  const s = Math.max(0, Math.floor((now - since) / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return <>{h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m ${String(s % 60).padStart(2, '0')}s`}</>
}

function Notice({ title, text }) {
  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="w-full max-w-sm rounded-2xl bg-white border border-slate-200 shadow-sm p-6 text-center">
        <Radio size={28} className="mx-auto text-indigo-400" />
        <p className="mt-3 text-lg font-bold text-slate-900">{title}</p>
        <p className="mt-1 text-sm text-slate-500">{text}</p>
      </div>
    </div>
  )
}

export default function EventLiveControl() {
  const { eventId } = useParams()
  const [params] = useSearchParams()
  const token = params.get('token') || ''
  const [state, setState] = useState({ token: null, live: undefined, error: '' })
  const [pinOk, setPinOk] = useState(() => {
    try { return sessionStorage.getItem(`evlive_pin_${token}`) === '1' } catch { return false }
  })
  const [pinInput, setPinInput] = useState('')
  const [pinError, setPinError] = useState('')
  const [tab, setTab] = useState('timer')
  const [openCell, setOpenCell] = useState(null)
  const [search, setSearch] = useState('')
  const [flash, setFlash] = useState('')

  useEffect(() => {
    if (!token) return undefined
    return subscribeEventLive(token,
      (live) => setState({ token, live, error: '', at: Date.now() }),
      () => setState({ token, live: null, error: 'denied' }))
  }, [token])
  const live = state.token === token ? state.live : undefined
  const seenAt = state.at || 0

  const programs = useMemo(() => [...(live?.programs || [])].sort(byNo), [live])
  const perms = live?.perms || {}
  const canTimer = !!perms.timer
  const canAttend = !!perms.attendance
  const activeTab = tab === 'attendance' && canAttend ? 'attendance' : canTimer || !canAttend ? 'timer' : 'attendance'

  const fail = (e) => {
    setFlash(e?.code === 'permission-denied' ? 'Not saved: this link has expired or that action is turned off.' : (e?.message || 'Not saved. Check your connection and try again.'))
    setTimeout(() => setFlash(''), 4000)
  }

  if (!token) return <Notice title="Link incomplete" text="Open the full Live Control link you were sent." />
  if (live === undefined) return <Notice title="Opening Live Control…" text="One moment." />
  if (!live || (eventId && live.eventId !== eventId)) {
    return <Notice title="This link isn't active" text="It may have been revoked or replaced. Ask the event team for the current link." />
  }
  const expired = live.expiresAt?.toMillis?.() && live.expiresAt.toMillis() < seenAt
  if (expired) return <Notice title="This link has expired" text={`It worked until ${ddmmyyyy(live.expiresOn) || 'the event date'}. Ask the event team for a new link.`} />

  if (live.pinHash && !pinOk) {
    const submit = async (e) => {
      e.preventDefault()
      if (await checkEventLivePin(token, pinInput, live.pinHash)) {
        try { sessionStorage.setItem(`evlive_pin_${token}`, '1') } catch { /* private mode */ }
        setPinOk(true)
      } else setPinError('Wrong PIN. Try again.')
    }
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <form onSubmit={submit} className="w-full max-w-sm rounded-2xl bg-white border border-slate-200 shadow-sm p-6 text-center space-y-3">
          <Lock size={26} className="mx-auto text-indigo-500" />
          <p className="text-lg font-bold text-slate-900">{live.eventName || 'Live Control'}</p>
          <p className="text-sm text-slate-500">Enter the 4-digit PIN from the event team.</p>
          <input value={pinInput} onChange={(e) => { setPinInput(e.target.value.replace(/\D/g, '').slice(0, 4)); setPinError('') }}
            inputMode="numeric" autoFocus aria-label="PIN" className="w-full min-h-[52px] text-center text-2xl tracking-[0.5em] rounded-xl border border-slate-300" />
          {pinError && <p className="text-sm text-red-600">{pinError}</p>}
          <button type="submit" disabled={pinInput.length !== 4} className="w-full min-h-[48px] rounded-xl bg-indigo-600 text-white font-bold disabled:opacity-50">Open</button>
        </form>
      </div>
    )
  }

  // ── Stats ──
  const started = programs.filter((p) => p.realtime?.startAtMs != null)
  const nextIdx = programs.findIndex((p) => p.realtime?.startAtMs == null)
  const allRun = programs.length > 0 && nextIdx < 0
  const running = nextIdx > 0 ? programs[nextIdx - 1] : null
  const nextProgram = nextIdx >= 0 ? programs[nextIdx] : null
  const completed = allRun ? programs.length : Math.max(0, started.length - 1)
  const statusLabel = !programs.length ? 'No programs' : allRun ? 'All run' : started.length ? 'Live now' : 'Not started'
  const cellCount = Object.values(live.liveCellAttendance || {}).reduce((n, v) => n + (Array.isArray(v) ? v.length : 0), 0)
  const attendance = cellCount + (live.liveNonCellAttendees || []).length
  const firstStart = started[0]?.realtime?.startAtMs

  const doStart = () => volunteerSetLivePrograms(token, (list) => recordStart(list, list.sort(byNo).findIndex((p) => p.realtime?.startAtMs == null))).catch(fail)
  const doUndo = () => {
    const last = programs[(nextIdx < 0 ? programs.length : nextIdx) - 1]
    if (!last || !window.confirm(`Undo the start recorded for "${last.programName || 'this program'}" at ${last.realtime?.time || '—'}?`)) return
    volunteerSetLivePrograms(token, undoLast).catch(fail)
  }

  const q = search.trim().toLowerCase()
  const cells = Array.isArray(live.cells) ? live.cells : []

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <div className="w-full max-w-none px-3 sm:px-6 py-4 space-y-4 pb-24">
        {/* Live header */}
        <section className="relative overflow-hidden rounded-2xl bg-gradient-to-r from-indigo-600 via-purple-600 to-pink-500 text-white shadow-md p-4 sm:p-6">
          <div className="flex items-center gap-3">
            <span className="w-11 h-11 flex-shrink-0 rounded-xl bg-white/15 border border-white/25 flex items-center justify-center"><Radio size={22} /></span>
            <div className="min-w-0 flex-1">
              <h1 className="text-lg sm:text-2xl font-black tracking-tight break-words">{live.eventName || 'Event'}</h1>
              <p className="text-xs sm:text-sm text-white/80">{ddmmyyyy(live.eventDate) || 'Live Control'} · Volunteer Live Control</p>
            </div>
            <span className={`inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider px-2.5 py-1 rounded-full ${statusLabel === 'Live now' ? 'bg-white text-pink-600' : 'bg-white/15'}`}>
              <span className={`w-2 h-2 rounded-full ${statusLabel === 'Live now' ? 'bg-pink-500 animate-pulse' : allRun ? 'bg-emerald-300' : 'bg-white/60'}`} aria-hidden="true" />
              {statusLabel}
            </span>
          </div>
          <div className="mt-4 grid grid-cols-3 gap-2">
            {[
              { label: 'Completed', value: programs.length ? `${completed} / ${programs.length}` : '—' },
              { label: allRun ? 'First → last' : 'Total elapsed', value: allRun ? `${started[0]?.realtime?.time || '—'} → ${started[started.length - 1]?.realtime?.time || '—'}` : firstStart ? <Elapsed since={firstStart} /> : '—' },
              { label: 'Attendance', value: attendance },
            ].map((s) => (
              <div key={s.label} className="rounded-xl bg-white/15 border border-white/20 px-3 py-2.5">
                <p className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-white/75">{s.label}</p>
                <p className="mt-0.5 text-base sm:text-xl font-black tabular-nums">{s.value}</p>
              </div>
            ))}
          </div>
        </section>

        {flash && <p role="alert" className="rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm px-3 py-2">{flash}</p>}

        {/* Tabs */}
        <div className="flex gap-2">
          {[
            { k: 'timer', label: 'Timer', icon: TimerIcon, show: true },
            { k: 'attendance', label: 'Attendance', icon: Users, show: canAttend },
          ].filter((t) => t.show).map(({ k, label, icon }) => { const Icon = icon; return (
            <button key={k} type="button" onClick={() => setTab(k)}
              className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-2 min-h-[48px] px-5 rounded-full text-sm font-bold transition ${
                activeTab === k ? 'bg-indigo-600 text-white shadow-md' : 'bg-white border border-slate-200 text-slate-700'}`}>
              <Icon size={16} /> {label}
            </button>
          ) })}
        </div>

        {activeTab === 'timer' && (
          <div className="space-y-4">
            {!canTimer && <p className="text-sm text-slate-600 bg-white border border-slate-200 rounded-xl px-3 py-2">View only: this link can&apos;t control the timer.</p>}
            {!programs.length ? (
              <p className="text-sm text-slate-500 bg-white border border-slate-200 rounded-xl p-4">No programs have been added to this event yet.</p>
            ) : (
              <>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className={`rounded-2xl p-5 flex flex-col items-center justify-center text-center gap-3 min-h-[200px] ${running ? 'bg-gradient-to-br from-slate-900 via-indigo-950 to-purple-950 text-white' : 'bg-white border border-slate-200'}`}>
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
                      </>
                    )}
                  </div>
                  {nextProgram ? (
                    <button type="button" disabled={!canTimer} onClick={doStart}
                      className={`rounded-2xl min-h-[200px] p-5 flex flex-col items-center justify-center text-center transition active:scale-[0.98] ${
                        canTimer ? 'bg-gradient-to-br from-indigo-600 via-purple-600 to-pink-500 text-white shadow-lg' : 'bg-slate-200 text-slate-500 cursor-not-allowed'}`}>
                      <span className="w-16 h-16 rounded-full bg-white/20 border-2 border-white/40 flex items-center justify-center">
                        {nextIdx === 0 ? <Play size={30} className="ml-1" /> : <SkipForward size={28} />}
                      </span>
                      <span className="mt-3 text-3xl font-black tracking-wide">{nextIdx === 0 ? 'START' : 'NEXT PROGRAM'}</span>
                      <span className="mt-2 text-sm font-semibold opacity-90 break-words">{nextProgram.programName || 'Program'}{nextProgram.duration ? ` · ${nextProgram.duration} min` : ''}</span>
                    </button>
                  ) : (
                    <div className="rounded-2xl min-h-[200px] p-5 flex flex-col items-center justify-center text-center bg-gradient-to-br from-emerald-500 to-teal-500 text-white shadow-lg">
                      <PartyPopper size={28} />
                      <p className="mt-3 text-2xl font-black">All programs recorded</p>
                    </div>
                  )}
                </div>
                {canTimer && started.length > 0 && (
                  <div className="flex justify-end">
                    <button type="button" onClick={doUndo} className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-lg text-xs font-semibold text-slate-600 hover:bg-white">
                      <RotateCcw size={13} /> Undo last start
                    </button>
                  </div>
                )}
                <div>
                  <h2 className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">Run of show</h2>
                  <ul className="space-y-2">
                    {programs.map((p, i) => {
                      const rt = p.realtime || {}
                      const st = rt.startAtMs == null ? 'upcoming' : running && i === nextIdx - 1 ? 'live' : 'done'
                      const planned = Number(p.duration) || 0
                      const over = rt.durationMinutes != null && planned && rt.durationMinutes > planned
                      return (
                        <li key={p.id || `${p.programNo}-${i}`} className={`rounded-xl border p-3 bg-white ${st === 'live' ? 'border-pink-300 bg-pink-50' : 'border-slate-200'}`}>
                          <div className="flex items-start gap-3">
                            <span className="w-8 h-8 flex-shrink-0 rounded-lg bg-indigo-100 text-indigo-700 text-xs font-black flex items-center justify-center">{p.programNo ?? i + 1}</span>
                            <div className="min-w-0 flex-1">
                              <p className="text-sm font-bold break-words">{p.programName || '—'}</p>
                              <p className="text-xs text-slate-500 break-words">{p.programBy || ''}{p.duration ? `${p.programBy ? ' · ' : ''}${p.duration} min` : ''}</p>
                              {rt.startAtMs != null && (
                                <p className="mt-1 text-xs tabular-nums">
                                  <span className="text-sky-700 font-semibold">Start {rt.time || '—'}</span>
                                  {rt.durationMinutes != null && <span className={`ml-2 font-semibold ${over ? 'text-amber-700' : 'text-emerald-700'}`}>Ran {rt.durationMinutes}m{over ? ` (+${rt.durationMinutes - planned})` : ''}</span>}
                                </p>
                              )}
                            </div>
                            <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border whitespace-nowrap ${
                              st === 'live' ? 'bg-pink-500 text-white border-pink-500' : st === 'done' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-50 text-slate-500 border-slate-200'}`}>
                              {st === 'live' ? 'Live now' : st === 'done' ? 'Completed' : 'Upcoming'}
                            </span>
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                </div>
              </>
            )}
          </div>
        )}

        {activeTab === 'attendance' && canAttend && (
          <div className="space-y-4">
            <div className="relative">
              <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search a name in any cell"
                className="w-full min-w-0 min-h-[48px] pl-9 pr-3 rounded-xl border border-slate-300 bg-white text-sm" />
            </div>
            <div className="space-y-2">
              {cells.map((c) => {
                const present = new Set(live.liveCellAttendance?.[c.id] || [])
                const roster = new Set(c.members.map((m) => m.key))
                const extras = [...present].filter((n) => !roster.has(n)).map((n) => ({ key: n, label: n }))
                const all = [...c.members, ...extras]
                const shown = q ? all.filter((m) => m.label.toLowerCase().includes(q)) : all
                if (q && !shown.length) return null
                const expanded = !!q || openCell === c.id
                return (
                  <div key={c.id} className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                    <button type="button" onClick={() => setOpenCell(openCell === c.id ? null : c.id)}
                      className="w-full min-h-[52px] flex items-center justify-between gap-3 px-4 py-3 text-left">
                      <span className="font-semibold text-slate-800">{c.name}</span>
                      <span className="flex items-center gap-2">
                        <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700">{present.size} / {c.members.length}</span>
                        <ChevronDown size={18} className={`text-slate-400 transition ${expanded ? 'rotate-180' : ''}`} />
                      </span>
                    </button>
                    {expanded && (
                      <div className="px-3 pb-3 flex flex-wrap gap-2">
                        {shown.length === 0 && <p className="text-xs text-slate-500 px-1">No members listed.</p>}
                        {shown.map((m) => {
                          const on = present.has(m.key)
                          return (
                            <button key={m.key} type="button"
                              onClick={() => volunteerMarkCellAttendance(token, c.id, m.key, !on).catch(fail)}
                              className={`min-h-[40px] px-3 rounded-lg text-sm font-medium border transition ${on ? 'bg-indigo-600 text-white border-indigo-700' : 'bg-slate-50 text-slate-800 border-slate-200'}`}>
                              {on && <CheckCircle2 size={14} className="inline -mt-0.5 mr-1" />}{m.label}
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
              {!cells.length && <p className="text-sm text-slate-500">No cell groups on this link.</p>}
            </div>
            <NonCellAttendeesCard
              attendees={live.liveNonCellAttendees || []}
              eventId={live.eventId}
              canEdit
              onChange={(list) => volunteerSetNonCellAttendees(token, list).catch(fail)}
            />
          </div>
        )}
      </div>
    </div>
  )
}

// Run of Show for a published event (app-wide PublishedEventsBanner): one row per
// program with START / END — the actual time once Live Control has started it,
// otherwise planned from the event's "Schedule starts at" + earlier durations — and
// the live progress. Same rules as Event Management's Live Control screen.

const toHHmm = (v) => {
  const m = String(v || '').trim().match(/^(\d{1,2}):(\d{2})/)
  return m ? `${String(Math.min(23, Number(m[1]))).padStart(2, '0')}:${m[2]}` : ''
}
const addMin = (hhmm, minutes) => {
  if (!hhmm) return ''
  const [h, m] = hhmm.split(':').map(Number)
  const t = (((h * 60 + m + (Number(minutes) || 0)) % 1440) + 1440) % 1440
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
}
const msToHHmm = (ms) => {
  const d = new Date(ms)
  return Number.isNaN(d.getTime()) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** The event's start time: "Schedule starts at", else its own time. */
export const eventStartTime = (ev) => toHHmm(ev?.programScheduleStartTime) || toHHmm(ev?.time)

/**
 * { rows: [{ key, no, name, by, duration, start, end, actual, state }], total, completed,
 *   current: row | null, status: 'empty' | 'ready' | 'live' | 'done' }
 * state: 'done' | 'live' | 'upcoming'.
 */
export function runOfShow(ev) {
  const sorted = [...(Array.isArray(ev?.programs) ? ev.programs : [])]
    .sort((a, b) => Number(a?.programNo ?? 0) - Number(b?.programNo ?? 0))
  const startedCount = sorted.filter((p) => p?.realtime?.startAtMs != null).length
  const nextIdx = sorted.findIndex((p) => p?.realtime?.startAtMs == null)
  const running = startedCount > 0 && nextIdx > 0
  let planned = eventStartTime(ev)
  const rows = sorted.map((p, i) => {
    const rt = p?.realtime || {}
    const plannedStart = planned
    const plannedEnd = planned && Number(p?.duration) ? addMin(planned, p.duration) : ''
    planned = planned ? addMin(planned, Number(p?.duration) || 0) : ''
    const actual = rt.startAtMs != null
    const nextStart = sorted[i + 1]?.realtime?.startAtMs
    const start = actual ? (toHHmm(rt.time) || msToHHmm(rt.startAtMs)) : plannedStart
    const end = actual
      ? (nextStart != null ? msToHHmm(nextStart) : rt.durationMinutes != null ? addMin(start, rt.durationMinutes) : '')
      : plannedEnd
    const state = !actual ? 'upcoming' : running && i === nextIdx - 1 ? 'live' : 'done'
    return {
      key: p?.id || `${p?.programNo ?? i}-${p?.programName || ''}`,
      no: p?.programNo ?? i + 1, name: p?.programName || '', by: p?.programBy || '',
      duration: Number(p?.duration) || 0, start, end, actual, state,
    }
  })
  const status = !rows.length ? 'empty' : !startedCount ? 'ready' : startedCount === rows.length ? 'done' : 'live'
  const completed = status === 'done' ? rows.length : Math.max(0, startedCount - 1)
  return { rows, total: rows.length, completed, current: rows.find((r) => r.state === 'live') || null, status }
}

/** Upcoming or running today/later (past days drop off once they are over). */
export function isUpcomingOrActive(ev, todayIso) {
  const { status } = runOfShow(ev)
  if (status === 'live') return true
  return !ev?.date || String(ev.date) >= todayIso
}

import { format, parseISO, addDays, startOfWeek } from 'date-fns'
import { computeDurationMinutes } from './date'

/** The Cell department's week runs Sunday → Saturday (date-fns startOfWeek options). */
export const CELL_WEEK = { weekStartsOn: 0 }

/** Sunday (local) that starts the cell week containing `date`. */
export function cellWeekStart(date = new Date()) {
  return startOfWeek(date, CELL_WEEK)
}

/** Firestore cell_reports week band (Sunday week start), matches Cell Report page. */
export function weekStartKey(reportDateStr) {
  if (!reportDateStr) return 'unknown'
  try {
    const d = parseISO(reportDateStr)
    if (Number.isNaN(d.getTime())) return reportDateStr
    return format(startOfWeek(d, CELL_WEEK), 'yyyy-MM-dd')
  } catch {
    return reportDateStr
  }
}

export function meetingDayToJsDay(meetingDay) {
  const s = String(meetingDay || '')
    .trim()
    .toLowerCase()
  if (!s) return null
  if (s.startsWith('sun')) return 0
  if (s.startsWith('mon')) return 1
  if (s.startsWith('tue') || s.startsWith('tues')) return 2
  if (s.startsWith('wed')) return 3
  if (s.startsWith('thu') || s.startsWith('thur') || s.startsWith('thurs')) return 4
  if (s.startsWith('fri')) return 5
  if (s.startsWith('sat')) return 6
  return null
}

/** Expected report date (YYYY-MM-DD) for a cell’s meeting day within a given week (Sun–Sat). */
export function computeMeetingDateISO(meetingDay, weekStartDate) {
  const jsDay = meetingDayToJsDay(meetingDay)
  if (jsDay == null) return format(weekStartDate, 'yyyy-MM-dd')
  return format(addDays(weekStartDate, jsDay), 'yyyy-MM-dd')
}

export function totalAttendanceFromCellReport(r) {
  if (!r) return 0
  return (Number(r.membersAttended) || 0) + (Number(r.visitors) || 0) + (Number(r.children) || 0)
}

/**
 * A cell_reports doc gets auto-created blank (all zeros) the instant a leader opens
 * the Cell Report page for that week, before any real attendance is entered — so a
 * document *existing* for a cell/week is not the same thing as that cell having
 * actually submitted a report. Any compliance/tracking check that does `Boolean(hit)`
 * on a report lookup is liable to this false positive; check this instead.
 *
 * Attendance taps on the Cell Report page also write straight to the doc, so content
 * alone only means "draft". From the week of CELL_REPORT_SUBMIT_STAMP_SINCE on, a
 * report counts only once the leader formally saves it (Save / End Cell Meeting /
 * ending the live meeting / the edit sheet stamp `submittedAt`). Older reports, from
 * before that stamp existed, keep the content rule.
 */
export const CELL_REPORT_SUBMIT_STAMP_SINCE = '2026-10-25'

export function isRealCellReportSubmission(r) {
  if (!r) return false
  if (r.submittedAt || r.meetingFinalizedAt) return true
  const date = cellReportDateISO(r)
  if (!date) return false
  // Archived weekly rows (cell_report_history, `_archived`) written before the archive
  // job copied submittedAt carry no such key — they keep the content rule.
  const stampKnown = !r._archived || 'submittedAt' in r
  if (stampKnown && date >= CELL_REPORT_SUBMIT_STAMP_SINCE) return false
  if (totalAttendanceFromCellReport(r) > 0 || Number(r.totalAttendance) > 0) return true
  if (r.startTime && r.endTime) {
    const m = computeDurationMinutes(r.startTime, r.endTime)
    if (m != null && m > 0) return true
  }
  return Number(r.meetingDurationMinutes) > 0
}

/**
 * Any stored date → local YYYY-MM-DD: "2026-12-02", "02/12/2026", a Firestore
 * Timestamp, a Date, or an ISO time ("2026-12-01T18:30:00Z" → the local day,
 * 2026-12-02 in IST — never the UTC day before).
 */
export function toLocalDateISO(v) {
  if (!v) return ''
  const d = typeof v?.toDate === 'function' ? v.toDate() : v instanceof Date ? v : null
  if (d) return Number.isNaN(d.getTime()) ? '' : format(d, 'yyyy-MM-dd')
  const s = String(v).trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/)
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    // Date + time: a zone (Z / ±hh:mm) means an instant → its local day; otherwise the written day.
    if (/(Z|[+-]\d{2}:?\d{2})$/.test(s)) { const t = new Date(s); return Number.isNaN(t.getTime()) ? s.slice(0, 10) : format(t, 'yyyy-MM-dd') }
    return s.slice(0, 10)
  }
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : ''
}

/** The report holds recorded data (attendance or a meeting duration), submitted or not. */
export function cellReportHasContent(r) {
  if (!r) return false
  if (totalAttendanceFromCellReport(r) > 0 || Number(r.totalAttendance) > 0) return true
  if (r.startTime && r.endTime) {
    const m = computeDurationMinutes(r.startTime, r.endTime)
    if (m != null && m > 0) return true
  }
  return Number(r.meetingDurationMinutes) > 0
}

/** Meeting date (local YYYY-MM-DD) of a live cell_reports row or an archived history row. */
export function cellReportDateISO(r) {
  return toLocalDateISO(r?.reportDate) || toLocalDateISO(r?.meetingDateISO)
}

/** Cell names compared trimmed, case- and space-insensitive. */
export const normCellName = (n) => String(n || '').trim().replace(/\s+/g, ' ').toLowerCase()

/**
 * The cell group a report belongs to: its doc id, else the legacy logical cellId,
 * else the cell's name — so a report filed under an old id still lands on its cell.
 * Returns the group's doc id, or '' when no active group matches.
 */
export function resolveReportCellGroupId(r, groups) {
  const id = String(r?.cellId || '').trim()
  const list = groups || []
  const active = list.filter((g) => g.status !== 'inactive')
  const byName = (n) => { const k = normCellName(n); return k ? active.find((g) => normCellName(g.cellName) === k) : null }
  if (id) {
    const hit = list.find((g) => g.id === id) || list.find((g) => g.cellId && String(g.cellId).trim() === id)
    // A report filed under an old (since deactivated) copy of the cell belongs to the
    // active cell of the same name, which is the one the Hub lists.
    if (hit && hit.status === 'inactive') return (byName(hit.cellName) || byName(r?.cellName) || hit).id
    if (hit) return hit.id
  }
  return byName(r?.cellName)?.id || ''
}

/**
 * THE week-bucket rule for every Cell report view (Hub status, 10-week badges, trend
 * chart, Reports tab): each report — live cell_reports and archived
 * cell_report_history rows (mark those `_archived: true`) — goes to its cell group
 * and the Sunday–Saturday week its own meeting date falls in; one report per cell
 * per week. A real submission beats a draft / blank doc; between two of the same
 * kind the live doc (fresher than the Saturday-night archive copy) wins, then the
 * later meeting date. Reports matching no group are keyed by their own cellId / name.
 * → Map<groupId, Map<weekKey, report>> (report gets `groupId`).
 */
export function buildCellWeekReportMap(reports, groups) {
  const m = new Map()
  // Submitted first; then any recorded content (attendance / duration) over a blank
  // auto-created doc — a blank card must never hide a report that holds data; then
  // the live doc over the archive copy; then the later date.
  const rank = (r) => [isRealCellReportSubmission(r) ? 1 : 0, cellReportHasContent(r) ? 1 : 0, r._archived ? 0 : 1, cellReportDateISO(r)]
  const better = (a, b) => {
    const [x, y] = [rank(a), rank(b)]
    for (let i = 0; i < x.length; i++) { if (x[i] !== y[i]) return x[i] > y[i] }
    return false
  }
  for (const r of reports || []) {
    const date = cellReportDateISO(r)
    if (!date) continue
    const groupId = resolveReportCellGroupId(r, groups) || String(r.cellId || '').trim() || `name:${normCellName(r.cellName)}`
    const wk = weekStartKey(date)
    if (!m.has(groupId)) m.set(groupId, new Map())
    const byWeek = m.get(groupId)
    const prev = byWeek.get(wk)
    if (!prev) { byWeek.set(wk, { ...r, meetingDateISO: date, groupId }); continue }
    if (better(r, prev)) {
      // Keep what only the archive knows (segment duration, programme list).
      const keep = prev._archived && !r._archived && cellReportDateISO(prev) === date
        ? { meetingDurationMinutes: r.meetingDurationMinutes ?? prev.meetingDurationMinutes, programList: r.programList?.length ? r.programList : prev.programList }
        : {}
      byWeek.set(wk, { ...r, ...keep, meetingDateISO: date, groupId })
    }
  }
  return m
}

/**
 * A cell's report for one week from a cellId → weekKey → report map. Looks under the
 * cell doc ID and the legacy logical cellId and prefers whichever holds a real
 * submission — a blank auto-created doc under one ID must not hide the real report
 * filed under the other.
 */
export function pickCellWeekReport(reportsByCellWeek, cell, wk) {
  const a = reportsByCellWeek.get(cell?.id)?.get(wk) || null
  const b = cell?.cellId && cell.cellId !== cell.id ? reportsByCellWeek.get(cell.cellId)?.get(wk) || null : null
  if (isRealCellReportSubmission(a)) return a
  if (isRealCellReportSubmission(b)) return b
  return a || b
}

/**
 * Sunday–Saturday range label for a Sunday-anchored week start (as produced by
 * weekStartKey / cellWeekStart) — the label covers exactly the days the week
 * bucket holds.
 * e.g. weekStart 2026-07-26 (Sun) -> "26/07/2026 - 01/08/2026"
 */
export function formatWeekRangeLabel(weekStart) {
  const monday = typeof weekStart === 'string' ? parseISO(weekStart) : weekStart
  const sunday = addDays(monday, 6)
  return `${format(monday, 'dd/MM/yyyy')} - ${format(sunday, 'dd/MM/yyyy')}`
}

/**
 * Day-numbers-only range for chart x-axis ticks, where repeating "Jul" on every
 * single tick (formatWeekRangeLabel's job) causes overlapping/congested text on
 * narrow viewports — e.g. "5–11" instead of "05/07/2026 - 11/07/2026". The month itself
 * belongs in a header above the chart instead (see monthSpanLabel). Falls back to
 * including the month abbreviation just for the one week that actually crosses a
 * month boundary (e.g. "29/06–05/07"), since a bare day range would be ambiguous
 * there.
 */
export function formatWeekDayRangeShort(weekStart) {
  const monday = typeof weekStart === 'string' ? parseISO(weekStart) : weekStart
  const sunday = addDays(monday, 6)
  if (format(monday, 'MMM') !== format(sunday, 'MMM')) {
    return `${format(monday, 'dd/MM')}–${format(sunday, 'dd/MM')}`
  }
  return `${format(monday, 'd')}–${format(sunday, 'd')}`
}

/**
 * "July 2026" if every week in the range falls in one calendar month, or
 * "Jun – Jul 2026" if the window spans two — the header/sub-header companion to
 * formatWeekDayRangeShort's bare day-number ticks.
 */
export function monthSpanLabel(weekStarts) {
  if (!weekStarts?.length) return ''
  const dates = weekStarts.map((ws) => (typeof ws === 'string' ? parseISO(ws) : ws))
  const first = dates[0]
  const last = dates[dates.length - 1]
  const firstMonth = format(first, 'MMM')
  const lastMonth = format(last, 'MMM')
  const year = format(last, 'yyyy')
  return firstMonth === lastMonth ? `${format(first, 'MMMM')} ${year}` : `${firstMonth} – ${lastMonth} ${year}`
}

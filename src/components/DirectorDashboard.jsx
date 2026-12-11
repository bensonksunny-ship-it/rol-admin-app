import { isoToDMY } from '../utils/date'
import { useEffect, useState, useMemo, useCallback } from 'react'
import {
  LineChart,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts'
import { format, subWeeks, parseISO, addDays } from 'date-fns'
import { getCellGroups, subscribeLatestCellReports, getCellReportHistory, createCellReportReminder } from '../services/firestore'
import { ROLES } from '../constants/roles'
import { isCellOnBreak } from '../utils/cellBreak'
import { getDepartmentRole, isFounder as isFounderUser } from '../utils/access'
import { cellWeekStart, computeMeetingDateISO, formatWeekRangeLabel, formatWeekDayRangeShort, monthSpanLabel, totalAttendanceFromCellReport, isRealCellReportSubmission, buildCellWeekReportMap, toLocalDateISO } from '../utils/cellWeek'

const CELL_DEPARTMENT = 'Cell'
const TREND_LINE_COLOR = '#6366f1'

function directorDepartments(userProfile) {
  const out = []
  const positions = userProfile?.positions || []
  for (const p of positions) {
    const dept = p?.department
    if (!dept) continue
    if (getDepartmentRole(userProfile, dept) === 'DIRECTOR') out.push(dept)
  }
  return [...new Set(out)]
}

export function filterCellGroupsForDirectorView(groups, userProfile) {
  const active = (groups || []).filter((g) => g.status !== 'inactive')
  if (isFounderUser(userProfile) || userProfile?.role === ROLES.FOUNDER) return active
  const dirs = directorDepartments(userProfile)
  if (dirs.length === 0) return []
  return active.filter((g) => {
    const gd = (g.department || 'Cell').trim()
    return dirs.some((d) => d.toLowerCase() === gd.toLowerCase())
  })
}

export function canSeeCellDirectorDashboard(userProfile) {
  if (!userProfile) return false
  if (isFounderUser(userProfile) || userProfile?.role === ROLES.FOUNDER) return true
  if (getDepartmentRole(userProfile, CELL_DEPARTMENT) === 'DIRECTOR') return true
  return directorDepartments(userProfile).length > 0
}

export function AlertPanelCellReports({ missingCount, submittedCount, totalCount, onOpenDetails }) {
  // "All submitted" only when every cell actually has this week's report — not just
  // because no meeting date has passed yet (e.g. on a Sunday, nothing is due).
  if (missingCount === 0 && totalCount != null && submittedCount < totalCount) {
    // Nothing filed yet and nothing overdue → nothing worth saying.
    if (!submittedCount) return null
    return (
      <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 flex items-center gap-3">
        <div className="w-8 h-8 rounded-xl bg-slate-200 flex items-center justify-center text-base flex-shrink-0">🗓️</div>
        <div>
          <p className="text-sm font-semibold text-slate-800">{submittedCount} of {totalCount} reports submitted this week</p>
          <p className="text-xs text-slate-500 mt-0.5">No reports overdue yet. The rest are due after each cell's meeting day.</p>
        </div>
      </div>
    )
  }
  if (missingCount === 0) {
    return (
      <div className="bg-emerald-50 border border-emerald-100 rounded-2xl p-4 flex items-center gap-3">
        <div className="w-8 h-8 rounded-xl bg-emerald-100 flex items-center justify-center text-base flex-shrink-0">✅</div>
        <div>
          <p className="text-sm font-semibold text-emerald-800">All reports submitted</p>
          <p className="text-xs text-emerald-600 mt-0.5">Every cell group has submitted their report this week.</p>
        </div>
      </div>
    )
  }
  return (
    <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <div className="w-8 h-8 rounded-xl bg-amber-200 flex items-center justify-center text-base flex-shrink-0">⚠️</div>
        <div>
          <p className="text-sm font-semibold text-amber-900">
            {missingCount} cell{missingCount !== 1 ? 's' : ''} missing reports
          </p>
          <p className="text-xs text-amber-700 mt-0.5">Weekly reports not yet submitted</p>
        </div>
      </div>
      <button
        type="button"
        onClick={onOpenDetails}
        className="text-xs font-semibold text-amber-800 px-3 py-1.5 rounded-xl bg-amber-200 hover:bg-amber-300 transition-colors flex-shrink-0"
      >
        View list →
      </button>
    </div>
  )
}

// Row status for the current-week report table — one place for the 5-way branch,
// shared by the desktop table cell and the mobile card.
function cellReportStatusBadge(row, isDismissed) {
  if (row.submitted)      return { label: 'Submitted',     cls: 'text-emerald-700 bg-emerald-50 border-emerald-100', dot: 'bg-emerald-500' }
  if (isDismissed)        return { label: 'Dismissed',     cls: 'text-amber-700 bg-amber-50 border-amber-100',       dot: 'bg-amber-400' }
  if (row.isDue)          return { label: 'Due',           cls: 'text-red-600 bg-red-50 border-red-100',             dot: 'bg-red-500' }
  if (row.isMeetingToday) return { label: 'Meeting Today', cls: 'text-blue-700 bg-blue-50 border-blue-100',          dot: 'bg-blue-500' }
  return { label: 'Upcoming', cls: 'text-slate-500 bg-slate-50 border-slate-100', dot: 'bg-slate-300' }
}

function StatusPill({ row, isDismissed }) {
  const s = cellReportStatusBadge(row, isDismissed)
  return (
    <span className={`inline-flex items-center gap-1 text-xs font-semibold border px-2.5 py-1 rounded-full whitespace-nowrap ${s.cls}`}>
      <span className={`w-1.5 h-1.5 rounded-full inline-block ${s.dot}`} /> {s.label}
    </span>
  )
}

// "d MMM" (e.g. 26 Aug) — mobile cards only, to keep the due date on one line.
function compactDate(iso) {
  return iso ? format(parseISO(iso), 'dd/MM/yyyy') : '—'
}

// The "• Week of …" list shared by the desktop 10-week dropdown and the mobile
// card's inline expansion.
function MissingWeeksList({ weeks }) {
  return (
    <ul className="divide-y divide-slate-50">
      {weeks.map((w) => (
        <li key={w.weekStart} className="px-3 py-2 text-xs text-slate-600 flex items-center gap-2">
          <span className="w-1.5 h-1.5 rounded-full bg-red-400 flex-shrink-0" />
          Week of {formatWeekRangeLabel(w.weekStart)}
        </li>
      ))}
    </ul>
  )
}

export function MissingCellReportsTable({ rows, tenWeekByCellId = new Map(), loading, remindLeader, remindingIds = new Set(), remindedIds = new Set(), dismissedIds = new Set(), onDismiss, onUndismiss }) {
  const [openCellId, setOpenCellId] = useState(null)
  const submitted = rows.filter((r) => r.submitted).length
  const missing   = rows.filter((r) => r.isDue && !dismissedIds.has(r.cellId)).length
  const dismissed = rows.filter((r) => r.isDue && dismissedIds.has(r.cellId)).length
  // Meeting today / later this week — so the chips add up to the rows listed.
  const upcoming  = rows.length - submitted - missing - dismissed

  return (
    <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-100">
        <p className="text-sm font-bold text-slate-800">Cell Report Status</p>        {!loading && rows.length > 0 && (
          <div className="flex gap-3 mt-3">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-100 px-2.5 py-1 rounded-full">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block" />
              {submitted} Submitted
            </span>
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-600 bg-red-50 border border-red-100 px-2.5 py-1 rounded-full">
              <span className="w-1.5 h-1.5 rounded-full bg-red-500 inline-block" />
              {missing} Missing
            </span>
            {upcoming > 0 && (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 bg-slate-50 border border-slate-200 px-2.5 py-1 rounded-full">
                <span className="w-1.5 h-1.5 rounded-full bg-slate-300 inline-block" />
                {upcoming} Upcoming
              </span>
            )}
            {dismissed > 0 && (
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700 bg-amber-50 border border-amber-100 px-2.5 py-1 rounded-full">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400 inline-block" />
                {dismissed} Dismissed
              </span>
            )}
          </div>
        )}
      </div>

      {loading ? (
        <div className="px-5 py-6 text-sm text-slate-400 text-center">Loading…</div>
      ) : rows.length === 0 ? (
        <div className="px-5 py-6 text-sm text-slate-400 text-center">No cell groups in scope.</div>
      ) : (
        <>
        <div className="hidden md:block overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-100 text-left">
                <th className="px-5 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide">Cell</th>
                <th className="px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide">Due Date</th>
                <th className="px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide">Status</th>
                <th className="px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide">{trackedHeader(tenWeekByCellId)}</th>
                <th className="px-4 py-3 w-44" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {rows.map((row) => {
                const isDismissed = row.isDue && dismissedIds.has(row.cellId)
                const tw = tenWeekByCellId.get(row.cellId)
                const isOpen = openCellId === row.cellId
                const missingWeeks = tw ? tw.weeks.filter((w) => !w.submitted) : []
                return (
                  <tr key={row.cellId} className="hover:bg-slate-50 transition-colors align-top">
                    <td className="px-5 py-3 font-medium text-slate-800">{row.cellName}</td>
                    <td className="px-4 py-3 text-slate-500 tabular-nums">{isoToDMY(row.expectedDate)}</td>
                    <td className="px-4 py-3">
                      <StatusPill row={row} isDismissed={isDismissed} />
                    </td>
                    <td className="px-4 py-3 relative">
                      {tw ? (
                        <>
                          <button
                            type="button"
                            onClick={() => setOpenCellId(isOpen ? null : row.cellId)}
                            title={missingWeeks.length > 0 ? 'Click to see which weeks are missing' : undefined}
                            className={`inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full border transition-colors ${tenWeekBadgeStyle(tw.missingCount)} ${
                              missingWeeks.length > 0 ? 'hover:brightness-95 cursor-pointer' : 'cursor-default'
                            }`}
                          >
                            <span className="w-1.5 h-1.5 rounded-full bg-current inline-block opacity-70" />
                            {tenWeekBadgeLabel(tw.missingCount, tw.weeks.length)}
                          </button>

                          {isOpen && missingWeeks.length > 0 && (
                            <>
                              <div className="fixed inset-0 z-10" onClick={() => setOpenCellId(null)} aria-hidden />
                              <div className="absolute z-20 left-4 top-full mt-1.5 w-56 bg-white rounded-xl border border-slate-200 shadow-xl overflow-hidden">
                                <p className="px-3 py-2 text-[10px] font-bold text-slate-400 uppercase tracking-wide border-b border-slate-100">
                                  Missing weeks for {row.cellName}
                                </p>
                                <div className="max-h-56 overflow-y-auto">
                                  <MissingWeeksList weeks={missingWeeks} />
                                </div>
                              </div>
                            </>
                          )}
                        </>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex gap-2 justify-end">
                        {row.isDue && !isDismissed && (
                          <>
                            {remindedIds.has(row.cellId) ? (
                              <span className="text-xs px-2.5 py-1 rounded-lg text-emerald-600 font-semibold">✓ Reminded</span>
                            ) : (
                              <button
                                type="button"
                                disabled={remindingIds.has(row.cellId)}
                                onClick={() => remindLeader(row)}
                                className="text-xs px-2.5 py-1 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 transition-colors font-medium disabled:opacity-50"
                              >
                                {remindingIds.has(row.cellId) ? 'Sending…' : 'Remind'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => onDismiss?.(row.cellId)}
                              className="text-xs px-2.5 py-1 rounded-lg border border-amber-200 text-amber-700 hover:bg-amber-50 transition-colors font-medium"
                            >
                              Dismiss
                            </button>
                          </>
                        )}
                        {isDismissed && (
                          <button
                            type="button"
                            onClick={() => onUndismiss?.(row.cellId)}
                            className="text-xs px-2.5 py-1 rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-100 transition-colors font-medium"
                          >
                            Undo
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>

        <div className="md:hidden divide-y divide-slate-100">
          {rows.map((row) => {
            const isDismissed = row.isDue && dismissedIds.has(row.cellId)
            const tw = tenWeekByCellId.get(row.cellId)
            const isOpen = openCellId === row.cellId
            const missingWeeks = tw ? tw.weeks.filter((w) => !w.submitted) : []
            return (
              <div key={row.cellId} className="px-5 py-4">
                <div className="flex items-start justify-between gap-3">
                  <p className="font-semibold text-slate-800 text-sm">{row.cellName}</p>
                  <StatusPill row={row} isDismissed={isDismissed} />
                </div>
                <p className="text-xs text-slate-500 mt-1">Due {compactDate(row.expectedDate)}</p>
                {tw && (
                  <>
                    <button
                      type="button"
                      onClick={() => setOpenCellId(isOpen ? null : row.cellId)}
                      className={`inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full border mt-2 transition-colors ${tenWeekBadgeStyle(tw.missingCount)} ${
                        missingWeeks.length > 0 ? 'hover:brightness-95 cursor-pointer' : 'cursor-default'
                      }`}
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-current inline-block opacity-70" />
                      {tenWeekBadgeLabel(tw.missingCount, tw.weeks.length)}
                    </button>
                    {isOpen && missingWeeks.length > 0 && (
                      <div className="mt-2 rounded-xl border border-slate-200 overflow-hidden">
                        <MissingWeeksList weeks={missingWeeks} />
                      </div>
                    )}
                  </>
                )}
                {(row.isDue || isDismissed) && (
                  <div className="flex gap-2 mt-3">
                    {row.isDue && !isDismissed && (
                      <>
                        {remindedIds.has(row.cellId) ? (
                          <span className="text-xs px-2.5 py-1 rounded-lg text-emerald-600 font-semibold">✓ Reminded</span>
                        ) : (
                          <button
                            type="button"
                            disabled={remindingIds.has(row.cellId)}
                            onClick={() => remindLeader(row)}
                            className="text-xs px-2.5 py-1 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-100 transition-colors font-medium disabled:opacity-50"
                          >
                            {remindingIds.has(row.cellId) ? 'Sending…' : 'Remind'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onDismiss?.(row.cellId)}
                          className="text-xs px-2.5 py-1 rounded-lg border border-amber-200 text-amber-700 hover:bg-amber-50 transition-colors font-medium"
                        >
                          Dismiss
                        </button>
                      </>
                    )}
                    {isDismissed && (
                      <button
                        type="button"
                        onClick={() => onUndismiss?.(row.cellId)}
                        className="text-xs px-2.5 py-1 rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-100 transition-colors font-medium"
                      >
                        Undo
                      </button>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
        </>
      )}
    </div>
  )
}

const TEN_WEEK_COUNT = 10

function tenWeekBadgeStyle(missingCount) {
  if (missingCount === 0) return 'text-emerald-700 bg-emerald-50 border-emerald-100'
  if (missingCount <= 2) return 'text-amber-700 bg-amber-50 border-amber-200'
  return 'text-red-700 bg-red-50 border-red-200'
}

// Counts come from the weeks actually tracked for that cell (a new cell has fewer).
function tenWeekBadgeLabel(missingCount, tracked) {
  if (!tracked) return 'New cell'
  if (missingCount === 0) return `${tracked}/${tracked} Submitted`
  if (missingCount <= 2) return `${missingCount} of ${tracked} Missing`
  return `${missingCount}/${tracked} Missing — Action Required`
}

/** "Missing (Last 10 Wks)" — the widest window any listed cell is tracked over. */
function trackedHeader(byCellId) {
  const n = Math.max(0, ...[...byCellId.values()].map((r) => r.weeks.length))
  return n ? `Missing (Last ${n} Wk${n === 1 ? '' : 's'})` : 'Missing Weeks'
}

export function CellWeeklyTrendsChart({ chartData }) {
  if (!chartData?.length) {
    return (
      <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-5">
        <p className="text-sm font-bold text-slate-800">Weekly Attendance Trends</p>
        <p className="text-sm text-slate-400 mt-2">Not enough data to chart yet.</p>
      </div>
    )
  }

  // Month lives in a header instead of repeating on every tick (formatWeekDayRangeShort
  // already inlines it for the rare tick that itself crosses a month boundary).
  const monthLabel = monthSpanLabel(chartData.map((d) => d.weekStart))

  return (
    <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-5">
      <div className="flex items-baseline justify-between gap-2 flex-wrap">
        <p className="text-sm font-bold text-slate-800">Weekly Attendance Trends</p>
        {monthLabel && <p className="text-xs font-semibold text-slate-500">{monthLabel}</p>}
      </div>
      <p className="text-xs text-slate-400 mt-0.5 mb-5">Total attendance across all cells · last 6 weeks</p>
      <ResponsiveContainer width="100%" height={260}>
        <LineChart data={chartData} margin={{ bottom: 4 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
          <XAxis
            dataKey="weekLabelShort"
            tick={{ fontSize: 10, fill: '#94a3b8' }}
            axisLine={false}
            tickLine={false}
            height={24}
          />
          <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} allowDecimals={false} axisLine={false} tickLine={false} />
          <Tooltip
            contentStyle={{ fontSize: 12, borderRadius: 12, border: '1px solid #e2e8f0', boxShadow: '0 4px 12px rgba(0,0,0,0.08)' }}
            labelFormatter={(_, payload) => payload?.[0]?.payload?.weekLabel || ''}
          />
          <Line
            type="monotone"
            dataKey="total"
            name="Total Attendance"
            stroke={TREND_LINE_COLOR}
            strokeWidth={2.5}
            dot={{ r: 3, fill: TREND_LINE_COLOR }}
            activeDot={{ r: 5 }}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}

export function DirectorDashboardCellWidgets({ userProfile }) {
  const [cellGroups, setCellGroups] = useState([])
  const [latestReports, setLatestCellReports] = useState([])
  const [historyReports, setHistoryReports] = useState([])
  const [loading, setLoading] = useState(true)
  const [scrollToTable, setScrollToTable] = useState(false)
  const [remindingIds, setRemindingIds] = useState(new Set())
  const [remindedIds, setRemindedIds] = useState(new Set())
  const [reminderToast, setReminderToast] = useState(null)

  // Today's date, re-read every minute so a dashboard left open across midnight
  // (e.g. Saturday → Sunday) rolls into the new Sun–Sat week by itself.
  const [todayISO, setTodayISO] = useState(() => format(new Date(), 'yyyy-MM-dd'))
  useEffect(() => {
    const t = setInterval(() => setTodayISO(format(new Date(), 'yyyy-MM-dd')), 60_000)
    return () => clearInterval(t)
  }, [])
  const weekStartDate = useMemo(() => cellWeekStart(parseISO(todayISO)), [todayISO])
  const weekKey = format(weekStartDate, 'yyyy-MM-dd')
  const storageKey = `cell_alerts_dismissed_${weekKey}`

  const [dismissedIds, setDismissedIds] = useState(() => {
    try { return new Set(JSON.parse(localStorage.getItem(`cell_alerts_dismissed_${format(cellWeekStart(new Date()), 'yyyy-MM-dd')}`) || '[]')) }
    catch { return new Set() }
  })
  useEffect(() => {
    try { setDismissedIds(new Set(JSON.parse(localStorage.getItem(storageKey) || '[]'))) }
    catch { setDismissedIds(new Set()) }
  }, [storageKey])

  useEffect(() => {
    getCellGroups(CELL_DEPARTMENT).then((g) => setCellGroups(g || [])).catch(() => setCellGroups([]))
  }, [])

  // Live: a leader submitting (or editing) a report updates the banner, the status
  // row and the 10-week badge together, without a refresh. 1000, not 500 — the
  // 10-week compliance table needs enough history for every cell across 10 weeks.
  useEffect(() => subscribeLatestCellReports(1000, (reports) => {
    setLatestCellReports(reports)
    setLoading(false)
  }, () => {
    setLatestCellReports([])
    setLoading(false)
  }), [])

  // The weekly archive (cell_report_history) too — the Reports tab reads both, so a
  // week it shows as Submitted from the archive is Submitted here as well.
  useEffect(() => {
    let alive = true
    getCellReportHistory({ limitCount: 400 })
      .then((h) => { if (alive) setHistoryReports((h || []).map((r) => ({ ...r, _archived: true }))) })
      .catch(() => { if (alive) setHistoryReports([]) })
    return () => { alive = false }
  }, [])

  const isFounder = isFounderUser(userProfile) || userProfile?.role === ROLES.FOUNDER

  const visibleGroups = useMemo(
    () => filterCellGroupsForDirectorView(cellGroups, userProfile),
    [cellGroups, userProfile]
  )
  // Cells on break file no reports: left out of this week's status table, the
  // missing-reports banner and the 10-week compliance badges (their past reports
  // still count in the attendance trend chart below).
  const reportingGroups = useMemo(() => visibleGroups.filter((g) => !isCellOnBreak(g)), [visibleGroups])

  // One report per cell per Sun–Sat week — the same rule as the Reports tab
  // (utils/cellWeek buildCellWeekReportMap), for the banner, status table,
  // 10-week badges and trend chart alike.
  const reportsByCellWeek = useMemo(
    () => buildCellWeekReportMap([...historyReports, ...latestReports], cellGroups),
    [historyReports, latestReports, cellGroups]
  )
  const reportFor = useCallback((cell, wk) => reportsByCellWeek.get(cell.id)?.get(wk) || null, [reportsByCellWeek])

  const rows = useMemo(() => {
    return reportingGroups.map((cell) => {
      const expectedDate = computeMeetingDateISO(cell.meetingDay, weekStartDate)
      // Any real report dated inside this Sun–Sat week counts — same week rule as the
      // 10-week badges and the chart, so a cell that met on a different day than its
      // configured meetingDay isn't shown as not-submitted. Doc ID first, then the
      // logical cellId for legacy reports.
      const hit = reportFor(cell, weekKey)
      const submitted = isRealCellReportSubmission(hit)
      const isDue = !submitted && !!expectedDate && expectedDate < todayISO
      const isMeetingToday = !submitted && !!expectedDate && expectedDate === todayISO
      return {
        cellId: cell.id,
        cellName: cell.cellName || 'Unnamed',
        leaderName: cell.leader || '',
        expectedDate,
        submitted,
        isDue,
        isMeetingToday,
      }
    })
  }, [reportingGroups, reportFor, weekStartDate, weekKey, todayISO])

  const dismissAlert = useCallback((cellId) => {
    setDismissedIds((prev) => {
      const next = new Set(prev)
      next.add(cellId)
      localStorage.setItem(storageKey, JSON.stringify([...next]))
      return next
    })
  }, [storageKey])

  const undismissAlert = useCallback((cellId) => {
    setDismissedIds((prev) => {
      const next = new Set(prev)
      next.delete(cellId)
      localStorage.setItem(storageKey, JSON.stringify([...next]))
      return next
    })
  }, [storageKey])

  const missingCount = useMemo(
    () => rows.filter((r) => r.isDue && !dismissedIds.has(r.cellId)).length,
    [rows, dismissedIds]
  )

  // Sum attendance across every visible cell (not just a capped subset) so the
  // trend reflects the whole department's total, per the director's request.
  // Bucketed by the report's own week (buildReportsByCellWeek), not a guessed
  // expected date — a cell with no/wrong meetingDay configured, or one that met
  // on an unusual day, was otherwise silently counted as 0 for that week.
  const chartData = useMemo(() => {
    const weeks = [5, 4, 3, 2, 1, 0].map((i) => subWeeks(weekStartDate, i))
    return weeks.map((ws) => {
      const wk = format(ws, 'yyyy-MM-dd')
      const total = visibleGroups.reduce((sum, cell) => {
        const r = reportFor(cell, wk)
        return sum + totalAttendanceFromCellReport(r)
      }, 0)
      return { weekLabel: formatWeekRangeLabel(ws), weekLabelShort: formatWeekDayRangeShort(ws), weekStart: wk, total }
    })
  }, [reportFor, visibleGroups, weekStartDate])

  // Compliance over the last 10 *completed* weeks — deliberately excludes the
  // current in-progress week (which MissingCellReportsTable above already covers
  // via isDue/isMeetingToday), so a cell isn't flagged "missing" for a meeting
  // that hasn't happened yet.
  const tenWeekRows = useMemo(() => {
    const tenWeeks = Array.from({ length: TEN_WEEK_COUNT }, (_, i) => subWeeks(weekStartDate, TEN_WEEK_COUNT - i))
    return reportingGroups.map((cell) => {
      // Only weeks the cell existed for (a week ending before it was created isn't "missing").
      const created = toLocalDateISO(cell.createdAt)
      const weeks = tenWeeks
        .filter((ws) => !created || format(addDays(ws, 6), 'yyyy-MM-dd') >= created)
        .map((ws) => {
          const wk = format(ws, 'yyyy-MM-dd')
          const hit = reportFor(cell, wk)
          return { weekStart: wk, submitted: isRealCellReportSubmission(hit) }
        })
      return {
        cellId: cell.id,
        cellName: cell.cellName || 'Unnamed',
        leaderName: cell.leader || '',
        weeks,
        missingCount: weeks.filter((w) => !w.submitted).length,
      }
    })
  }, [reportingGroups, reportFor, weekStartDate])

  const tenWeekByCellId = useMemo(
    () => new Map(tenWeekRows.map((r) => [r.cellId, r])),
    [tenWeekRows]
  )

  const remindLeader = useCallback(async (row) => {
    if (!row?.cellId || remindingIds.has(row.cellId)) return
    setRemindingIds((prev) => new Set([...prev, row.cellId]))
    try {
      await createCellReportReminder({
        cellId:       row.cellId,
        cellName:     row.cellName,
        expectedDate: row.expectedDate,
        leaderName:   row.leaderName,
        sentBy:       userProfile?.email || '',
        sentByName:   userProfile?.displayName || userProfile?.name || userProfile?.email || 'A Director',
      })
      setRemindedIds((prev) => new Set([...prev, row.cellId]))
      setReminderToast({ type: 'success', msg: `Reminder sent to ${row.leaderName || row.cellName}` })
    } catch (e) {
      console.error('Send cell report reminder error', e)
      setReminderToast({ type: 'error', msg: `Failed to send reminder to ${row.leaderName || row.cellName}. Please try again.` })
    } finally {
      setRemindingIds((prev) => { const s = new Set(prev); s.delete(row.cellId); return s })
      setTimeout(() => setReminderToast(null), 3500)
    }
  }, [remindingIds, userProfile])

  const onOpenDetails = useCallback(() => {
    setScrollToTable(true)
    setTimeout(() => {
      const el = document.getElementById('missing-cell-reports-table')
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 50)
  }, [])

  useEffect(() => {
    if (!scrollToTable) return
    const t = setTimeout(() => setScrollToTable(false), 2000)
    return () => clearTimeout(t)
  }, [scrollToTable])

  if (!canSeeCellDirectorDashboard(userProfile)) return null
  if (!loading && visibleGroups.length === 0 && !isFounder) return null

  return (
    <div className="space-y-4">
      {reminderToast && (
        <div className={`fixed top-4 right-4 z-50 px-5 py-3 rounded-2xl text-white shadow-xl text-sm font-semibold ${
          reminderToast.type === 'error' ? 'bg-red-500' : 'bg-emerald-500'
        }`}>
          {reminderToast.msg}
        </div>
      )}
      {!loading && (
        <AlertPanelCellReports missingCount={missingCount} submittedCount={rows.filter((r) => r.submitted).length} totalCount={rows.length} onOpenDetails={onOpenDetails} />
      )}
      <div id="missing-cell-reports-table">
        <MissingCellReportsTable
          rows={rows}
          tenWeekByCellId={tenWeekByCellId}
          loading={loading}
          remindLeader={remindLeader}
          remindingIds={remindingIds}
          remindedIds={remindedIds}
          dismissedIds={dismissedIds}
          onDismiss={dismissAlert}
          onUndismiss={undismissAlert}
        />
      </div>
      <CellWeeklyTrendsChart chartData={chartData} />
    </div>
  )
}

export function CellMemberGrowthChart({ cellMemberData }) {
  if (!cellMemberData || cellMemberData.length === 0) {
    return (
      <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-5">
        <p className="text-sm text-slate-400 text-center">No cell data available.</p>
      </div>
    )
  }
  return (
    <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-5">
      <p className="text-sm font-bold text-slate-800">Active Members per Cell</p>
      <p className="text-xs text-slate-400 mt-0.5 mb-5">Active members vs. this week's meeting attendance, per cell</p>
      <ResponsiveContainer width="100%" height={220}>
        <BarChart data={cellMemberData} margin={{ top: 4, right: 8, left: -16, bottom: 4 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
          <XAxis dataKey="cellName" tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
          <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} allowDecimals={false} axisLine={false} tickLine={false} />
          <Tooltip
            contentStyle={{ fontSize: 12, borderRadius: 12, border: '1px solid #e2e8f0', boxShadow: '0 4px 12px rgba(0,0,0,0.08)' }}
          />
          <Legend wrapperStyle={{ fontSize: 12 }} />
          <Bar dataKey="memberCount" name="Active Members" fill="#6366f1" radius={[6, 6, 0, 0]} />
          <Bar dataKey="attended" name="Attended This Week" fill="#10b981" radius={[6, 6, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}

export default DirectorDashboardCellWidgets

import { Fragment, useEffect, useMemo, useState, useCallback } from 'react'
import { useAuth } from '../context/AuthContext'
import { format as formatDateFns } from 'date-fns'
import {
  getCellGroups,
  getCellReportHistory,
  getCellReportsByCell,
  getCellReportAttendees,
  getMidweekSessionData,
  getMidweekPrayerPoints,
  getLatestCellReports,
  getCellGroupMembers,
  getProgramLogsByCellAndDate,
  deleteCellReportFull,
} from '../services/firestore'
import { isCellLeaderInPositions } from '../utils/cellReportPermissions'
import { isRealCellReportSubmission, buildCellWeekReportMap, computeMeetingDateISO, cellReportHasContent } from '../utils/cellWeek'
import { getDepartmentRole } from '../utils/access'
import { formatDisplayDate, formatDMYTime, computeDurationMinutes, formatMeetingTimeRange, formatTime12h, addMinutesToTime } from '../utils/date'
import { AnimatePresence, motion } from 'framer-motion'
import { Download, Trash2 } from 'lucide-react'
import EditReportSheet from './cell/EditReportSheet'
import BackButton from '../components/BackButton'

const CELL_DEPARTMENT = 'Cell'

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Sunday-anchored (Sun–Sat) start-of-week key (YYYY-MM-DD) for a meeting
 *  date — the same week band the Hub's Cell Report Status uses (utils/cellWeek). */
function weekStartKey(dateISO) {
  if (!dateISO) return null
  const d = new Date(String(dateISO).slice(0, 10) + 'T00:00:00')
  if (Number.isNaN(d.getTime())) return null
  d.setDate(d.getDate() - d.getDay())
  const yyyy = d.getFullYear()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

/** "19/07/2026 – 25/07/2026" (DD/MM/YYYY) */
function formatWeekRange(weekStartISO) {
  if (!weekStartISO) return 'Unknown'
  const start = new Date(`${weekStartISO}T00:00:00`)
  if (Number.isNaN(start.getTime())) return 'Unknown'
  const end = new Date(start)
  end.setDate(start.getDate() + 6)
  const opts = { day: '2-digit', month: '2-digit', year: 'numeric' }
  return `${start.toLocaleDateString('en-IN', opts)} – ${end.toLocaleDateString('en-IN', opts)}`
}

// Colour system shared by the month divider and each week band's "Cells
// Submitted" badge — a week/month's compliance is scored as a plain
// percentage (submitted ÷ possible), then bucketed the same way regardless of
// how many weeks that period actually has: 100% is "high" (10/10 style),
// 60–99% is "medium" (6-9/10), below 60% is "low" (<6/10).
function submissionTier(pct) {
  if (pct >= 100) return 'high'
  if (pct >= 60) return 'medium'
  return 'low'
}

const TIER_STYLES = {
  high:   { badgeCls: 'text-emerald-700 bg-emerald-50 border-emerald-100', barBg: 'bg-emerald-500', rowBg: 'bg-emerald-50/30',  borderColor: 'border-emerald-300' },
  medium: { badgeCls: 'text-amber-700 bg-amber-50 border-amber-100',       barBg: 'bg-amber-500',   rowBg: 'bg-amber-50/30',    borderColor: 'border-amber-300' },
  low:    { badgeCls: 'text-rose-700 bg-rose-50 border-rose-100',          barBg: 'bg-rose-500',    rowBg: 'bg-rose-50/30',     borderColor: 'border-rose-300' },
}

function formatDuration(minutes) {
  if (minutes == null || Number.isNaN(Number(minutes))) return '—'
  const m = Number(minutes)
  if (m < 60) return `${m} min`
  const h   = Math.floor(m / 60)
  const rem = m % 60
  return rem ? `${h}h ${rem}m` : `${h}h`
}

/** Sum segment durations defensively — some sources store durationMinutes as a string. */
function sumSegmentMinutes(segments) {
  if (!Array.isArray(segments)) return 0
  return segments.reduce((s, t) => s + (parseInt(t?.durationMinutes, 10) || 0), 0)
}

// Explicit startTime/endTime (set via the report entry form's time pickers) is the
// most trustworthy duration signal there is — a leader entered it directly, no
// segment-log inference needed. Prefer it everywhere a row's duration is shown;
// fall back to whatever legacy meetingDurationMinutes value the row already has
// for older reports that predate the time-picker fields.
function effectiveDurationMinutes(row) {
  if (row?.startTime && row?.endTime) {
    const m = computeDurationMinutes(row.startTime, row.endTime)
    if (m != null) return m
  }
  const legacy = Number(row?.meetingDurationMinutes)
  return Number.isFinite(legacy) && legacy > 0 ? legacy : null
}

function getInitials(name) {
  return String(name || '')
    .split(' ')
    .slice(0, 2)
    .map((w) => w[0] || '')
    .join('')
    .toUpperCase()
}

// A cell_reports doc gets auto-created (all-zero) the moment a leader opens the Cell
// Report page or Edit sheet for a week — before any real attendance is entered (see
// CellReport.jsx's createCellReport call and updateCellReportFull's find-or-create
// step). The weekly archive Cloud Function then copies whatever exists into
// cell_report_history without checking for real content, so a doc existing is not
// the same thing as a leader having actually submitted a report. Treat a row as a
// real submission only if it carries some actual recorded content.
// Same rule as isRealCellReportSubmission: from CELL_REPORT_SUBMIT_STAMP_SINCE on, only
// a formal save (submittedAt) counts — attendance taps alone are a draft. Archives
// written before the archive job copied submittedAt (no such key) keep the content rule.
// One rule with the Hub's Cell Report Status (utils/cellWeek isRealCellReportSubmission).
function isRealSubmission(row) {
  return isRealCellReportSubmission(row)
}

// "Submitted" must mean the same thing everywhere a report can end up: real recorded
// content, full stop. It previously also required row.meetingFinalizedAt for live
// (not-yet-archived) rows — but that flag is only ever set by the Timer tab's "End
// Cell Meeting" button, a control most leaders never touch because it lives outside
// the Attendance tab where they actually finish the report. That mismatch is exactly
// why fully completed reports (real attendance, real duration) sat stuck on the amber
// "In Progress" badge: the data was there, the unrelated Timer flag just wasn't.
function reportStatus(row, currentWeekKey, todayISO) {
  if (isRealSubmission(row)) {
    return { label: 'Submitted', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' }
  }
  // A cell with no report this week (placeholder card) whose meeting hasn't come yet.
  if (row._placeholder && row.meetingDateISO >= todayISO) {
    return { label: 'Upcoming', cls: 'bg-slate-50 text-slate-500 border-slate-200' }
  }
  // Attendance was recorded but the leader never pressed Save — show the data as a
  // draft (Edit → Save submits it) rather than as an empty "Not Submitted".
  if (!row._placeholder && cellReportHasContent(row)) {
    return { label: 'Draft · Not Saved', cls: 'bg-amber-50 text-amber-700 border-amber-200' }
  }
  // Archived, a placeholder, or a blank draft left in a week that has ended.
  if (row._archived || row._placeholder || (currentWeekKey && weekStartKey(row.meetingDateISO) < currentWeekKey)) {
    return { label: 'Not Submitted', cls: 'bg-red-50 text-red-700 border-red-200' }
  }
  return { label: 'In Progress', cls: 'bg-amber-50 text-amber-700 border-amber-200' }
}

const STAT_ACCENTS = {
  indigo:  { bg: 'bg-indigo-50',  border: 'border-indigo-100',  blob: 'bg-indigo-400',  iconBg: 'bg-indigo-100',  value: 'text-indigo-700' },
  emerald: { bg: 'bg-emerald-50', border: 'border-emerald-100', blob: 'bg-emerald-400', iconBg: 'bg-emerald-100', value: 'text-emerald-700' },
  amber:   { bg: 'bg-amber-50',   border: 'border-amber-100',   blob: 'bg-amber-400',   iconBg: 'bg-amber-100',   value: 'text-amber-700' },
}

// Prefer the report's own explicit startTime/endTime (set via the report entry
// form's time pickers) — a leader entered it directly, no inference needed. Only
// fall back to cell_program_log's per-segment start timestamps (the Timer tab) for
// older reports from before the time-picker fields existed. Either way, synthesize
// real Date objects on the report's meeting date so formatClockTime works uniformly
// regardless of which source it came from.
async function getRowTiming(row) {
  if (row.startTime && row.endTime) {
    const dateStr = String(row.meetingDateISO || '').slice(0, 10)
    const toDateTime = (hhmm) => {
      const mMatch = /^(\d{1,2}):(\d{2})$/.exec(hhmm)
      if (!dateStr || !mMatch) return null
      return new Date(`${dateStr}T${mMatch[1].padStart(2, '0')}:${mMatch[2]}:00`)
    }
    return {
      startTime: toDateTime(row.startTime),
      endTime: toDateTime(row.endTime),
      durationMinutes: computeDurationMinutes(row.startTime, row.endTime),
    }
  }
  const logs = await getProgramLogsByCellAndDate(row.cellName, row.meetingDateISO).catch(() => [])
  if (logs.length < 2) {
    return { startTime: logs[0]?.startTime || null, endTime: null, durationMinutes: null }
  }
  const start = logs[0].startTime
  const end = logs[logs.length - 1].startTime
  const durationMinutes = Math.max(0, Math.round((end.getTime() - start.getTime()) / 60000))
  return { startTime: start, endTime: end, durationMinutes }
}

function formatClockTime(date) {
  return date ? formatDateFns(date, 'HH:mm') : '—'
}

function formatSubmittedAt(row) {
  const at = row.attendanceFinalizedAt || row.meetingFinalizedAt || row.createdAt
  return at ? formatDateFns(at, 'dd MMM yyyy, HH:mm') : '—'
}

// One combined single-A4-page executive summary — every cell group's key numbers
// for one week, side by side. Drawn natively with jsPDF/autoTable (like the rest of
// the app's exports) rather than rendered from HTML/@media print, so the page count
// and layout are deterministic regardless of what's on screen. Landscape (not
// portrait) — the grouped Attendance/Timing sub-columns need more horizontal room
// than a portrait page can give without cramming.
async function exportWeeklySummaryPDF(weekGroup) {
  const { jsPDF } = await import('jspdf')
  const autoTableModule = await import('jspdf-autotable')
  const autoTable = autoTableModule.default || autoTableModule

  const rows = [...weekGroup.rows].sort((a, b) => (a.cellName || '').localeCompare(b.cellName || ''))

  // Fetch each cell's real segment-log timing in parallel — this is the fix for the
  // duration-always-0 bug (see getRowTiming above).
  const timings = await Promise.all(rows.map(getRowTiming))

  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
  const pageWidth = doc.internal.pageSize.getWidth()
  const margin = 10

  doc.setFontSize(14)
  doc.setFont(undefined, 'bold')
  doc.text('River Of Life Church — Cell Ministry Weekly Summary', margin, 15)
  doc.setFont(undefined, 'normal')
  doc.setFontSize(9)
  doc.setTextColor(90)
  doc.text(`Week of ${weekGroup.label}`, margin, 21)
  doc.text(`Generated ${formatDMYTime(new Date())}`, pageWidth - margin, 21, { align: 'right' })
  doc.setTextColor(0)

  const body = rows.map((r, i) => {
    const t = timings[i]
    return [
      r.cellName || '—',
      String(Number(r.membersAttended) || 0),
      String(Number(r.visitors) || 0),
      String(Number(r.children) || 0),
      String(Number(r.totalAttendance) || 0),
      formatClockTime(t.startTime),
      formatClockTime(t.endTime),
      formatDuration(t.durationMinutes),
      reportStatus(r).label,
      formatSubmittedAt(r),
    ]
  })

  const totals = rows.reduce(
    (acc, r) => ({
      members: acc.members + (Number(r.membersAttended) || 0),
      visitors: acc.visitors + (Number(r.visitors) || 0),
      kids: acc.kids + (Number(r.children) || 0),
      total: acc.total + (Number(r.totalAttendance) || 0),
    }),
    { members: 0, visitors: 0, kids: 0, total: 0 }
  )
  const validDurations = timings.map((t) => t.durationMinutes).filter((m) => m != null)
  const avgDuration = validDurations.length
    ? Math.round(validDurations.reduce((s, m) => s + m, 0) / validDurations.length)
    : null

  autoTable(doc, {
    startY: 26,
    margin: { left: margin, right: margin, bottom: margin },
    head: [
      [
        { content: 'Cell Group', rowSpan: 2, styles: { valign: 'middle' } },
        { content: 'Attendance', colSpan: 4, styles: { halign: 'center' } },
        { content: 'Timing', colSpan: 3, styles: { halign: 'center' } },
        { content: 'Status', rowSpan: 2, styles: { valign: 'middle' } },
        { content: 'Submitted', rowSpan: 2, styles: { valign: 'middle' } },
      ],
      ['Members', 'Visitors', 'Kids', 'Total', 'Start', 'End', 'Duration'],
    ],
    body,
    foot: [[
      `${rows.length} cell${rows.length === 1 ? '' : 's'}`,
      String(totals.members),
      String(totals.visitors),
      String(totals.kids),
      String(totals.total),
      '', '',
      avgDuration != null ? `avg ${formatDuration(avgDuration)}` : '—',
      '', '',
    ]],
    styles: { fontSize: 8.5, cellPadding: 1.8, valign: 'middle' },
    headStyles: { fillColor: [79, 70, 229], textColor: 255, fontStyle: 'bold', fontSize: 8.5, halign: 'center' },
    footStyles: { fillColor: [238, 242, 255], textColor: [30, 27, 75], fontStyle: 'bold', fontSize: 8.5 },
    columnStyles: {
      0: { cellWidth: 42 },
      1: { fontStyle: 'bold', halign: 'center' },
      2: { fontStyle: 'bold', halign: 'center' },
      3: { fontStyle: 'bold', halign: 'center' },
      4: { fontStyle: 'bold', halign: 'center', textColor: [79, 70, 229] },
      5: { halign: 'center' },
      6: { halign: 'center' },
      7: { fontStyle: 'bold', halign: 'center' },
      8: { halign: 'center' },
      9: { cellWidth: 32 },
    },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    theme: 'grid',
  })

  const weekFileTag = (weekGroup.key || 'week').replace(/-/g, '')
  doc.save(`ROL_Cell_Weekly_Summary_${weekFileTag}.pdf`)
}

// ── Root Component ────────────────────────────────────────────────────────────

export default function CellHistory({ embedded = false }) {
  const { userProfile } = useAuth()

  const [cellGroups, setCellGroups]       = useState([])
  const [cellGroupsLoaded, setCellGroupsLoaded] = useState(false)
  const [loading, setLoading]         = useState(true)
  const [history, setHistory]         = useState([])
  const [expandedId, setExpandedId]   = useState(null)
  // Clickable chips: per-week Submitted / Pending filter and attendance sort, and a
  // cell filter from the Top Performing Cell card.
  const [weekFilter, setWeekFilter]   = useState({}) // weekKey → 'submitted' | 'pending'
  const [weekSort, setWeekSort]       = useState({}) // weekKey → true (by attendance)
  const [cellFilter, setCellFilter]   = useState(null) // { id, name }

  const isDirector = useMemo(() => {
    if (!userProfile) return false
    if (userProfile.globalRole === 'FOUNDER' || userProfile.role === 'FOUNDER') return true
    // getDepartmentRole checks positions[] for a Cell-specific entry before ever
    // touching the top-level role/department fields, so a Director of an unrelated
    // department (e.g. a Cell Leader who is also River Kids Director) can't be
    // misread as a Cell Director just because those flat fields happen to line up.
    return getDepartmentRole(userProfile, 'Cell') === 'DIRECTOR'
  }, [userProfile])

  const isLeader = useMemo(() => isCellLeaderInPositions(userProfile), [userProfile])

  const [editRow, setEditRow]       = useState(null)
  const [isNewEntry, setIsNewEntry] = useState(false)

  const handleSaved = useCallback((updatedRow) => {
    setHistory((prev) => {
      const exists = prev.some(
        (h) => h.cellId === updatedRow.cellId && h.meetingDateISO === updatedRow.meetingDateISO
      )
      if (exists) {
        return prev.map((h) =>
          h.cellId === updatedRow.cellId && h.meetingDateISO === updatedRow.meetingDateISO
            ? { ...h, ...updatedRow }
            : h
        )
      }
      return [updatedRow, ...prev]
    })
  }, [])

  // Delete confirmation — a controlled modal (below) instead of window.confirm/alert,
  // which broke the app's design system with a native browser popup.
  const [reportToDelete, setReportToDelete] = useState(null)
  const [deleting, setDeleting]             = useState(false)
  const [deleteError, setDeleteError]       = useState(null)

  const requestDelete = useCallback((row) => {
    setDeleteError(null)
    setReportToDelete(row)
  }, [])

  const cancelDelete = useCallback(() => {
    if (deleting) return
    setReportToDelete(null)
    setDeleteError(null)
  }, [deleting])

  const confirmDelete = useCallback(async () => {
    if (!reportToDelete || deleting) return
    setDeleting(true)
    setDeleteError(null)
    try {
      await deleteCellReportFull(reportToDelete)
      setHistory((prev) =>
        prev.filter((h) => !(h.cellId === reportToDelete.cellId && h.meetingDateISO === reportToDelete.meetingDateISO))
      )
      setReportToDelete(null)
    } catch {
      setDeleteError('Could not delete. Please try again.')
    } finally {
      setDeleting(false)
    }
  }, [reportToDelete, deleting])

  // Load cell groups (needed to resolve linked cell + leader names)
  useEffect(() => {
    getCellGroups(CELL_DEPARTMENT)
      .then(setCellGroups)
      .catch(() => setCellGroups([]))
      .finally(() => setCellGroupsLoaded(true))
  }, [])

  // Resolve leader's linked cell ID from profile
  const linkedCellId = useMemo(() => {
    if (!userProfile) return null
    const fromProfile = String(userProfile.cellGroupId || userProfile.cellId || '').trim()
    if (fromProfile && cellGroups.length) {
      const hit = cellGroups.find(
        (g) => String(g.id || '') === fromProfile || String(g.cellId || '') === fromProfile
      )
      if (hit) return hit.id
    }
    const name = String(userProfile.cellGroup || '').trim()
    if (name && cellGroups.length) {
      const match = cellGroups.find(
        (g) => String(g.cellName || '').trim().toLowerCase() === name.toLowerCase()
      )
      return match?.id || null
    }
    return null
  }, [userProfile, cellGroups])

  const canEditRow = useCallback(
    (row) => isDirector || (isLeader && row.cellId === linkedCellId),
    [isDirector, isLeader, linkedCellId]
  )

  // cellId → leader name, so report cards can show who led each meeting
  const cellLeaderById = useMemo(() => {
    const map = {}
    cellGroups.forEach((g) => { map[g.id] = g.leader || '' })
    return map
  }, [cellGroups])

  // Load history (archived) + live (current-week) reports, merged
  useEffect(() => {
    if (!userProfile) return
    // For leaders, wait until cellGroups has loaded so linkedCellId is resolved.
    // Without this guard the effect fires immediately with linkedCellId=null and
    // shows a false "no records" state before the groups arrive.
    if (!isDirector && !cellGroupsLoaded) return
    let alive = true
    setLoading(true)
    ;(async () => {
      try {
        let historyList = []
        let liveList = []

        if (isDirector) {
          ;[historyList, liveList] = await Promise.all([
            // Same depth as the Hub's Cell Report Status (10+ weeks for every cell).
            getCellReportHistory({ limitCount: 400 }),
            getLatestCellReports(1000),
          ])
        } else {
          if (!linkedCellId) { if (alive) { setHistory([]); setLoading(false) } return }
          ;[historyList, liveList] = await Promise.all([
            getCellReportHistory({ cellId: linkedCellId, limitCount: 200 }),
            getCellReportsByCell(linkedCellId),
          ])
        }

        // Live and archived copies of one week are merged per cell below
        // (buildCellWeekReportMap) — the live doc wins when it holds the submission.
        const recentISO = formatDateFns(new Date(Date.now() - 14 * 86400000), 'yyyy-MM-dd')

        // Live (not-yet-archived) reports have no top-level duration field of their
        // own — the segment timer writes straight to cell_midweek_sessions and only
        // updateCellReportFull's history-patch step ever back-fills meetingDurationMinutes,
        // which only runs once a doc exists in cell_report_history. So the current week's
        // duration is looked up here by summing that session's segments directly, instead
        // of defaulting to null (which the Segment Timings card previously read as 0 min).
        const liveHistory = await Promise.all(
          liveList
            .filter((r) => String(r.reportDate || '').slice(0, 10))
            .map(async (r) => {
              const dateStr = String(r.reportDate || '').slice(0, 10)
              let meetingDurationMinutes = null
              // Explicit start/end times mean we already know the duration — skip the
              // extra segment-summing fetch entirely.
              if (r.startTime && r.endTime) {
                meetingDurationMinutes = computeDurationMinutes(r.startTime, r.endTime)
              } else if (r.cellId && dateStr >= recentISO) {
                // Only recent weeks — older ones take the duration from their archive copy.
                try {
                  const session = await getMidweekSessionData(r.cellId, dateStr)
                  if (session?.segmentTimings) meetingDurationMinutes = sumSegmentMinutes(session.segmentTimings)
                } catch {
                  // duration is a nice-to-have — leave null on failure
                }
              }
              return {
                id: r.id,
                cellId: r.cellId,
                cellName: r.cellName,
                meetingDateISO: dateStr,
                meetingDay: r.meetingDay || '',
                membersAttended: r.membersAttended || 0,
                visitors: r.visitors || 0,
                children: r.children || 0,
                visitorsList: Array.isArray(r.visitorsList) ? r.visitorsList : [],
                childrenList: Array.isArray(r.childrenList) ? r.childrenList : [],
                totalAttendance: (r.membersAttended || 0) + (r.visitors || 0) + (r.children || 0),
                startTime: r.startTime || '',
                endTime: r.endTime || '',
                meetingDurationMinutes,
                programList: [],
                createdAt: r.createdAt || null,
                attendanceFinalizedAt: r.attendanceFinalizedAt || null,
                meetingFinalizedAt: r.meetingFinalizedAt || null,
                submittedAt: r.submittedAt || null,
                _archived: false,
              }
            })
        )

        const archivedHistory = historyList.map((h) => ({ ...h, _archived: true }))

        if (alive) setHistory([...archivedHistory, ...liveHistory])
      } catch (e) {
        console.error('[CellHistory] Failed to load reports:', e)
        if (alive) setHistory([])
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => { alive = false }
  }, [userProfile, isDirector, linkedCellId, cellGroupsLoaded])

  // One report per cell per Sun–Sat week (the Hub's rule), newest first.
  const weekReportMap = useMemo(() => buildCellWeekReportMap(history, cellGroups), [history, cellGroups])
  const sorted = useMemo(
    () => [...weekReportMap.values()].flatMap((byWeek) => [...byWeek.values()])
      .sort((a, b) => (b.meetingDateISO || '').localeCompare(a.meetingDateISO || '')),
    [weekReportMap]
  )

  const todayISO = useMemo(() => formatDateFns(new Date(), 'yyyy-MM-dd'), [])
  const currentWeekKey = useMemo(() => weekStartKey(todayISO), [todayISO])

  // Cells that should have a card every week: all active cells (Director) or the
  // leader's own cell.
  const scheduledCells = useMemo(() => {
    const active = cellGroups.filter((g) => g.status !== 'inactive')
    return isDirector ? active : active.filter((g) => g.id === linkedCellId)
  }, [cellGroups, isDirector, linkedCellId])

  // Active cell count — denominator for each week's "Cells Submitted" compliance badge
  const totalActiveCells = useMemo(
    () => cellGroups.filter((g) => g.status !== 'inactive').length,
    [cellGroups]
  )

  // Group every report into its Sunday–Saturday week, newest week first, each
  // carrying its own quick-analysis numbers for the per-week header badges.
  const weekGroups = useMemo(() => {
    const map = new Map()
    sorted.forEach((row) => {
      const key = weekStartKey(row.meetingDateISO)
      if (!key) return
      if (!map.has(key)) map.set(key, [])
      map.get(key).push(row)
    })
    // Every scheduled cell gets exactly one card per week: its report, else a
    // "Not Submitted" / "Upcoming" card on its meeting day (cells created after
    // the week are skipped).
    const createdISO = (g) => {
      const c = g.createdAt?.toDate ? g.createdAt.toDate() : g.createdAt ? new Date(g.createdAt) : null
      return c && !isNaN(c.getTime()) ? formatDateFns(c, 'yyyy-MM-dd') : ''
    }
    map.forEach((rows, key) => {
      const weekEnd = formatDateFns(new Date(new Date(`${key}T00:00:00`).getTime() + 6 * 86400000), 'yyyy-MM-dd')
      const have = new Set(rows.map((r) => r.groupId || r.cellId))
      scheduledCells.forEach((g) => {
        if (have.has(g.id)) return
        const created = createdISO(g)
        if (created && created > weekEnd) return
        rows.push({
          id: `scheduled_${key}_${g.id}`, cellId: g.id, groupId: g.id, cellName: g.cellName || 'Unnamed',
          meetingDateISO: computeMeetingDateISO(g.meetingDay, new Date(`${key}T00:00:00`)),
          membersAttended: 0, visitors: 0, children: 0, totalAttendance: 0, _placeholder: true,
        })
      })
    })
    return [...map.entries()]
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([key, rows]) => {
        // Only rows with real content count toward compliance — a blank auto-created
        // doc existing for a cell isn't the same as that cell having submitted.
        const cellsSubmitted = new Set(
          rows.filter(isRealSubmission).map((r) => r.cellId).filter(Boolean)
        ).size
        const totalAttendance = rows.reduce((s, r) => s + (Number(r.totalAttendance) || 0), 0)
        const durations = rows
          .map(effectiveDurationMinutes)
          .filter((m) => Number.isFinite(m) && m > 0)
        const avgDurationMinutes = durations.length
          ? durations.reduce((s, m) => s + m, 0) / durations.length
          : null
        // Bucketed by the week's own start date — a week straddling a month
        // boundary counts toward the month it starts in, which is close enough
        // for "which month am I scrolling through" at a glance.
        const startDate = new Date(`${key}T00:00:00`)
        return {
          key,
          rows,
          isCurrentWeek: key === currentWeekKey,
          label: formatWeekRange(key),
          monthKey: formatDateFns(startDate, 'yyyy-MM'),
          monthLabel: formatDateFns(startDate, 'MMMM yyyy'),
          cellsSubmitted,
          totalCells: totalActiveCells,
          totalAttendance,
          avgDurationMinutes,
        }
      })
  }, [sorted, currentWeekKey, totalActiveCells, scheduledCells])

  // Per-month compliance, aggregated across that month's own weeks — drives the
  // MonthDivider's colour/bar so months read consistently even though each
  // week's own badge is scored individually.
  const monthStats = useMemo(() => {
    const map = new Map()
    weekGroups.forEach((g) => {
      if (!map.has(g.monthKey)) map.set(g.monthKey, { label: g.monthLabel, submitted: 0, possible: 0 })
      const m = map.get(g.monthKey)
      m.submitted += g.cellsSubmitted
      m.possible += g.totalCells
    })
    map.forEach((m) => {
      m.pct = m.possible ? Math.round((m.submitted / m.possible) * 100) : 0
      m.tier = submissionTier(m.pct)
    })
    return map
  }, [weekGroups])

  // PDF export now happens per-week (icon button in each week's header band) rather
  // than one global "current week" button.
  const [exportingWeekKey, setExportingWeekKey] = useState(null)
  const handleExportWeekPDF = useCallback(async (group) => {
    if (!group || exportingWeekKey) return
    setExportingWeekKey(group.key)
    try {
      await exportWeeklySummaryPDF(group)
    } catch (e) {
      console.error('[CellHistory] Failed to export weekly PDF:', e)
      alert('Could not generate the PDF. Please try again.')
    } finally {
      setExportingWeekKey(null)
    }
  }, [exportingWeekKey])

  // Summary stats across every loaded report
  const stats = useMemo(() => {
    // Submitted reports only — blank / unsaved drafts aren't "reports submitted".
    const submittedRows = sorted.filter(isRealSubmission)
    if (submittedRows.length === 0) return null
    const totalReports = submittedRows.length
    const totalAttendanceSum = submittedRows.reduce((s, r) => s + (Number(r.totalAttendance) || 0), 0)
    const avgAttendance = totalAttendanceSum / totalReports

    // "Top Performing Cell" only makes sense when comparing across multiple
    // cells (director view) — a leader's history only ever contains their own
    // cell's reports, so that stat would trivially name their own cell every
    // time. Leaders instead get their single best-attended week.
    let topCell = null
    if (isDirector) {
      const byCell = new Map()
      submittedRows.forEach((r) => {
        const key = r.groupId || r.cellId || r.cellName
        if (!key) return
        if (!byCell.has(key)) byCell.set(key, { id: key, name: r.cellName || '—', sum: 0, count: 0 })
        const entry = byCell.get(key)
        entry.sum += Number(r.totalAttendance) || 0
        entry.count += 1
      })
      byCell.forEach((c) => {
        const avg = c.sum / c.count
        if (!topCell || avg > topCell.avg) topCell = { id: c.id, name: c.name, avg }
      })
    }

    let topWeek = null
    weekGroups.forEach((g) => {
      if (!topWeek || g.totalAttendance > topWeek.totalAttendance) {
        topWeek = { key: g.key, label: g.label, totalAttendance: g.totalAttendance }
      }
    })

    return { totalReports, avgAttendance, topCell, topWeek }
  }, [sorted, isDirector, weekGroups])

  const toggleExpand = useCallback((id) => {
    setExpandedId((prev) => (prev === id ? null : id))
  }, [])

  // Compact grid, sized to match Sunday Ministry's Reports tab density (its own
  // report tiles run 5-per-row) rather than the previous roomier 3-per-row cards.
  const renderGrid = (rows) => (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-2.5 items-start">
      {rows.map((row) => {
        const expanded = expandedId === row.id
        return (
          <Fragment key={row.id}>
            <ReportCard
              row={row}
              leaderName={cellLeaderById[row.groupId || row.cellId] || ''}
              status={reportStatus(row, currentWeekKey, todayISO)}
              expanded={expanded}
              onToggle={() => { if (!row._placeholder) toggleExpand(row.id) }}
              canEdit={!row._placeholder && canEditRow(row)}
              isDirector={isDirector && !row._placeholder}
              onEdit={() => { setIsNewEntry(false); setEditRow(row) }}
              onDelete={() => requestDelete(row)}
            />
            {expanded && (
              <div className="col-span-full bg-white rounded-2xl border border-indigo-200 shadow-sm shadow-indigo-50 overflow-hidden">
                <HistoryDetail row={row} />
              </div>
            )}
          </Fragment>
        )
      })}
    </div>
  )

  const statsRow = !loading && stats && (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
      <StatCard
        icon="📊"
        label="Average Attendance"
        value={stats.avgAttendance.toFixed(1)}
        sub="per cell meeting"
        accent={STAT_ACCENTS.indigo}
      />
      {isDirector ? (
        <StatCard
          icon="🏆"
          label="Top Performing Cell"
          value={stats.topCell?.name || '—'}
          sub={stats.topCell ? `${stats.topCell.avg.toFixed(1)} avg attendance · ${cellFilter?.id === stats.topCell.id ? 'tap to show all' : 'tap to show only this cell'}` : ''}
          accent={STAT_ACCENTS.emerald}
          active={!!stats.topCell && cellFilter?.id === stats.topCell.id}
          onClick={stats.topCell ? () => setCellFilter((f) => (f?.id === stats.topCell.id ? null : { id: stats.topCell.id, name: stats.topCell.name })) : undefined}
        />
      ) : (
        <StatCard
          icon="🏆"
          label="Best Week"
          value={stats.topWeek?.label || '—'}
          sub={stats.topWeek ? `${stats.topWeek.totalAttendance} attended · tap to go to the week` : ''}
          accent={STAT_ACCENTS.emerald}
          onClick={stats.topWeek ? () => document.getElementById(`cell-week-${stats.topWeek.key}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }) : undefined}
        />
      )}
      <StatCard
        icon="📋"
        label="Reports Submitted"
        value={stats.totalReports}
        sub="meetings recorded"
        accent={STAT_ACCENTS.amber}
      />
    </div>
  )

  const toggleWeekFilter = (key, kind) => setWeekFilter((m) => ({ ...m, [key]: m[key] === kind ? null : kind }))
  // The cards a week shows after its chip filter, the cell filter and the sort.
  const weekRows = (group) => {
    const wf = weekFilter[group.key]
    let rows = group.rows
    if (cellFilter) rows = rows.filter((r) => (r.groupId || r.cellId || r.cellName) === cellFilter.id)
    if (wf === 'submitted') rows = rows.filter(isRealSubmission)
    if (wf === 'pending') rows = rows.filter((r) => !isRealSubmission(r))
    if (weekSort[group.key]) rows = [...rows].sort((a, b) => (Number(b.totalAttendance) || 0) - (Number(a.totalAttendance) || 0))
    return rows
  }
  const cellFilterBar = cellFilter && (
    <div className="flex items-center gap-2 text-xs text-slate-600 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2">
      Showing only <b className="text-slate-800">{cellFilter.name}</b>
      <button type="button" onClick={() => setCellFilter(null)} className="ml-auto font-semibold text-emerald-700 hover:underline cursor-pointer">Show all cells</button>
    </div>
  )

  const weeklyContent = (() => {
    let lastMonthKey = null
    return (
      <div className="space-y-6">
        {cellFilterBar}
        {weekGroups.map((group) => {
          const weekPct = group.totalCells ? Math.round((group.cellsSubmitted / group.totalCells) * 100) : 0
          const weekTier = submissionTier(weekPct)
          const tierStyle = TIER_STYLES[weekTier]
          const bandClasses = `${tierStyle.rowBg} border-l-4 ${group.isCurrentWeek ? 'border-indigo-500' : tierStyle.borderColor}`
          const isExporting = exportingWeekKey === group.key
          const showMonthDivider = group.monthKey !== lastMonthKey
          lastMonthKey = group.monthKey
          const monthStat = monthStats.get(group.monthKey)
          const wf = weekFilter[group.key] || null
          return (
            <Fragment key={group.key}>
              {showMonthDivider && monthStat && (
                <MonthDivider label={monthStat.label} pct={monthStat.pct} tier={monthStat.tier} />
              )}
              <div id={`cell-week-${group.key}`} className="space-y-3 scroll-mt-4">
                <div className={`rounded-2xl px-4 py-3 flex flex-wrap items-center gap-2.5 ${bandClasses}`}>
                  <p className="text-sm font-black text-slate-800 uppercase tracking-wide whitespace-nowrap">
                    Week of {group.label}
                  </p>
                  {group.isCurrentWeek && (
                    <span className="text-[9px] font-bold text-indigo-600 bg-white border border-indigo-200 px-2 py-0.5 rounded-full whitespace-nowrap">
                      Current
                    </span>
                  )}

                  <div className="flex items-center gap-1.5 flex-wrap">
                    {/* Submitted (green) · still pending (orange): tap to show only those
                        cards in this week (tap again for all). Total Attendance sorts by attendance. */}
                    <button type="button" onClick={() => toggleWeekFilter(group.key, 'submitted')} aria-pressed={wf === 'submitted'}
                      title={wf === 'submitted' ? 'Show all cells' : `Show the ${group.cellsSubmitted} submitted`}
                      className={`min-w-[2.25rem] text-center text-lg font-black leading-none text-white bg-emerald-500 hover:bg-emerald-600 px-2.5 py-1.5 rounded-xl tabular-nums cursor-pointer transition-all ${wf === 'submitted' ? 'ring-2 ring-offset-1 ring-emerald-600' : ''}`}>
                      {group.cellsSubmitted}
                    </button>
                    {group.totalCells - group.cellsSubmitted > 0 && (
                      <button type="button" onClick={() => toggleWeekFilter(group.key, 'pending')} aria-pressed={wf === 'pending'}
                        title={wf === 'pending' ? 'Show all cells' : `Show the ${group.totalCells - group.cellsSubmitted} not submitted`}
                        className={`min-w-[2.25rem] text-center text-lg font-black leading-none text-white bg-orange-500 hover:bg-orange-600 px-2.5 py-1.5 rounded-xl tabular-nums cursor-pointer transition-all ${wf === 'pending' ? 'ring-2 ring-offset-1 ring-orange-600' : ''}`}>
                        {group.totalCells - group.cellsSubmitted}
                      </button>
                    )}
                    <button type="button" onClick={() => setWeekSort((m) => ({ ...m, [group.key]: !m[group.key] }))} aria-pressed={!!weekSort[group.key]}
                      title={weekSort[group.key] ? 'Back to date order' : 'Sort this week by attendance'}
                      className={`text-[10px] font-bold px-2 py-1 rounded-full whitespace-nowrap border cursor-pointer transition-colors ${weekSort[group.key] ? 'text-indigo-700 bg-indigo-50 border-indigo-300' : 'text-slate-600 bg-white/80 border-slate-200 hover:bg-white'}`}>
                      Total Attendance: {group.totalAttendance}{weekSort[group.key] ? ' ↓' : ''}
                    </button>
                    {group.avgDurationMinutes != null && (
                      <span className="text-[10px] font-bold text-slate-600 bg-white/80 border border-slate-200 px-2 py-1 rounded-full whitespace-nowrap cursor-default">
                        Avg Time: {formatDuration(Math.round(group.avgDurationMinutes))}
                      </span>
                    )}
                  </div>

                  <div className="flex-1" />

                  {isDirector && (
                    <button
                      type="button"
                      onClick={() => handleExportWeekPDF(group)}
                      disabled={isExporting}
                      title={`Download PDF summary for week of ${group.label}`}
                      className="flex items-center justify-center w-8 h-8 rounded-xl text-indigo-600 bg-white border border-indigo-200 hover:bg-indigo-50 disabled:opacity-50 transition-all flex-shrink-0"
                    >
                      {isExporting
                        ? <span className="w-3.5 h-3.5 border-2 border-indigo-300 border-t-indigo-600 rounded-full animate-spin" />
                        : <Download size={14} strokeWidth={2.5} />}
                    </button>
                  )}
                </div>
                {(() => {
                  const shown = weekRows(group)
                  return shown.length ? renderGrid(shown) : (
                    <p className="text-xs text-slate-400 px-1">No {wf === 'submitted' ? 'submitted' : wf === 'pending' ? 'pending' : ''} cards{cellFilter ? ` for ${cellFilter.name}` : ''} this week.</p>
                  )
                })()}
              </div>
            </Fragment>
          )
        })}
      </div>
    )
  })()

  const deleteModal = (
    <AnimatePresence>
      {reportToDelete && (
        <DeleteReportModal
          row={reportToDelete}
          deleting={deleting}
          error={deleteError}
          onCancel={cancelDelete}
          onConfirm={confirmDelete}
        />
      )}
    </AnimatePresence>
  )

  if (embedded) {
    return (
      <div className="space-y-5">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="font-bold text-slate-900 text-base">Past Meeting Records</h2>
            <p className="text-slate-500 text-xs mt-0.5">Grouped by week, newest first</p>
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            {(isDirector || isLeader) && (
              <button
                type="button"
                onClick={() => { setIsNewEntry(true); setEditRow({}) }}
                className="text-xs font-semibold text-indigo-600 border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 px-3 py-1.5 rounded-xl transition-all"
              >
                + New Entry
              </button>
            )}
          </div>
        </div>

        {statsRow}

        {loading ? (
          <div className="text-slate-400 text-sm py-6 text-center">Loading history…</div>
        ) : sorted.length === 0 ? (
          <div className="bg-white rounded-3xl border border-slate-200 p-6 text-center shadow-sm">
            <p className="text-4xl mb-3">📭</p>
            <p className="font-semibold text-slate-700">No meeting records yet.</p>
            <p className="text-slate-400 text-sm mt-1">Past meetings will appear here after they are submitted.</p>
          </div>
        ) : weeklyContent}

        <AnimatePresence>
          {editRow !== null && (
            <EditReportSheet
              row={isNewEntry ? null : editRow}
              isNew={isNewEntry}
              cellGroups={cellGroups}
              linkedCellId={linkedCellId}
              isDirector={isDirector}
              onClose={() => { setEditRow(null); setIsNewEntry(false) }}
              onSaved={(updated) => { handleSaved(updated); setEditRow(null); setIsNewEntry(false) }}
            />
          )}
        </AnimatePresence>

        {deleteModal}
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="max-w-6xl mx-auto px-4 py-6 space-y-5">
        {/* Header */}
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-2 min-w-0">
            <BackButton fallback="/department/cell/cell-report" label="Back" className="-ml-2.5" />
            <div className="min-w-0">
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 leading-10">Cell History</h1>
              <p className="text-slate-500 text-sm">Past meeting records</p>
            </div>
          </div>
          <div className="flex items-center gap-3 flex-shrink-0 mt-1">
            {(isDirector || isLeader) && (
              <button
                type="button"
                onClick={() => { setIsNewEntry(true); setEditRow({}) }}
                className="text-sm font-semibold text-indigo-600 border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 px-3 py-2 rounded-xl transition-all"
              >
                + New Entry
              </button>
            )}
          </div>
        </div>

        {statsRow}

        {/* Content */}
        {loading ? (
          <div className="flex items-center justify-center py-20">
            <div className="text-slate-400 text-sm">Loading history…</div>
          </div>
        ) : sorted.length === 0 ? (
          <div className="bg-white rounded-3xl border border-slate-200 p-12 text-center shadow-sm">
            <p className="text-5xl mb-4">📭</p>
            <p className="font-semibold text-slate-700">No meeting records yet.</p>
            <p className="text-slate-400 text-sm mt-1">Past meetings will appear here after they are submitted.</p>
          </div>
        ) : weeklyContent}

        <AnimatePresence>
          {editRow !== null && (
            <EditReportSheet
              row={isNewEntry ? null : editRow}
              isNew={isNewEntry}
              cellGroups={cellGroups}
              linkedCellId={linkedCellId}
              isDirector={isDirector}
              onClose={() => { setEditRow(null); setIsNewEntry(false) }}
              onSaved={(updated) => { handleSaved(updated); setEditRow(null); setIsNewEntry(false) }}
            />
          )}
        </AnimatePresence>

        {deleteModal}
      </div>
    </div>
  )
}

// ── Delete Confirmation Modal ────────────────────────────────────────────────────

function DeleteReportModal({ row, deleting, error, onCancel, onConfirm }) {
  return (
    <motion.div
      key="delete-backdrop"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 bg-black/30 backdrop-blur-sm z-50 flex items-center justify-center p-4"
      onClick={onCancel}
    >
      <motion.div
        key="delete-card"
        initial={{ opacity: 0, scale: 0.95, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 8 }}
        transition={{ type: 'spring', damping: 26, stiffness: 320 }}
        className="w-full max-w-sm bg-white rounded-3xl border border-slate-200 shadow-2xl p-6 text-center"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-14 h-14 mx-auto rounded-full bg-red-50 border border-red-100 flex items-center justify-center mb-4">
          <Trash2 size={24} strokeWidth={2} className="text-red-500" />
        </div>
        <h3 className="text-lg font-bold text-slate-900">Delete Meeting Report?</h3>
        <p className="text-sm text-slate-500 mt-2 leading-relaxed">
          Are you sure you want to delete the report for{' '}
          <span className="font-semibold text-slate-700">{row.cellName || 'this cell'}</span> on{' '}
          <span className="font-semibold text-slate-700">
            {row.meetingDateISO ? formatDisplayDate(row.meetingDateISO) : 'this date'}
          </span>
          ? This action cannot be undone.
        </p>

        {error && <p className="text-xs text-red-500 font-medium mt-3">{error}</p>}

        <div className="flex gap-3 mt-6">
          <button
            type="button"
            onClick={onCancel}
            disabled={deleting}
            className="flex-1 py-2.5 rounded-2xl border border-slate-200 text-slate-600 text-sm font-semibold hover:bg-slate-50 transition-all disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={deleting}
            className="flex-1 py-2.5 rounded-2xl bg-red-600 hover:bg-red-700 text-white text-sm font-bold shadow-lg shadow-red-200 transition-all disabled:opacity-60"
          >
            {deleting ? 'Deleting…' : 'Delete'}
          </button>
        </div>
      </motion.div>
    </motion.div>
  )
}

// ── Stat Card ──────────────────────────────────────────────────────────────────

function StatCard({ icon, label, value, sub, accent, onClick, active = false }) {
  // Interactive only when it has an action — then it's a real button with a pointer.
  const Tag = onClick ? 'button' : 'div'
  return (
    <Tag {...(onClick ? { type: 'button', onClick, 'aria-pressed': active } : {})}
      className={`relative overflow-hidden rounded-2xl p-4 border text-left w-full ${accent.border} ${accent.bg} ${onClick ? 'cursor-pointer hover:shadow-md transition-shadow' : ''} ${active ? 'ring-2 ring-emerald-400' : ''}`}>
      <div className={`absolute -top-6 -right-6 w-20 h-20 rounded-full opacity-30 blur-2xl ${accent.blob}`} />
      <div className="relative">
        <div className={`w-9 h-9 rounded-xl flex items-center justify-center text-lg mb-3 ${accent.iconBg}`}>
          {icon}
        </div>
        <p className="text-xs font-medium text-slate-500 leading-snug">{label}</p>
        <p className={`text-2xl font-black mt-1 tracking-tight truncate ${accent.value}`} title={String(value)}>{value}</p>
        {sub && <p className="text-xs text-slate-400 mt-1">{sub}</p>}
      </div>
    </Tag>
  )
}

// ── Month Divider ──────────────────────────────────────────────────────────────
// Sits above the first week band of each calendar month so a long, newest-first
// list of weekly bands reads as distinct months at a glance — the bar fill and
// badge share the same high/medium/low tier as that month's own weeks below it.
function MonthDivider({ label, pct, tier }) {
  const t = TIER_STYLES[tier]
  return (
    <div className="flex items-center gap-3 pt-1">
      <p className="text-xs font-black uppercase tracking-widest text-slate-400 whitespace-nowrap">{label}</p>
      <div className="flex-1 h-1.5 rounded-full bg-slate-100 overflow-hidden">
        <div className={`h-full rounded-full ${t.barBg}`} style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
      </div>
      <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border whitespace-nowrap ${t.badgeCls}`}>
        {pct}% Submitted
      </span>
    </div>
  )
}

// ── Report Card ────────────────────────────────────────────────────────────────

function ReportCard({ row, leaderName, status, expanded, onToggle, canEdit = false, isDirector = false, onEdit, onDelete }) {
  const total    = Number(row.totalAttendance) || 0
  const members  = Number(row.membersAttended) || 0
  const visitors = Number(row.visitors) || 0
  const children = Number(row.children) || 0

  return (
    <div
      {...(row._placeholder ? {} : {
        role: 'button',
        tabIndex: 0,
        onClick: onToggle,
        onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle() } },
      })}
      className={`group relative bg-white rounded-xl border shadow-sm p-3 transition-all ${row._placeholder ? 'cursor-default border-dashed' : 'cursor-pointer'} ${
        expanded ? 'border-indigo-300 shadow-indigo-100 ring-1 ring-indigo-100' : 'border-slate-200 hover:border-slate-300 hover:shadow-md'
      }`}
    >
      {/* Edit / delete — revealed on hover so the compact cards stay uncluttered */}
      {(canEdit || isDirector) && (
        <div className="absolute top-2 right-2 flex items-center gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
          {canEdit && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onEdit() }}
              className="w-6 h-6 rounded-lg flex items-center justify-center text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 transition-all text-xs"
              title="Edit report"
            >
              ✏️
            </button>
          )}
          {isDirector && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); onDelete() }}
              className="w-6 h-6 rounded-lg flex items-center justify-center text-slate-400 hover:text-red-500 hover:bg-red-50 transition-all text-xs"
              title="Delete report"
            >
              🗑️
            </button>
          )}
        </div>
      )}

      <div className="pr-10">
        <p className="font-black text-slate-900 text-sm leading-snug truncate">{row.cellName || '—'}</p>
        <p className="text-[10px] text-slate-400 mt-0.5">{row.meetingDateISO ? formatDisplayDate(row.meetingDateISO) : '—'}</p>
        {row.startTime && row.endTime && (
          <p className="text-[10px] text-indigo-600 font-medium mt-0.5">{formatMeetingTimeRange(row.startTime, row.endTime)}</p>
        )}
      </div>

      <span className={`inline-block text-[9px] font-bold px-2 py-0.5 rounded-full border mt-2 ${status.cls}`}>
        {status.label}
      </span>

      <div className="flex items-end justify-between gap-2 mt-2.5">
        <div>
          <p className="text-xl font-black text-slate-800 leading-none">{total}</p>
          <p className="text-[9px] text-slate-400 mt-1 uppercase tracking-wide font-bold">Total Attendance</p>
        </div>
        <div className="text-right text-[10px] text-slate-500 space-y-0.5">
          <p><span className="font-semibold text-slate-700">{members}</span> members</p>
          {visitors > 0 && <p><span className="font-semibold text-slate-700">{visitors}</span> visitors</p>}
          {children > 0 && <p><span className="font-semibold text-slate-700">{children}</span> children</p>}
        </div>
      </div>

      <div className="mt-2.5 pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="w-5 h-5 rounded-full bg-indigo-100 text-indigo-700 text-[9px] font-bold flex items-center justify-center flex-shrink-0">
            {getInitials(leaderName) || '—'}
          </span>
          <span className="text-[10px] text-slate-500 truncate">{leaderName || 'No leader linked'}</span>
        </div>
        <svg className={`w-3.5 h-3.5 text-slate-300 flex-shrink-0 transition-transform ${expanded ? 'rotate-180' : ''} ${row._placeholder ? 'invisible' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </div>
    </div>
  )
}

// ── History Detail (lazy-loaded on expand) ────────────────────────────────────

function HistoryDetail({ row }) {
  const [attendees, setAttendees]       = useState(null)  // null = loading
  const [sessionData, setSessionData]   = useState(null)
  const [prayerPoints, setPrayerPoints] = useState(null)
  const [error, setError]               = useState(false)

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        // Parallel: get session data + prayer points (we have cellId + date)
        const dateStr = row.meetingDateISO || ''

        const [session, prayer] = await Promise.all([
          row.cellId && dateStr ? getMidweekSessionData(row.cellId, dateStr) : Promise.resolve(null),
          row.cellId && dateStr ? getMidweekPrayerPoints(row.cellId, dateStr) : Promise.resolve([]),
        ])

        if (alive) {
          setSessionData(session || null)
          setPrayerPoints(Array.isArray(prayer) ? prayer : [])
        }

        // Get attendee names from cell_reports (match by cellId + date)
        let reportAttendees = []
        if (row.cellId && dateStr) {
          try {
            const reports = await getCellReportsByCell(row.cellId)
            const matchedReport = reports.find(
              (r) => String(r.reportDate || r.meetingDate || r.meetingDateISO || '').slice(0, 10) === dateStr.slice(0, 10)
            )
            if (matchedReport?.id) {
              reportAttendees = await getCellReportAttendees(matchedReport.id)
            }
          } catch {
            // Attendee names optional — no crash
          }
        }

        // Fallback: if cell_reports has no attendees but MidweekMinistry recorded presentIds,
        // resolve member names from the cell group members collection
        if (reportAttendees.length === 0 && session?.presentIds?.length > 0 && row.cellId) {
          try {
            const members = await getCellGroupMembers(row.cellId)
            const presentSet = new Set(session.presentIds)
            reportAttendees = members
              .filter((m) => presentSet.has(m.id))
              .map((m) => ({ id: m.id, name: m.name, status: 'present' }))
          } catch {
            // ignore — names are optional
          }
        }

        if (alive) setAttendees(reportAttendees)
      } catch {
        if (alive) { setError(true); setAttendees([]) }
      }
    })()
    return () => { alive = false }
  }, [row])

  if (error) {
    return (
      <div className="px-6 pb-6 text-slate-400 text-sm">
        Could not load full details for this meeting.
      </div>
    )
  }

  const segmentTimings = sessionData?.segmentTimings || row.programList?.map((p) => ({ name: p.programName, durationMinutes: p.durationMinutes })) || []
  const shepherdNotes  = sessionData?.shepherdNotes || ''
  // Sum the segments actually being rendered below rather than trusting row.meetingDurationMinutes
  // (a separately-stored top-level field that's often stale or missing for live reports).
  const totalDuration  = formatDuration(sumSegmentMinutes(segmentTimings))

  // Each segment's real clock-time window, derived from the meeting's recorded
  // Start Time + the running total of every prior segment's duration — same
  // derivation EditReportSheet's Timing tab uses. Null entries (no Start Time
  // recorded, e.g. older reports) fall back to duration-only display below.
  const segmentRanges = (() => {
    if (!row.startTime) return segmentTimings.map(() => null)
    let cursor = row.startTime
    return segmentTimings.map((seg) => {
      const startHHMM = cursor
      const endHHMM = addMinutesToTime(cursor, parseInt(seg.durationMinutes, 10) || 0)
      cursor = endHHMM
      return endHHMM ? { startHHMM, endHHMM } : null
    })
  })()

  return (
    <div className="px-6 pb-6 space-y-4">
      {/* Divider */}
      <div className="h-px bg-slate-100" />

      {/* ── Meeting Time ── */}
      {row.startTime && row.endTime && (
        <Section title="🕐 Meeting Time">
          <div className="px-4 py-3 bg-indigo-50 rounded-2xl">
            <span className="font-bold text-indigo-900 text-sm">{formatMeetingTimeRange(row.startTime, row.endTime)}</span>
          </div>
        </Section>
      )}

      {/* ── Segment Timings ── */}
      <Section title="⏱ Segment Timings">
        {segmentTimings.length === 0 ? (
          <EmptyNote>No segment data recorded.</EmptyNote>
        ) : (
          <div className="space-y-2">
            {segmentTimings.map((seg, i) => {
              const range = segmentRanges[i]
              return (
                <div key={i} className="flex items-center justify-between gap-3 px-4 py-3 bg-slate-50 rounded-2xl">
                  <div className="flex items-center gap-2 min-w-0 flex-1">
                    <span className="text-base flex-shrink-0">{getSegmentIcon(seg.name)}</span>
                    <span className="font-semibold text-slate-800 text-sm truncate">{seg.name || '—'}</span>
                  </div>
                  {range && (
                    <span className="text-xs text-slate-500 font-medium text-right flex-shrink-0">
                      {formatTime12h(range.startHHMM)} - {formatTime12h(range.endHHMM)}
                    </span>
                  )}
                  <span className="text-xs font-semibold text-slate-600 bg-white border border-slate-200 rounded-full px-2.5 py-1 flex-shrink-0">
                    {seg.durationMinutes != null ? formatDuration(seg.durationMinutes) : '—'}
                  </span>
                </div>
              )
            })}
            <div className="flex items-center justify-between gap-3 px-4 py-3 bg-indigo-50 rounded-2xl">
              <span className="font-semibold text-indigo-900 text-sm">Total</span>
              <span className="font-bold text-indigo-900 text-sm text-right">
                {row.startTime && row.endTime
                  ? `${formatTime12h(row.startTime)} - ${formatTime12h(row.endTime)} | ${totalDuration}`
                  : totalDuration}
              </span>
            </div>
          </div>
        )}
      </Section>

      {/* ── Attendance ── */}
      <Section title="👥 Who Was Present">
        {attendees === null ? (
          <div className="text-slate-400 text-sm">Loading…</div>
        ) : attendees.length === 0 ? (
          <EmptyNote>
            {Number(row.membersAttended) > 0
              ? `${Number(row.membersAttended)} members attended (names not recorded).`
              : 'No attendance names recorded.'}
          </EmptyNote>
        ) : (
          <div className="flex flex-wrap gap-2">
            {attendees.map((a, i) => (
              <AttendancePill key={a.id || i} name={a.name || a.memberName || 'Unknown'} status={a.status} />
            ))}
          </div>
        )}
      </Section>

      {/* ── Kids Present ── */}
      {(row.childrenList || []).length > 0 && (
        <Section title="🧒 Kids Present">
          <div className="flex flex-wrap gap-2">
            {row.childrenList.map((name, i) => (
              <span
                key={`${name}-${i}`}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm font-medium bg-amber-50 text-amber-800 border border-amber-200"
              >
                <span className="w-5 h-5 rounded-full bg-amber-400/30 text-amber-900 text-xs font-bold flex items-center justify-center flex-shrink-0">
                  {getInitials(name).slice(0, 1)}
                </span>
                {name}
              </span>
            ))}
          </div>
        </Section>
      )}

      {/* ── Prayer Matters ── */}
      <Section title="🙏 Prayer Matters">
        {prayerPoints === null ? (
          <div className="text-slate-400 text-sm">Loading…</div>
        ) : prayerPoints.length === 0 ? (
          <EmptyNote>No prayer matters recorded for this meeting.</EmptyNote>
        ) : (
          <div className="space-y-2">
            {prayerPoints.map((p, i) => (
              <div key={p.id || i} className="px-4 py-3 bg-slate-50 rounded-2xl">
                <div className="flex items-center gap-2 mb-0.5 flex-wrap">
                  <span className="font-semibold text-slate-800 text-sm">{p.name || '—'}</span>
                  {p.isDirector && (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 font-medium">
                      From Director
                    </span>
                  )}
                </div>
                <p className="text-slate-600 text-sm leading-relaxed">{p.subject || '—'}</p>
              </div>
            ))}
          </div>
        )}
      </Section>

      {/* ── Shepherd Notes ── */}
      {shepherdNotes ? (
        <Section title="📝 Shepherd Notes">
          <div className="px-4 py-3 bg-amber-50 border border-amber-100 rounded-2xl">
            <p className="text-slate-800 text-sm leading-relaxed whitespace-pre-wrap">{shepherdNotes}</p>
          </div>
        </Section>
      ) : null}
    </div>
  )
}

// ── Sub-components ────────────────────────────────────────────────────────────

function Section({ title, children }) {
  return (
    <div className="space-y-2">
      <p className="text-xs font-bold text-slate-400 uppercase tracking-wider">{title}</p>
      {children}
    </div>
  )
}

function EmptyNote({ children }) {
  return <p className="text-slate-400 text-sm">{children}</p>
}

function AttendancePill({ name, status }) {
  const initials = getInitials(name)
  const firstName = (name || '').split(' ')[0]
  const isPresent = status === 'present' || status == null  // default assume present

  return (
    <div className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm font-medium ${
      isPresent !== false
        ? 'bg-emerald-50 text-emerald-800 border border-emerald-100'
        : 'bg-slate-100 text-slate-500 border border-slate-200'
    }`}>
      <span className="w-5 h-5 rounded-full bg-emerald-400/30 text-emerald-900 text-xs font-bold flex items-center justify-center flex-shrink-0">
        {initials.slice(0, 1)}
      </span>
      {firstName}
    </div>
  )
}

function getSegmentIcon(name) {
  const n = String(name || '').toLowerCase()
  if (n.includes('worship') || n.includes('praise')) return '🎵'
  if (n.includes('word') || n.includes('bible') || n.includes('message')) return '📖'
  if (n.includes('prayer')) return '🙏'
  return '▸'
}

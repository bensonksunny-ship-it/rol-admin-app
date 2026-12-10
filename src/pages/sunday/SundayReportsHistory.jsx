import { useEffect, useState, useMemo, useRef } from 'react'
import { Link } from 'react-router-dom'
import { format, parseISO } from 'date-fns'
import * as XLSX from 'xlsx'
import { getSundayReportSummaries, deleteSundayReport, getCellGroups, bulkImportSundayReports } from '../../services/firestore'
import { formatDisplayDate, isoToDMY } from '../../utils/date'
import { useAuth } from '../../context/AuthContext'
import SundayReportPrintView from './SundayReportPrintView'
import SundayReportInlineEditor from '../../components/sunday/SundayReportInlineEditor'
import BackButton from '../../components/BackButton'

const FIXED_COLS = [
  { key: 'othersCount',         label: 'Others'       },
  { key: 'nonCellCount',        label: 'Non Cell'     },
  { key: 'riverKidsCount',      label: 'River Kids'   },
  { key: 'secondWeekAttendees', label: '2nd Week'     },
  { key: 'newcomers',           label: 'New Comers'   },
  { key: 'totalAdults',         label: 'Total Adults' },
  { key: 'totalAttendance',     label: 'Total'        },
]

// Colours for the Sunday pop-up: one per attendance group, and a rotating set for
// cell groups / programme rows.
const STAT_TONES = {
  othersCount:         { accent: '#0284c7', dark: '#075985', light: '#e0f2fe' },
  nonCellCount:        { accent: '#d97706', dark: '#92400e', light: '#fef3c7' },
  riverKidsCount:      { accent: '#db2777', dark: '#9d174d', light: '#fce7f3' },
  secondWeekAttendees: { accent: '#7c3aed', dark: '#5b21b6', light: '#ede9fe' },
  newcomers:           { accent: '#059669', dark: '#065f46', light: '#d1fae5' },
  totalAdults:         { accent: '#4f46e5', dark: '#3730a3', light: '#e0e7ff' },
}
const CELL_TONES = [
  { accent: '#6366f1', light: '#eef2ff' },
  { accent: '#ec4899', light: '#fdf2f8' },
  { accent: '#f59e0b', light: '#fffbeb' },
  { accent: '#0ea5e9', light: '#f0f9ff' },
  { accent: '#10b981', light: '#ecfdf5' },
  { accent: '#8b5cf6', light: '#f5f3ff' },
  { accent: '#f43f5e', light: '#fff1f2' },
  { accent: '#14b8a6', light: '#f0fdfa' },
]

// ─── Import helpers ───────────────────────────────────────────────────────────

function normHeader(h) {
  return String(h).toLowerCase().trim().replace(/[^a-z0-9]/g, '')
}

// Fixed column header → field name
const FIXED_HEADER_MAP = {
  date:                    'date',
  others:                  'others',
  sunschool:               'sundaySchool',
  sundayschool:            'sundaySchool',
  sunschl:                 'sundaySchool',
  '2ndweek':               'secondWeekAttendees',
  '2ndweekattendees':      'secondWeekAttendees',
  secondweek:              'secondWeekAttendees',
  secondweekattendees:     'secondWeekAttendees',
  newcomers:               'newcomers',
  newcomer:                'newcomers',
  program:                 'program',
  programs:                'program',
  programname:             'program',
  programnames:            'program',
  timing:                  'timing',
  timings:                 'timing',
  time:                    'timing',
  times:                   'timing',
  starttime:               'timing',
}

function parseDate(val) {
  if (val == null || val === '') return null
  if (val instanceof Date) {
    return isNaN(val.getTime()) ? null : format(val, 'yyyy-MM-dd')
  }
  const s = String(val).trim()
  if (!s) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s
  const dmy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/)
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`
  const d = new Date(s)
  return isNaN(d.getTime()) ? null : format(d, 'yyyy-MM-dd')
}

function cellVal(val) {
  if (val == null || val === '') return ''
  return String(val).trim()
}

function parseTime(timeStr, dateStr) {
  const s = String(timeStr || '').trim()
  if (!s || !dateStr) return null
  const ampm = s.match(/^(\d{1,2})[:\.](\d{2})\s*(am|pm)$/i)
  if (ampm) {
    let h = parseInt(ampm[1])
    const m = ampm[2]
    const pm = ampm[3].toLowerCase() === 'pm'
    if (pm && h < 12) h += 12
    if (!pm && h === 12) h = 0
    return `${dateStr}T${String(h).padStart(2, '0')}:${m}:00`
  }
  const h24 = s.match(/^(\d{1,2})[:\.](\d{2})$/)
  if (h24) return `${dateStr}T${h24[1].padStart(2, '0')}:${h24[2]}:00`
  return null
}

function parseExcelFile(file, cellGroups) {
  const cellNameToId = {}
  ;(cellGroups || []).forEach((cg) => {
    if (cg.cellName) cellNameToId[normHeader(cg.cellName)] = cg.id
  })

  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = (e) => {
      try {
        const data = new Uint8Array(e.target.result)
        const wb   = XLSX.read(data, { type: 'array', cellDates: true })
        const ws   = wb.Sheets[wb.SheetNames[0]]
        const raw  = XLSX.utils.sheet_to_json(ws, { defval: '', raw: true })
        if (!raw.length) return resolve({ rows: [], errors: ['Sheet is empty.'], unmatched: [] })

        // Classify column headers
        const colTypes  = {}
        const unmatched = []
        Object.keys(raw[0]).forEach((h) => {
          const n = normHeader(h)
          if (n === 'date') { colTypes[h] = { type: 'date' }; return }
          const fixed = FIXED_HEADER_MAP[n]
          if (fixed) { colTypes[h] = { type: 'fixed', field: fixed }; return }
          const cellId = cellNameToId[n]
          if (cellId) { colTypes[h] = { type: 'cell', cellId }; return }
          unmatched.push(h)
        })

        const dateKey = Object.keys(colTypes).find((k) => colTypes[k].type === 'date')
        if (!dateKey) {
          return resolve({ rows: [], errors: ['No "Date" column found. Make sure the first row has headers.'], unmatched })
        }

        // Group raw rows by date — date on first row of each group (or repeated)
        const groups = []  // [{ date, rawRows: [...] }]
        let current  = null
        raw.forEach((r) => {
          const date = parseDate(r[dateKey])
          if (date) {
            if (current && current.date === date) {
              current.rawRows.push(r)
            } else {
              current = { date, rawRows: [r] }
              groups.push(current)
            }
          } else if (current) {
            current.rawRows.push(r)
          }
        })

        const errors = []
        const rows   = groups.map(({ date, rawRows }) => {
          const row = {
            date,
            sundayCellAttendance: {},
            others: [],
            newcomers: [],
            secondWeekAttendees: [],
            sundaySchool: 0,
            programTimings: [],
          }
          const programNames = []
          const timingStrs   = []

          rawRows.forEach((r) => {
            Object.keys(colTypes).forEach((h) => {
              const col = colTypes[h]
              if (col.type === 'date') return
              const v = cellVal(r[h])

              if (col.type === 'cell') {
                if (!v) return
                if (!row.sundayCellAttendance[col.cellId]) row.sundayCellAttendance[col.cellId] = []
                row.sundayCellAttendance[col.cellId].push(v)
              } else if (col.type === 'fixed') {
                if (col.field === 'sundaySchool') {
                  if (row.sundaySchool === 0 && v) row.sundaySchool = Number(v) || 0
                } else if (col.field === 'others') {
                  if (v) row.others.push(v)
                } else if (col.field === 'newcomers') {
                  if (v) row.newcomers.push(v)
                } else if (col.field === 'secondWeekAttendees') {
                  if (v) row.secondWeekAttendees.push(v)
                } else if (col.field === 'program') {
                  if (v) programNames.push(v)
                } else if (col.field === 'timing') {
                  if (v) timingStrs.push(v)
                }
              }
            })
          })

          row.programTimings = programNames
            .map((name, i) => ({
              programName: name,
              startTime: parseTime(timingStrs[i], date) || `${date}T00:00:00`,
            }))
            .filter((p) => p.programName)

          return row
        })

        resolve({ rows, errors, unmatched })
      } catch (err) {
        reject(err)
      }
    }
    reader.onerror = () => reject(new Error('Failed to read file.'))
    reader.readAsArrayBuffer(file)
  })
}

function downloadTemplate(cellGroups) {
  const cellCols = (cellGroups || []).map((cg) => cg.cellName || 'Cell')
  const headers  = ['Date', ...cellCols, 'Others', 'Sun. School', '2nd Week', 'New Comers', 'Program', 'Timing']

  // Build example rows: date on first row only, names stacked below
  const makeGroup = (date, names, others, school, week2, newcomer, programs, timings) => {
    const maxRows = Math.max(names.length, programs.length, 1)
    return Array.from({ length: maxRows }, (_, i) => [
      i === 0 ? date : '',
      ...cellCols.map(() => names[i] || ''),
      others[i] || '',
      i === 0 ? school : '',
      week2[i] || '',
      newcomer[i] || '',
      programs[i] || '',
      timings[i] || '',
    ])
  }

  const group1 = makeGroup(
    '2024-01-07',
    ['John Doe', 'Jane Smith', 'Bob'],
    ['Mike', 'Sara'],
    20,
    ['Chris Lee'],
    ['Lisa Ray'],
    ['Pre Worship Talk', 'Worship', 'Sermon'],
    ['9:00 AM', '9:15 AM', '10:30 AM'],
  )
  const group2 = makeGroup(
    '2024-01-14',
    ['Alice Bob', 'Dave'],
    ['Tom'],
    18,
    [],
    ['David'],
    ['Worship', 'Sermon'],
    ['9:10 AM', '10:00 AM'],
  )

  const wb = XLSX.utils.book_new()
  const ws = XLSX.utils.aoa_to_sheet([headers, ...group1, ...group2])
  ws['!cols'] = headers.map((h) =>
    h === 'Date' ? { wch: 12 } : h === 'Program' || h === 'Timing' ? { wch: 20 } : { wch: 18 }
  )
  XLSX.utils.book_append_sheet(wb, ws, 'Sunday Reports')
  XLSX.writeFile(wb, 'sunday-reports-template.xlsx')
}

// ─── Computed preview totals ──────────────────────────────────────────────────

function rowTotals(row) {
  const cellCount = Object.values(row.sundayCellAttendance || {})
    .reduce((s, a) => s + (Array.isArray(a) ? a.filter(Boolean).length : 0), 0)
  const others    = (row.others || []).filter(Boolean).length
  const newcomers = (row.newcomers || []).filter(Boolean).length
  const secondWk  = (row.secondWeekAttendees || []).filter(Boolean).length
  const totalAdults = cellCount + others + newcomers + secondWk
  return { cellCount, others, newcomers, secondWk, totalAdults, total: totalAdults + (row.sundaySchool || 0) }
}

// ─── Import panel ─────────────────────────────────────────────────────────────

function ImportPanel({ onClose, onImported, importedBy, cellGroups }) {
  const [parsedRows, setParsedRows]     = useState(null)
  const [parseErrors, setParseErrors]   = useState([])
  const [unmatched, setUnmatched]       = useState([])
  const [importing, setImporting]       = useState(false)
  const [result, setResult]             = useState(null)
  const fileRef = useRef(null)

  const cellCols = useMemo(
    () => (cellGroups || []).map((cg) => ({ id: cg.id, name: cg.cellName || 'Unnamed' })),
    [cellGroups]
  )

  const handleFile = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    setParsedRows(null); setParseErrors([]); setUnmatched([]); setResult(null)
    try {
      const { rows, errors, unmatched: um } = await parseExcelFile(file, cellGroups)
      setParsedRows(rows)
      setParseErrors(errors)
      setUnmatched(um || [])
    } catch (err) {
      setParseErrors([err.message || 'Failed to parse file.'])
    }
    e.target.value = ''
  }

  const handleImport = async () => {
    if (!parsedRows?.length) return
    setImporting(true)
    try {
      const res = await bulkImportSundayReports(parsedRows, importedBy)
      setResult(res)
      if (res.imported > 0) onImported()
    } catch {
      setParseErrors(['Import failed. Please try again.'])
    }
    setImporting(false)
  }

  return (
    <div className="bg-white border border-slate-200 rounded-xl shadow-sm p-4 space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold text-slate-800">Import from Excel</h3>
        <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600 text-lg leading-none">✕</button>
      </div>

      {/* Format guide */}
      <div className="bg-slate-50 rounded-lg p-3 space-y-2 text-sm">
        <p className="font-medium text-slate-700 text-xs uppercase tracking-wide">Column layout</p>
        <div className="overflow-x-auto rounded border border-slate-200 bg-white">
          <table className="text-xs border-collapse w-full">
            <thead>
              <tr className="bg-slate-100 text-slate-600">
                <th className="px-2 py-1.5 text-left font-semibold border-r border-slate-200 whitespace-nowrap">Date</th>
                {cellCols.map((c) => (
                  <th key={c.id} className="px-2 py-1.5 text-left font-semibold text-indigo-700 border-r border-slate-200 whitespace-nowrap">{c.name}</th>
                ))}
                <th className="px-2 py-1.5 text-left font-semibold border-r border-slate-200 whitespace-nowrap">Others</th>
                <th className="px-2 py-1.5 text-left font-semibold border-r border-slate-200 whitespace-nowrap">Sun. School</th>
                <th className="px-2 py-1.5 text-left font-semibold border-r border-slate-200 whitespace-nowrap">2nd Week</th>
                <th className="px-2 py-1.5 text-left font-semibold border-r border-slate-200 whitespace-nowrap">New Comers</th>
                <th className="px-2 py-1.5 text-left font-semibold border-r border-slate-200 whitespace-nowrap">Program</th>
                <th className="px-2 py-1.5 text-left font-semibold whitespace-nowrap">Timing</th>
              </tr>
            </thead>
            <tbody className="text-slate-500 divide-y divide-slate-100">
              <tr>
                <td className="px-2 py-1 border-r border-slate-200 text-slate-700 font-medium whitespace-nowrap">07/01/2024</td>
                {cellCols.map((c, i) => <td key={c.id} className="px-2 py-1 border-r border-slate-200 whitespace-nowrap">{i === 0 ? 'John Doe' : 'Alice'}</td>)}
                <td className="px-2 py-1 border-r border-slate-200">Mike</td>
                <td className="px-2 py-1 border-r border-slate-200">20</td>
                <td className="px-2 py-1 border-r border-slate-200">Chris</td>
                <td className="px-2 py-1 border-r border-slate-200">Lisa</td>
                <td className="px-2 py-1 border-r border-slate-200 whitespace-nowrap">Worship</td>
                <td className="px-2 py-1 whitespace-nowrap">9:15 AM</td>
              </tr>
              <tr className="bg-slate-50/50">
                <td className="px-2 py-1 border-r border-slate-200 text-slate-400 italic">↑ same date</td>
                {cellCols.map((c, i) => <td key={c.id} className="px-2 py-1 border-r border-slate-200 whitespace-nowrap">{i === 0 ? 'Jane Smith' : 'Dave'}</td>)}
                <td className="px-2 py-1 border-r border-slate-200">Sara</td>
                <td className="px-2 py-1 border-r border-slate-200"></td>
                <td className="px-2 py-1 border-r border-slate-200"></td>
                <td className="px-2 py-1 border-r border-slate-200"></td>
                <td className="px-2 py-1 border-r border-slate-200 whitespace-nowrap">Sermon</td>
                <td className="px-2 py-1 whitespace-nowrap">10:30 AM</td>
              </tr>
            </tbody>
          </table>
        </div>
        <ul className="text-xs text-slate-500 space-y-0.5 list-disc list-inside">
          <li>One name per cell — each person on their own row under the column</li>
          <li>Date only on the first row of each Sunday's group (or repeat it — both work)</li>
          <li>Sun. School is a count, not names</li>
          <li>Program &amp; Timing: one item per row, matched by row order</li>
          <li>Existing dates are never overwritten</li>
        </ul>
        <button
          type="button"
          onClick={() => downloadTemplate(cellGroups)}
          className="text-indigo-600 hover:underline text-xs font-medium"
        >
          Download template (.xlsx) →
        </button>
      </div>

      {/* File picker */}
      {!result && (
        <div>
          <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" onChange={handleFile} className="hidden" />
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="w-full border-2 border-dashed border-slate-300 hover:border-indigo-400 rounded-lg py-6 text-sm text-slate-500 hover:text-indigo-600 transition font-medium"
          >
            Click to select .xlsx / .xls / .csv file
          </button>
        </div>
      )}

      {/* Warnings for unmatched columns */}
      {unmatched.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-xs text-amber-700">
          <span className="font-semibold">Unrecognised columns (ignored):</span> {unmatched.join(', ')}
        </div>
      )}

      {/* Parse errors */}
      {parseErrors.length > 0 && (
        <div className="space-y-1">
          {parseErrors.map((e, i) => (
            <p key={i} className="text-xs text-red-600 bg-red-50 rounded px-2 py-1">{e}</p>
          ))}
        </div>
      )}

      {/* Preview */}
      {parsedRows && parsedRows.length > 0 && !result && (
        <div className="space-y-3">
          <p className="text-sm font-medium text-slate-700">{parsedRows.length} rows parsed — preview:</p>
          <div className="overflow-x-auto rounded-lg border border-slate-200 max-h-72 overflow-y-auto">
            <table className="min-w-full text-xs">
              <thead className="bg-slate-50 sticky top-0">
                <tr className="text-slate-500">
                  <th className="px-3 py-2 text-left font-medium whitespace-nowrap">Date</th>
                  {cellCols.map((c) => (
                    <th key={c.id} className="px-3 py-2 text-right font-medium text-indigo-700 whitespace-nowrap">{c.name}</th>
                  ))}
                  <th className="px-3 py-2 text-right font-medium whitespace-nowrap">Others</th>
                  <th className="px-3 py-2 text-right font-medium whitespace-nowrap">Sun. School</th>
                  <th className="px-3 py-2 text-right font-medium whitespace-nowrap">2nd Week</th>
                  <th className="px-3 py-2 text-right font-medium whitespace-nowrap">New Comers</th>
                  <th className="px-3 py-2 text-right font-medium whitespace-nowrap">Program</th>
                  <th className="px-3 py-2 text-right font-medium whitespace-nowrap">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {parsedRows.map((r, i) => {
                  const t = rowTotals(r)
                  return (
                    <tr key={i} className="hover:bg-slate-50">
                      <td className="px-3 py-1.5 font-medium text-slate-700 whitespace-nowrap">{formatDisplayDate(r.date)}</td>
                      {cellCols.map((c) => {
                        const names = (r.sundayCellAttendance || {})[c.id] || []
                        return (
                          <td key={c.id} className="px-3 py-1.5 text-right tabular-nums text-slate-600" title={names.join(', ')}>
                            {names.length || '—'}
                          </td>
                        )
                      })}
                      <td className="px-3 py-1.5 text-right tabular-nums text-slate-600" title={(r.others || []).join(', ')}>
                        {(r.others || []).length || '—'}
                      </td>
                      <td className="px-3 py-1.5 text-right tabular-nums text-slate-600">
                        {r.sundaySchool || '—'}
                      </td>
                      <td className="px-3 py-1.5 text-right tabular-nums text-slate-600" title={(r.secondWeekAttendees || []).join(', ')}>
                        {(r.secondWeekAttendees || []).length || '—'}
                      </td>
                      <td className="px-3 py-1.5 text-right tabular-nums text-slate-600" title={(r.newcomers || []).join(', ')}>
                        {(r.newcomers || []).length || '—'}
                      </td>
                      <td
                        className="px-3 py-1.5 text-right tabular-nums text-slate-600"
                        title={(r.programTimings || []).map((p) => `${p.programName} – ${p.startTime.slice(11, 16)}`).join(', ')}
                      >
                        {(r.programTimings || []).length || '—'}
                      </td>
                      <td className="px-3 py-1.5 text-right tabular-nums font-semibold text-slate-700">
                        {t.total || '—'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-slate-400">Hover over a cell count to see the names.</p>
          <div className="flex gap-2 justify-end">
            <button
              type="button"
              onClick={() => { setParsedRows(null); setParseErrors([]); setUnmatched([]) }}
              className="px-3 py-1.5 text-sm rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-50"
            >
              Clear
            </button>
            <button
              type="button"
              onClick={handleImport}
              disabled={importing}
              className="px-4 py-1.5 text-sm font-semibold rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {importing ? 'Importing…' : `Import ${parsedRows.length} records`}
            </button>
          </div>
        </div>
      )}

      {parsedRows && parsedRows.length === 0 && parseErrors.length === 0 && (
        <p className="text-sm text-slate-500">No valid rows found in the file.</p>
      )}

      {/* Result */}
      {result && (
        <div className="bg-green-50 border border-green-200 rounded-lg px-4 py-3 space-y-1">
          <p className="text-sm font-semibold text-green-800">Import complete</p>
          <p className="text-sm text-green-700">{result.imported} records added.</p>
          {result.skipped > 0 && (
            <p className="text-xs text-slate-500">{result.skipped} skipped (already exist).</p>
          )}
          <button type="button" onClick={onClose} className="mt-1 text-xs text-indigo-600 hover:underline">
            Close
          </button>
        </div>
      )}
    </div>
  )
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatTime(isoString) {
  try { return format(parseISO(isoString), 'h:mm a') } catch { return isoString }
}

function formatDuration(isoA, isoB) {
  try {
    const ms = parseISO(isoB) - parseISO(isoA)
    if (ms <= 0) return null
    const totalMins = Math.round(ms / 60000)
    const h = Math.floor(totalMins / 60)
    const m = totalMins % 60
    if (h > 0 && m > 0) return `${h}h ${m}m`
    if (h > 0) return `${h}h`
    return `${m}m`
  } catch { return null }
}

function Td({ value }) {
  return (
    <td className="px-3 py-3 text-right tabular-nums text-slate-700 whitespace-nowrap">
      {value !== '' && value != null && value !== 0 ? value : '—'}
    </td>
  )
}

function downloadSingleReport(row, cellCols) {
  const wb = XLSX.utils.book_new()

  // Sheet 1: Summary
  const summaryRows = []
  summaryRows.push([`Sunday Report — ${isoToDMY(row.date)}`])
  summaryRows.push([])

  if (row.programTimings?.length > 0) {
    summaryRows.push(['Program', 'Start Time', 'Duration'])
    row.programTimings.forEach((t, i) => {
      const duration = formatDuration(t.startTime, row.programTimings[i + 1]?.startTime) || '—'
      summaryRows.push([t.programName, formatTime(t.startTime), duration])
    })
    summaryRows.push([])
  }

  const sca = row.sundayCellAttendance || {}
  summaryRows.push(['Attendance', 'Count'])
  cellCols.forEach((c) => {
    const count = (sca[c.id] || []).filter(Boolean).length
    summaryRows.push([c.name, count || 0])
  })
  FIXED_COLS.forEach((c) => summaryRows.push([c.label, row[c.key] || 0]))

  const ws1 = XLSX.utils.aoa_to_sheet(summaryRows)
  ws1['!cols'] = [{ wch: 30 }, { wch: 14 }]
  XLSX.utils.book_append_sheet(wb, ws1, 'Summary')

  // Sheet 2: Cell Attendance (individual names)
  const detailRows = [['Cell', 'Member']]
  cellCols.forEach((c) => {
    ;(sca[c.id] || []).filter(Boolean).forEach((name) => detailRows.push([c.name, name]))
  })
  if (detailRows.length > 1) {
    const ws2 = XLSX.utils.aoa_to_sheet(detailRows)
    ws2['!cols'] = [{ wch: 28 }, { wch: 28 }]
    XLSX.utils.book_append_sheet(wb, ws2, 'Cell Attendance')
  }

  XLSX.writeFile(wb, `sunday-report-${row.date}.xlsx`)
}

function KebabMenu({ onEdit, onDelete, onDownload, canEdit, canDelete, deleting }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)

  useEffect(() => {
    if (!open) return
    const handler = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [open])

  return (
    <div ref={ref} className="relative inline-block">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500 hover:text-slate-700 transition"
        aria-label="Actions"
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
          <circle cx="8" cy="3" r="1.5" />
          <circle cx="8" cy="8" r="1.5" />
          <circle cx="8" cy="13" r="1.5" />
        </svg>
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-1 z-30 min-w-[130px] bg-white rounded-xl shadow-lg border border-slate-200 py-1 overflow-hidden">
          {canEdit && (
            <button
              type="button"
              onClick={() => { setOpen(false); onEdit() }}
              className="w-full text-left px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 transition"
            >
              Edit
            </button>
          )}
          <button
            type="button"
            onClick={() => { setOpen(false); onDownload() }}
            className="w-full text-left px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 transition"
          >
            Download
          </button>
          {canDelete && (
            <button
              type="button"
              disabled={deleting}
              onClick={() => { setOpen(false); onDelete() }}
              className="w-full text-left px-4 py-2 text-sm text-red-600 hover:bg-red-50 transition disabled:opacity-50"
            >
              {deleting ? 'Deleting…' : 'Delete'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

// ─── Main page ────────────────────────────────────────────────────────────────

export default function SundayReportsHistory() {
  const { isFounder, isSundayMinistryDirector, userProfile } = useAuth()

  const canEdit   = isSundayMinistryDirector
  const canDelete = isFounder

  const [rows, setRows]             = useState([])
  const [cellGroups, setCellGroups] = useState([])
  const [loading, setLoading]       = useState(true)
  const [expandedDate, setExpanded] = useState(null)
  const [expandedCell, setExpandedCell] = useState(null)
  const [deletingDate, setDeleting] = useState(null)
  const [showImport, setShowImport] = useState(false)
  const [printRow, setPrintRow] = useState(null)
  // ⋮ → Edit edits the open Sunday right inside the pop-up (SundayReportInlineEditor).
  const [editingDate, setEditingDate] = useState(null)
  const [editDirty, setEditDirty] = useState(false)
  // Program / Timing bars in the pop-up — both collapsed each time a Sunday opens.
  const [openSecs, setOpenSecs] = useState({})

  useEffect(() => {
    getCellGroups('Cell')
      .then((gs) => setCellGroups((gs || []).filter((g) => g.status !== 'inactive')))
      .catch(() => setCellGroups([]))
  }, [])

  const loadRows = () => {
    setLoading(true)
    getSundayReportSummaries()
      .then(setRows)
      .catch(() => setRows([]))
      .finally(() => setLoading(false))
  }

  useEffect(() => { loadRows() }, [])

  // The selected Sunday opens as a pop-up: Escape closes it (unless the full report
  // view is open on top — that one handles its own close), and the page behind
  // doesn't scroll while it's up.
  // Leaving with unsaved edits asks first (×, Escape, backdrop and Cancel all come here).
  const confirmDiscard = () => !editingDate || !editDirty || window.confirm('Discard your unsaved changes to this report?')
  const stopEditing = () => { if (!confirmDiscard()) return false; setEditingDate(null); setEditDirty(false); return true }
  const closeDetail = () => { if (!stopEditing()) return; setExpanded(null); setExpandedCell(null) }
  useEffect(() => {
    if (!expandedDate || printRow) return undefined
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      if (editingDate && editDirty && !window.confirm('Discard your unsaved changes to this report?')) return
      setEditingDate(null); setEditDirty(false); setExpanded(null); setExpandedCell(null)
    }
    document.addEventListener('keydown', onKey)
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
    }
  }, [expandedDate, printRow, editingDate, editDirty])

  const handleDelete = async (date) => {
    if (!window.confirm(`Delete the report for ${formatDisplayDate(date)}? This cannot be undone.`)) return
    setDeleting(date)
    try {
      await deleteSundayReport(date)
      setRows((prev) => prev.filter((r) => r.date !== date))
    } catch {
      alert('Failed to delete report.')
    }
    setDeleting(null)
  }

  const cellCols = useMemo(
    () => cellGroups.map((g) => ({ id: g.id, name: g.cellName || 'Unnamed' })),
    [cellGroups]
  )

  if (!isSundayMinistryDirector) {
    return (
      <div className="p-8 text-slate-600">
        <BackButton fallback="/department/sunday-ministry" className="-ml-2.5" />
        <p className="mt-2">You do not have access to Sunday Ministry.</p>
      </div>
    )
  }

  return (
    <div>
      <div className="p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-semibold text-slate-800">Sunday Reports</h2>
        </div>


        {loading ? (
          <p className="text-sm text-slate-500">Loading…</p>
        ) : rows.length === 0 ? (
          <div className="text-sm text-slate-500">
            <p>No reports found.</p>
            <Link
              to="/department/sunday-ministry/sunday-report"
              className="mt-2 inline-block text-indigo-600 hover:underline"
            >
              Go to Live Control to enter this week's report →
            </Link>
          </div>
        ) : (
          <div className="space-y-3">
            {/* Compact 5-per-row tiles */}
            <div className="grid grid-cols-5 sm:grid-cols-7 lg:grid-cols-10 gap-1.5">
              {rows.map((row) => {
                const isSelected = expandedDate === row.date
                const d = parseISO(row.date)
                const mon = format(d, 'MMM')
                const day = format(d, 'd')
                return (
                  <button
                    key={row.date}
                    type="button"
                    onClick={() => { setExpanded(isSelected ? null : row.date); setExpandedCell(null); setOpenSecs({}) }}
                    className={`rounded-xl border text-center py-2 px-0.5 transition-all active:scale-95 ${
                      isSelected
                        ? 'border-indigo-500 bg-indigo-50 shadow-sm'
                        : 'border-slate-200 bg-white hover:border-indigo-300'
                    }`}
                  >
                    <p className="text-[9px] font-bold text-slate-400 uppercase tracking-wide leading-none">{mon}</p>
                    <p className="text-sm font-bold text-slate-700 leading-tight">{day}</p>
                    <p className="text-base font-extrabold text-indigo-600 tabular-nums leading-tight">{row.totalAttendance || 0}</p>
                    <p className="text-[8px] text-slate-400 leading-none">total</p>
                  </button>
                )
              })}
            </div>

            {/* Selected Sunday — centred pop-up. Hidden (not closed) while the full
                report view is open on top, so closing that returns here. */}
            {expandedDate && !printRow && (() => {
              const row = rows.find((r) => r.date === expandedDate)
              if (!row) return null
              const sca = row.sundayCellAttendance || {}
              return (
                <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-slate-900/55 backdrop-blur-sm sm:p-6"
                  onClick={closeDetail}>
                <div role="dialog" aria-modal="true" aria-label={`Sunday report ${formatDisplayDate(row.date)}`}
                  onClick={(e) => e.stopPropagation()}
                  className="w-full sm:max-w-5xl max-h-[94vh] sm:max-h-[90vh] sm:min-h-[70vh] overflow-y-auto bg-gradient-to-b from-indigo-50/70 via-white to-white rounded-t-3xl sm:rounded-3xl shadow-2xl ring-1 ring-indigo-200/60">
                  {editingDate === row.date ? (
                    <SundayReportInlineEditor
                      date={row.date}
                      cellCols={cellCols}
                      statTones={STAT_TONES}
                      cellTones={CELL_TONES}
                      userEmail={userProfile?.email || 'unknown'}
                      onDirtyChange={setEditDirty}
                      onCancel={stopEditing}
                      onSaved={(updated) => {
                        // Tile count, pop-up view and totals update in place — no reload.
                        if (updated) setRows((prev) => prev.map((r) => (r.date === updated.date ? { ...r, ...updated } : r)))
                        setEditDirty(false)
                        setEditingDate(null)
                      }}
                    />
                  ) : (<>
                  {/* Colourful header — date, total, actions */}
                  <div className="sticky top-0 z-10 bg-gradient-to-r from-indigo-600 via-violet-600 to-fuchsia-600 text-white px-5 sm:px-7 py-4 sm:py-5 shadow-lg shadow-violet-600/20">
                    <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-14 h-14 rounded-2xl bg-white/15 ring-1 ring-white/30 flex flex-col items-center justify-center leading-none flex-shrink-0">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-white/80">{format(parseISO(row.date), 'MMM')}</span>
                          <span className="text-2xl font-black">{format(parseISO(row.date), 'd')}</span>
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-semibold uppercase tracking-wider text-white/75">{format(parseISO(row.date), 'EEEE')} service</p>
                          <p className="text-xl sm:text-2xl font-black tracking-tight">{formatDisplayDate(row.date)}</p>
                        </div>
                      </div>
                      <div className="flex items-baseline gap-2 rounded-2xl bg-white/15 ring-1 ring-white/25 px-4 py-2">
                        <span className="text-3xl sm:text-4xl font-black tabular-nums leading-none">{row.totalAttendance || 0}</span>
                        <span className="text-xs font-semibold text-white/80">total attendance</span>
                      </div>
                      <div className="flex items-center gap-1.5 ml-auto">
                        <span className="rounded-xl bg-white/90 text-slate-700">
                          <KebabMenu
                            canEdit={canEdit}
                            canDelete={canDelete}
                            deleting={deletingDate === row.date}
                            onEdit={() => { setExpandedCell(null); setEditingDate(row.date) }}
                            onDelete={() => handleDelete(row.date)}
                            onDownload={() => downloadSingleReport(row, cellCols)}
                          />
                        </span>
                        <button
                          type="button"
                          onClick={closeDetail}
                          aria-label="Close"
                          className="w-9 h-9 rounded-xl flex items-center justify-center bg-white/15 hover:bg-white/30 ring-1 ring-white/30 transition"
                        >
                          <svg width="16" height="16" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                            <path d="M2 2l10 10M12 2L2 12"/>
                          </svg>
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="px-4 sm:px-7 py-5 sm:py-6 space-y-6">
                    {/* Attendance breakdown — one colour per group, with its share of the total */}
                    <section>
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2.5">Attendance breakdown</h3>
                      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                        {FIXED_COLS.filter((c) => c.key !== 'totalAttendance').map((c) => {
                          const tone = STAT_TONES[c.key] || STAT_TONES.othersCount
                          const val = Number(row[c.key]) || 0
                          const total = Number(row.totalAttendance) || 0
                          const pct = total > 0 ? Math.min(100, Math.round((val / total) * 100)) : 0
                          return (
                            <div key={c.key} className="rounded-2xl p-3.5 border shadow-sm"
                              style={{ background: `linear-gradient(135deg, ${tone.light}, #ffffff)`, borderColor: `${tone.accent}33` }}>
                              <p className="mb-1 text-[11px] font-bold uppercase tracking-wide truncate" style={{ color: tone.accent }}>{c.label}</p>
                              <p className="text-3xl font-black tabular-nums leading-tight" style={{ color: tone.dark }}>{val}</p>
                              {c.key !== 'totalAdults' && total > 0 && (
                                <>
                                  <div className="mt-2 h-1.5 rounded-full bg-white/80 overflow-hidden">
                                    <div className="h-full rounded-full" style={{ width: `${pct}%`, background: tone.accent }} />
                                  </div>
                                  <p className="mt-1 text-[10px] font-semibold text-slate-500">{pct}% of total</p>
                                </>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    </section>

                    {/* Cell attendance — tap a cell to reveal member names */}
                    {cellCols.length > 0 && (() => {
                      const counts = cellCols.map((c) => (sca[c.id] || []).filter(Boolean).length)
                      const maxCount = Math.max(1, ...counts)
                      const cellTotal = counts.reduce((a, b) => a + b, 0)
                      return (
                      <section>
                        <div className="flex items-baseline justify-between gap-2 mb-2.5">
                          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                            Cell groups <span className="normal-case font-medium text-slate-400">· tap a cell to see names</span>
                          </h3>
                          <span className="text-xs font-bold text-violet-700 bg-violet-100 rounded-full px-2.5 py-0.5 tabular-nums">{cellTotal} from cells</span>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
                          {cellCols.map((c, i) => {
                            const names = (sca[c.id] || []).filter(Boolean)
                            const count = names.length
                            const isOpen = expandedCell === c.id
                            const tone = CELL_TONES[i % CELL_TONES.length]
                            return (
                              <button
                                key={c.id}
                                type="button"
                                disabled={count === 0}
                                onClick={() => setExpandedCell(isOpen ? null : c.id)}
                                className={`text-left rounded-xl px-3 py-2.5 border bg-white transition-all ${count === 0 ? 'opacity-50 cursor-default' : 'cursor-pointer hover:shadow-md active:scale-[0.98]'}`}
                                style={{
                                  background: isOpen ? tone.light : '#fff',
                                  borderColor: isOpen ? tone.accent : '#e2e8f0',
                                }}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-sm font-semibold text-slate-700 truncate">{c.name}</span>
                                  <span className="text-lg font-black tabular-nums flex-shrink-0" style={{ color: tone.accent }}>{count}</span>
                                </div>
                                <div className="mt-1.5 h-1.5 rounded-full overflow-hidden" style={{ background: `${tone.accent}1a` }}>
                                  <div className="h-full rounded-full" style={{ width: `${Math.round((count / maxCount) * 100)}%`, background: tone.accent }} />
                                </div>
                              </button>
                            )
                          })}
                        </div>
                        {expandedCell && (() => {
                          const idx = cellCols.findIndex((x) => x.id === expandedCell)
                          const c = cellCols[idx]
                          const names = (sca[expandedCell] || []).filter(Boolean)
                          if (!c || names.length === 0) return null
                          const tone = CELL_TONES[idx % CELL_TONES.length]
                          return (
                            <div className="mt-3 rounded-2xl border px-4 py-3" style={{ background: tone.light, borderColor: `${tone.accent}40` }}>
                              <p className="text-sm font-bold mb-2" style={{ color: tone.accent }}>{c.name} · {names.length} present</p>
                              <ul className="flex flex-wrap gap-1.5">
                                {names.map((n, i) => (
                                  <li key={i} className="inline-flex items-center bg-white text-xs font-medium text-slate-700 px-2.5 py-1 rounded-full border"
                                    style={{ borderColor: `${tone.accent}40` }}>
                                    {n}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )
                        })()}
                      </section>
                      )
                    })()}

                    {/* Program & Timing — collapsed accordion bars (both start closed) */}
                    {(() => {
                      const program = row.programList || []
                      const timings = row.programTimings || []
                      const bar = (key, title, subtitle, accent, from) => {
                        const open = !!openSecs[key]
                        return (
                          <button type="button" aria-expanded={open}
                            onClick={() => setOpenSecs((s) => ({ ...s, [key]: !s[key] }))}
                            className={`w-full flex items-center gap-3 px-4 py-3 text-left transition-colors ${open ? `bg-gradient-to-r ${from} to-white` : 'bg-white hover:bg-slate-50'}`}>
                            <span className="w-2.5 h-8 rounded-full flex-shrink-0" style={{ background: accent }} />
                            <span className="flex-1 min-w-0">
                              <span className="block text-xs font-bold uppercase tracking-wider" style={{ color: accent }}>{title}</span>
                              <span className="block text-xs text-slate-500 tabular-nums">{subtitle}</span>
                            </span>
                            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"
                              className={`text-slate-400 transition-transform duration-200 ${open ? 'rotate-180' : ''}`}>
                              <path d="M5 8l5 5 5-5" />
                            </svg>
                          </button>
                        )
                      }
                      return (
                        <div className="space-y-2.5">
                          <div className={`rounded-2xl border overflow-hidden ${openSecs.program ? 'border-violet-200 shadow-sm' : 'border-slate-200'}`}>
                            {bar('program', 'Program', program.length ? `${program.length} items in the order of service` : 'No programme saved for this Sunday', '#7c3aed', 'from-violet-50')}
                            {openSecs.program && (
                              <div className="px-3 pb-3 pt-1 bg-white">
                                {program.length === 0 ? (
                                  <p className="px-1 py-2 text-sm text-slate-500">No programme was pushed to Live Control for this Sunday.</p>
                                ) : (
                                  <ol className="grid sm:grid-cols-2 gap-x-6 gap-y-1.5">
                                    {program.map((p, i) => (
                                      <li key={`${p.programName}-${i}`} className="flex items-center gap-2.5 rounded-xl px-3 py-2 bg-violet-50/50 border border-violet-100">
                                        <span className="w-6 h-6 rounded-lg bg-violet-600 text-white text-[11px] font-bold tabular-nums flex items-center justify-center flex-shrink-0">{i + 1}</span>
                                        <span className="text-sm font-semibold text-slate-800 flex-1 min-w-0 truncate">{p.programName}</span>
                                        {p.plannedTime && <span className="text-xs font-semibold text-violet-700 tabular-nums flex-shrink-0">{p.plannedTime}</span>}
                                      </li>
                                    ))}
                                  </ol>
                                )}
                              </div>
                            )}
                          </div>

                          <div className={`rounded-2xl border overflow-hidden ${openSecs.timing ? 'border-amber-200 shadow-sm' : 'border-slate-200'}`}>
                            {bar('timing', 'Timing', timings.length
                              ? `${timings.length} items timed · started ${formatTime(timings[0].startTime)}`
                              : 'No timings recorded', '#d97706', 'from-amber-50')}
                            {openSecs.timing && (
                              <div className="px-3 pb-3 pt-1 bg-white">
                                {timings.length === 0 ? (
                                  <p className="px-1 py-2 text-sm text-slate-500">No start times were recorded in Live Control for this Sunday.</p>
                                ) : (
                                  <div className="grid sm:grid-cols-2 gap-x-6 gap-y-1.5">
                                    {timings.map((t, i) => {
                                      const duration = formatDuration(t.startTime, timings[i + 1]?.startTime)
                                      const tone = CELL_TONES[i % CELL_TONES.length]
                                      return (
                                        <div key={i} className="flex items-center gap-2.5 rounded-xl px-3 py-2 bg-white border border-slate-100 shadow-sm">
                                          <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ background: tone.accent, boxShadow: `0 0 0 3px ${tone.accent}26` }} />
                                          <span className="text-sm text-slate-800 font-semibold flex-1 min-w-0 truncate">{t.programName}</span>
                                          <span className="text-xs font-bold tabular-nums flex-shrink-0" style={{ color: tone.accent }}>{formatTime(t.startTime)}</span>
                                          {duration && (
                                            <span className="flex-shrink-0 px-2 py-0.5 rounded-full text-[11px] tabular-nums font-semibold"
                                              style={{ background: tone.light, color: tone.accent }}>
                                              {duration}
                                            </span>
                                          )}
                                        </div>
                                      )
                                    })}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      )
                    })()}

                    {row.serviceNotes && (
                      <section>
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">Service notes</h3>
                        <p className="whitespace-pre-wrap rounded-2xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-sm text-slate-700">{row.serviceNotes}</p>
                      </section>
                    )}
                  </div>
                  </>)}
                </div>
                </div>
              )
            })()}
          </div>
        )}
      </div>

      {printRow && (
        <SundayReportPrintView
          row={printRow}
          cellCols={cellCols}
          onClose={() => setPrintRow(null)}
        />
      )}
    </div>
  )
}

// Event Management → Program → Bulk Paste Program: read rows copied from Excel / Google
// Sheets (tabs), or typed with commas or pipes, as  Sl No | Program | Duration [| By].
// A header row and markdown table rules are skipped. Rows without a Sl No are numbered
// in the order pasted.

/**
 * Minutes from "15", "15 min", "15m", "00:15", "1:10", "1 hr 10 min", "1h10m", "1.5 hr".
 * Returns null when it can't be read.
 */
export function parseDurationMinutes(raw) {
  const s = String(raw ?? '').trim().toLowerCase()
  if (!s) return null
  const clock = s.match(/^(\d{1,2}):(\d{1,2})(?::\d{1,2})?$/)
  if (clock) {
    const mins = Number(clock[1]) * 60 + Number(clock[2])
    return mins > 0 ? mins : null
  }
  if (/^\d+(\.\d+)?$/.test(s)) {
    const n = Math.round(Number(s))
    return n > 0 ? n : null
  }
  const h = s.match(/(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)(?![a-z])/)
  const m = s.match(/(\d+)\s*(?:m|min|mins|minute|minutes)(?![a-z])/)
  if (!h && !m) return null
  // Nothing else allowed besides the hour/minute parts ("1 hr 10 min", "1h 10m", "1 hr and 10 min").
  const rest = s.replace(/(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)(?![a-z])/, '').replace(/(\d+)\s*(?:m|min|mins|minute|minutes)(?![a-z])/, '').replace(/\band\b|[,\s.]/g, '')
  if (rest) return null
  const mins = Math.round((h ? Number(h[1]) * 60 : 0) + (m ? Number(m[1]) : 0))
  return mins > 0 ? mins : null
}

const isSlNo = (v) => /^\d+\.?$/.test(String(v).trim())
const HEADER = /^(sl\.?\s*no\.?|s\.?\s*no\.?|no\.?|#|sr\.?\s*no\.?|serial)$/i

function splitLine(line) {
  if (line.includes('\t')) return line.split('\t').map((c) => c.trim())
  if (line.includes('|')) {
    const cells = line.split('|').map((c) => c.trim())
    // Markdown-style "| 1 | Worship | 15 |": drop the empty edge cells.
    if (cells[0] === '') cells.shift()
    if (cells.length && cells[cells.length - 1] === '') cells.pop()
    return cells
  }
  if (line.includes(',')) {
    const cells = line.split(',').map((c) => c.trim())
    // A comma inside the program name: first = Sl No, last = Duration, the rest = Program.
    if (cells.length > 3 && isSlNo(cells[0])) return [cells[0], cells.slice(1, -1).join(', '), cells[cells.length - 1]]
    return cells
  }
  return [line.trim()]
}

/**
 * Rows: { key, slNo, program, durationText, by }. Only reads; checking (missing
 * program, unreadable duration) happens on the editable rows, via rowProblem.
 */
export function parseProgramPaste(text) {
  const rows = []
  const lines = String(text || '').split(/\r?\n/)
  let auto = 0
  lines.forEach((line, li) => {
    if (!line.trim()) return
    const cells = splitLine(line)
    if (cells.every((c) => /^:?-{2,}:?$/.test(c) || c === '')) return // markdown rule row
    let slNo = null
    let rest = cells
    if (isSlNo(cells[0])) { slNo = Number(String(cells[0]).replace('.', '')); rest = cells.slice(1) }
    const [program = '', durationText = '', by = ''] = rest
    // Header: "Sl No | Program | Duration", "# | Programme | Time", …
    if (slNo === null && (HEADER.test(cells[0]) || (/^program/i.test(program || cells[0]) && parseDurationMinutes(durationText || cells[1]) === null))) return
    if (slNo === null && rest.length < 2) {
      // A lone word/line: treat as a program with no duration yet.
      rows.push({ key: `r${li}`, slNo: null, program: cells[0], durationText: '', by: '' })
      return
    }
    rows.push({ key: `r${li}`, slNo, program, durationText, by })
  })
  // Missing Sl Nos: number after the highest one given, in pasted order.
  const max = rows.reduce((m, r) => (Number.isFinite(r.slNo) ? Math.max(m, r.slNo) : m), 0)
  auto = max
  rows.forEach((r) => { if (!Number.isFinite(r.slNo)) { auto += 1; r.slNo = auto } })
  // Order by Sl No (stable, so equal numbers keep the pasted order).
  return rows.sort((a, b) => a.slNo - b.slNo)
}

/** What a preview row still needs ('' when it can be saved). */
export function rowProblem(r) {
  if (!String(r.program || '').trim()) return 'Add the program name'
  if (!Number.isFinite(Number(r.slNo)) || Number(r.slNo) <= 0) return 'Sl No must be a number'
  if (parseDurationMinutes(r.durationText) === null) return 'Duration not understood (e.g. 15, 15 min, 00:15, 1 hr 10 min)'
  return ''
}

/** "HH:mm" → "6:00 PM". */
export function formatTime12(hhmm) {
  const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/)
  if (!m) return ''
  const h = Number(m[1])
  return `${((h + 11) % 12) + 1}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`
}

/** "HH:mm" + minutes → "HH:mm" (wraps past midnight). */
export function addMinutesHHmm(hhmm, minutes) {
  const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/)
  if (!m) return ''
  const day = 24 * 60
  const t = (((Number(m[1]) * 60 + Number(m[2]) + (Number(minutes) || 0)) % day) + day) % day
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
}

/** "70" → "1 hr 10 min", "15" → "15 min". */
export function formatMinutes(mins) {
  const n = Number(mins) || 0
  const h = Math.floor(n / 60)
  const m = n % 60
  return h ? `${h} hr${m ? ` ${m} min` : ''}` : `${m} min`
}

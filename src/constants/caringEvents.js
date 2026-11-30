// Caring → Events: pastoral lifecycle events and what each one writes into the
// linked PCS profiles. Wording for the event types and certificates lives here.

export const CARING_EVENT_TYPES = [
  { key: 'baptism',    label: 'Baptism Service',          short: 'Baptism',    codePrefix: 'BAP', certTitle: 'Certificate of Baptism' },
  { key: 'marriage',   label: 'Marriage / Holy Matrimony', short: 'Marriage',   codePrefix: 'MAR', certTitle: 'Certificate of Holy Matrimony' },
  { key: 'dedication', label: 'Baby Dedication',          short: 'Dedication', codePrefix: 'DED', certTitle: 'Certificate of Dedication' },
  { key: 'burial',     label: 'Burial / Funeral Service', short: 'Burial',     codePrefix: 'BUR', certTitle: 'Record of Christian Burial' },
]

export const caringEventType = (key) => CARING_EVENT_TYPES.find((t) => t.key === key) || CARING_EVENT_TYPES[0]

export const CARING_EVENT_DEFAULT_VENUE = 'River of Life Christian Church, Bangalore'
export const CARING_EVENT_CHURCH_NAME = 'River of Life Christian Church'
export const CARING_EVENT_CHURCH_PLACE = 'Bangalore'

/** Next batch code for a type in a year, e.g. "BAP-2026-B3" when two already exist. */
export function suggestBatchCode(type, date, events) {
  const year = String(date || '').slice(0, 4) || String(new Date().getFullYear())
  const prefix = `${caringEventType(type).codePrefix}-${year}-B`
  const used = events
    .map((e) => String(e.batchCode || ''))
    .filter((c) => c.startsWith(prefix))
    .map((c) => Number(c.slice(prefix.length)) || 0)
  return `${prefix}${(used.length ? Math.max(...used) : 0) + 1}`
}

export const serialLabel = (n) => `#${String(n).padStart(2, '0')}`

/** Display name of a participant row (a couple for marriage, the child for dedication). */
export function participantTitle(type, p) {
  if (type === 'marriage') return [p.name, p.spouse?.name].filter(Boolean).join(' & ')
  if (type === 'dedication') return p.childName || ''
  return p.name || ''
}

// ── Baptism serial numbers run continuously across every batch (Nov 2026, user's
// call): batches in date order (oldest first), #01 onward, never restarting per
// batch. A batch's first serial = how many people are on all the batches before
// it + 1 — counted from the participants themselves, never from stored serials,
// so stale or per-batch numbers can't offset it. `baptismSerialRenumbering`
// re-indexes every stored serial the same way.

const baptismBatchOrder = (a, b) =>
  String(a.date || '').localeCompare(String(b.date || ''))
  || String(a.batchCode || '').localeCompare(String(b.batchCode || ''))
  || String(a.createdAt?.toISOString?.() || '').localeCompare(String(b.createdAt?.toISOString?.() || ''))

/**
 * First serial for a baptism batch: participants on every OTHER baptism batch that
 * comes before it (by date, then batch code) + 1. `batch` = { id?, date, batchCode }.
 */
export function baptismSerialStart(events, batch) {
  const before = (events || []).filter((e) => e.type === 'baptism' && e.id !== batch?.id
    && baptismBatchOrder(e, { createdAt: null, ...batch }) < 0)
  return before.reduce((sum, e) => sum + (e.participants?.length || 0), 0) + 1
}

/** Baptism participants of one batch numbered start, start+1, … in row order. */
export function numberBaptismBatch(participants, events, batch) {
  const start = baptismSerialStart(events, batch)
  return participants.map((p, i) => ({ ...p, serialNo: start + i }))
}

/**
 * Re-index every baptism serial in batch order (oldest batch first, row order within
 * a batch). Returns only the events whose numbers change: [{ event, participants }].
 */
export function baptismSerialRenumbering(events) {
  let n = 0
  const out = []
  for (const ev of (events || []).filter((e) => e.type === 'baptism').sort(baptismBatchOrder)) {
    const participants = (ev.participants || []).map((p) => ({ ...p, serialNo: ++n }))
    if (participants.some((p, i) => Number(ev.participants[i].serialNo) !== p.serialNo)) out.push({ event: ev, participants })
  }
  return out
}

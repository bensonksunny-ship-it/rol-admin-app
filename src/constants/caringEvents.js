// Caring → Events: pastoral lifecycle events and what each one writes into the
// linked PCS profiles. Wording for the event types and certificates lives here.

export const CARING_EVENT_TYPES = [
  { key: 'baptism',    label: 'Baptism Service',          short: 'Baptism',    codePrefix: 'BAP', certTitle: 'Certificate of Baptism' },
  { key: 'marriage',   label: 'Marriage / Holy Matrimony', short: 'Marriage',   codePrefix: 'MAR', certTitle: 'Certificate of Holy Matrimony' },
  { key: 'engagement', label: 'Marriage Engagement',      short: 'Engagement', codePrefix: 'ENG', certTitle: 'Record of Engagement' },
  { key: 'dedication', label: 'Baby Dedication',          short: 'Dedication', codePrefix: 'DED', certTitle: 'Certificate of Dedication' },
  { key: 'burial',     label: 'Burial / Funeral Service', short: 'Burial',     codePrefix: 'BUR', certTitle: 'Record of Christian Burial' },
]

/** Events whose participant rows are a couple (partner + spouse): Marriage and Engagement. */
export const isCoupleEvent = (type) => type === 'marriage' || type === 'engagement'

/**
 * Marriage / Engagement: is our church presiding (our pastor officiates, our
 * register) or only participating (a member bride / groom, officiated elsewhere)?
 * Events saved before this field existed count as presiding.
 */
export const CHURCH_ROLES = {
  presiding: { label: 'Church Presiding', option: 'Presiding (Our Church Officiates)', cls: 'bg-emerald-100 text-emerald-700 border-emerald-200' },
  participating: { label: 'Participating', option: 'Participating (Member Bride / Groom)', cls: 'bg-sky-100 text-sky-700 border-sky-200' },
}
/** Which partner(s) our church represents at a Marriage / Engagement. */
export const CHURCH_SIDES = {
  bride: { label: 'Bride Side', option: 'Bride Side', hint: 'Bride is from our church', cls: 'bg-pink-100 text-pink-700 border-pink-200' },
  groom: { label: 'Groom Side', option: 'Groom Side', hint: 'Groom is from our church', cls: 'bg-blue-100 text-blue-700 border-blue-200' },
  both: { label: 'Both Sides', option: 'Both Bride & Groom', hint: 'Both are from our church', cls: 'bg-violet-100 text-violet-700 border-violet-200' },
}
/** Saved side, or null (events saved before this field existed show no side badge). */
export const churchSideOf = (ev) => (isCoupleEvent(ev?.type) && CHURCH_SIDES[ev.churchSide] ? ev.churchSide : null)

export const churchRoleOf = (ev) => (isCoupleEvent(ev?.type) ? (ev.churchRole === 'participating' ? 'participating' : 'presiding') : null)

export const caringEventType = (key) => CARING_EVENT_TYPES.find((t) => t.key === key) || CARING_EVENT_TYPES[0]

export const CARING_EVENT_DEFAULT_VENUE = 'River of Life Christian Church, Bangalore'
export const CARING_EVENT_CHURCH_NAME = 'River of Life Christian Church'
export const CARING_EVENT_CHURCH_PLACE = 'Bangalore'

/**
 * Next batch code for a type: `<PREFIX>-<event year>-B<N>`. N runs on per event
 * type across all years and never resets (Dec 2026, user's call): last Marriage
 * MAR-2026-B8 → next MAR-2027-B9. Each type (BAP / MAR / ENG / DED / BUR) has its
 * own series, read from every existing code with that type's prefix.
 */
export function suggestBatchCode(type, date, events) {
  const year = String(date || '').slice(0, 4) || String(new Date().getFullYear())
  const pfx = caringEventType(type).codePrefix
  const re = new RegExp(`^${pfx}-\\d{4}-B(\\d+)\\s*$`, 'i')
  const used = (events || [])
    .map((e) => re.exec(String(e.batchCode || '').trim()))
    .filter(Boolean)
    .map((m) => Number(m[1]) || 0)
  return `${pfx}-${year}-B${(used.length ? Math.max(...used) : 0) + 1}`
}

export const serialLabel = (n) => `#${String(n).padStart(2, '0')}`

/** Display name of a participant row (a couple for marriage, the child for dedication).
 *  Everyday Display Name; certificates use the official name instead. */
const shownName = (x) => String(x?.displayName || '').trim() || x?.name || ''
export function participantTitle(type, p) {
  if (isCoupleEvent(type)) return [shownName(p), shownName(p.spouse)].filter(Boolean).join(' & ')
  if (type === 'dedication') return p.childName || ''
  return shownName(p)
}

/**
 * Marriage / Engagement partner of a row. Older events stored couple rows
 * ({ ...partner1, spouse: partner2 }); since Dec 2026 participants are added one by
 * one, and an event listing exactly two individuals pairs them with each other.
 */
export function couplePartnerOf(ev, p) {
  if (p?.spouse) return p.spouse
  const list = ev?.participants || []
  if (!p || !isCoupleEvent(ev?.type) || list.length !== 2 || list.some((x) => x.spouse)) return null
  return list.find((x) => x.key !== p.key) || null
}

// ── Baptism serial numbers run continuously across every batch (Nov 2026, user's
// call): batches in date order (oldest first), #01 onward, never restarting per
// batch. A batch's first serial = how many people are on all the batches before
// it + 1 — counted from the participants themselves, never from stored serials,
// so stale or per-batch numbers can't offset it. `baptismSerialRenumbering`
// re-indexes every stored serial the same way.

// ── One row per person in a baptism batch (Dec 2026) ─────────────────────────
// "Add to Batch" once appended someone already on the batch (BAP-2026-B10: Priya
// twice). Two rows are the same person when they share the application, PCS entry,
// D-Light visitor or person record — or have the same name and one row has none of
// those (a typed-in name). Two different people who merely share a name are kept.
const normName = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ')
const personKeys = (p) => [
  p?.applicationId && `a:${p.applicationId}`, p?.pcsEntryId && `p:${p.pcsEntryId}`,
  p?.visitorId && `v:${p.visitorId}`, p?.personId && `x:${p.personId}`,
].filter(Boolean)
export function sameEventPerson(a, b) {
  const ka = personKeys(a)
  const kb = personKeys(b)
  if (ka.some((k) => kb.includes(k))) return true
  return (!ka.length || !kb.length) && !!normName(a?.name) && normName(a?.name) === normName(b?.name)
}
const LINK_FIELDS = ['applicationId', 'pcsEntryId', 'visitorId', 'personId', 'membershipNumber']
/**
 * Baptism rows with repeats removed: the first row (lowest serial) is kept and takes
 * any link it lacks from the dropped one. Returns null when there is nothing to drop.
 */
export function dedupeBaptismParticipants(participants) {
  const out = []
  let dropped = 0
  for (const p of participants || []) {
    const i = out.findIndex((q) => sameEventPerson(q, p))
    if (i < 0) { out.push(p); continue }
    dropped++
    const fill = Object.fromEntries(LINK_FIELDS.filter((f) => !out[i][f] && p[f]).map((f) => [f, p[f]]))
    out[i] = { ...out[i], ...fill }
  }
  return dropped ? out : null
}
const uniqueBaptismRows = (participants) => dedupeBaptismParticipants(participants) || participants || []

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
  return before.reduce((sum, e) => sum + uniqueBaptismRows(e.participants).length, 0) + 1
}

/** Baptism participants of one batch numbered start, start+1, … in row order. */
export function numberBaptismBatch(participants, events, batch) {
  const start = baptismSerialStart(events, batch)
  return participants.map((p, i) => ({ ...p, serialNo: start + i }))
}

/**
 * Re-index every baptism serial in batch order (oldest batch first, row order within
 * a batch), dropping repeated people. Returns only the events whose rows change:
 * [{ event, participants }].
 */
export function baptismSerialRenumbering(events) {
  let n = 0
  const out = []
  for (const ev of (events || []).filter((e) => e.type === 'baptism').sort(baptismBatchOrder)) {
    // Repeated people are dropped here too, so the batch shows (and is re-saved) once each.
    const rows = uniqueBaptismRows(ev.participants)
    const participants = rows.map((p) => ({ ...p, serialNo: ++n }))
    if (rows.length !== (ev.participants || []).length
      || participants.some((p, i) => Number(ev.participants[i].serialNo) !== p.serialNo)) out.push({ event: ev, participants })
  }
  return out
}

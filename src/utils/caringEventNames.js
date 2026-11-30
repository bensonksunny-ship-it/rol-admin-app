// Caring events (Baptism / Dedication / Marriage) keep a copy of each person's name
// on the event — the participant, a marriage partner (spouse) and dedication
// parents — taken when they were added. A rename in Visitors / PCS / People
// Directory must reach those copies too (user's rule, Nov 2026).

/**
 * Returns `participants` with every person reference's name replaced by
 * `nameFor(ref)` where that gives a different non-empty name, or null when
 * nothing changed. A ref is { name, pcsEntryId?, visitorId?, personId? }.
 */
export function renameEventParticipants(participants, nameFor) {
  if (!Array.isArray(participants)) return null
  let changed = false
  const fix = (ref) => {
    if (!ref || typeof ref !== 'object') return ref
    const next = String(nameFor(ref) || '').trim()
    if (!next || next === String(ref.name || '').trim()) return ref
    changed = true
    return { ...ref, name: next }
  }
  const out = participants.map((p) => {
    let row = fix(p)
    if (row.spouse) { const s = fix(row.spouse); if (s !== row.spouse) row = { ...row, spouse: s } }
    if (Array.isArray(row.parents)) {
      const parents = row.parents.map(fix)
      if (parents.some((x, i) => x !== row.parents[i])) row = { ...row, parents }
    }
    return row
  })
  return changed ? out : null
}

/**
 * Name lookup for event refs from the live PCS list (by pcsEntryId, then by
 * visitorId) and D-Light visitors (by visitorId) — the person's current name.
 */
export function liveNameLookup(pcsEntries = [], visitors = []) {
  const byPcs = new Map(pcsEntries.map((e) => [e.id, e.name]))
  const byVid = new Map()
  visitors.forEach((v) => { if (v?.id && v.name && !v.mergedInto) byVid.set(v.id, v.name) })
  pcsEntries.forEach((e) => { if (e.visitorId && e.name) byVid.set(e.visitorId, e.name) }) // PCS wins
  return (ref) => (ref.pcsEntryId && byPcs.get(ref.pcsEntryId)) || (ref.visitorId && byVid.get(ref.visitorId)) || ''
}

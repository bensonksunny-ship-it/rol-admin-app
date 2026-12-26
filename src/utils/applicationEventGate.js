// Dec 2026, user's rule: a Baptism, Marriage or Baby Dedication application is offered
// only once the event exists (Caring → Events) and this person has been added to it.
// Until then its button is not shown at all. Applications already opened stay reachable.
// Membership has no event, so it is not covered here.
import { findMarriageEventFor, refMatchesPerson } from './marriageCouple'

const norm = (v) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ')

// A dedication row lists the child; the application is the parents'. It is this
// person's when they (or their spouse) are a linked parent, or the child is theirs.
function isDedicationRowOf(row, person) {
  const parents = row.parents || []
  if (parents.some((x) => refMatchesPerson(x, person)
    || (person.spouseVisitorId && x.visitorId === person.spouseVisitorId))) return true
  const kids = person.children || []
  if (row.riverKidsChildId) return kids.some((c) => c.riverKidsChildId === row.riverKidsChildId)
  // A typed-in child with no parent linked: only the name is left to go by.
  return !parents.length && !!norm(row.childName) && kids.some((c) => norm(c.name) === norm(row.childName))
}

/**
 * The open (not completed / cancelled) event of this application type that the person
 * is on, or null. `person` = { id (PCS entry), visitorId, personId, phone, email, name,
 * legalName, displayName } plus, for dedication, { spouseVisitorId, children }.
 */
export function applicationEventFor(type, events, person) {
  const open = (events || []).filter((e) => e.type === type && e.status !== 'completed' && e.status !== 'cancelled')
  if (type === 'marriage') return findMarriageEventFor(open, person)?.event || null
  const isMine = type === 'dedication' ? isDedicationRowOf : (row, who) => !!refMatchesPerson(row, who)
  return open.find((e) => (e.participants || []).some((row) => isMine(row, person))) || null
}

/**
 * Index of the row a dedication application belongs to on an event its child was
 * already added to, or -1: same child's name, else the only unlinked row of that parent.
 */
export function dedicationRowIndexFor(participants, app) {
  const free = (participants || []).map((p, i) => ({ p, i })).filter(({ p }) => !p.applicationId || p.applicationId === app.id)
  const linked = free.find(({ p }) => p.applicationId === app.id)
  if (linked) return linked.i
  const ofParent = free.filter(({ p }) => (p.parents || []).some((x) => x.pcsEntryId && x.pcsEntryId === app.pcsEntryId))
  const named = (list) => list.filter(({ p }) => norm(app.childName) && norm(p.childName) === norm(app.childName))
  const hit = named(ofParent)[0] || (ofParent.length === 1 ? ofParent[0] : null)
    || named(free.filter(({ p }) => !(p.parents || []).length))[0]
  return hit ? hit.i : -1
}

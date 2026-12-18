import { couplePartnerOf } from '../constants/caringEvents'

// Caring > Events: which application belongs to an event participant (shared by
// EventApplicationProgress and the Baptism Service table's Docs / Records column).

const newest = (a, b) => (b.submittedAt?.getTime?.() || b.createdAt?.getTime?.() || 0) - (a.submittedAt?.getTime?.() || a.createdAt?.getTime?.() || 0)

/** The participant's application: the one the event row links, else one linked to
 *  this event, else the person's newest open one of the event's type. */
export function findApplication(ev, p, apps, taken) {
  if (p.applicationId) return { app: apps.find((a) => a.id === p.applicationId) || null, missing: !apps.some((a) => a.id === p.applicationId) }
  const partner = couplePartnerOf(ev, p)
  const owners = [p.pcsEntryId, partner?.pcsEntryId, ...(p.parents || []).map((x) => x.pcsEntryId)].filter(Boolean)
  if (!owners.length) return { app: null }
  const linkField = ev.type === 'engagement' ? 'linkedEngagementEventId' : 'linkedEventId'
  const mine = apps.filter((a) => owners.includes(a.pcsEntryId) && (!taken.has(a.id) || isCouple(ev)))
  const linked = mine.find((a) => a[linkField] === ev.id)
  const open = mine.filter((a) => a.status !== 'rejected' && (!a[linkField] || a[linkField] === ev.id)).sort(newest)[0]
  return { app: linked || open || null }
}
const isCouple = (ev) => ev.type === 'marriage' || ev.type === 'engagement'

import { useEffect, useState } from 'react'
import { CalendarCheck2 } from 'lucide-react'
import { subscribeCaringEvents } from '../../services/firestore'
import { refMatchesPerson } from '../../utils/marriageCouple'
import { caringEventType, serialLabel, isCoupleEvent, CHURCH_ROLES, churchRoleOf, CHURCH_SIDES, churchSideOf, couplePartnerOf } from '../../constants/caringEvents'

const HEADING = { baptism: 'Baptism Details', engagement: 'Engagement Details', marriage: 'Wedding Details', dedication: 'Dedication Details' }

const fmtDate = (iso) => {
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})/)
  return m ? `${m[3]}/${m[2]}/${m[1]}` : ''
}
const fmtTime = (hhmm) => {
  const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/)
  if (!m) return ''
  const h = Number(m[1])
  return `${((h + 11) % 12) + 1}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`
}

/** The Caring event an application is on: by linkedEventId, else the participant row
 *  carrying its applicationId, else (no application link yet) its PCS entry. */
// A couple row matches either partner's PCS entry.
// Shown inside application forms: the Official Name.
const official = (x) => String(x?.legalName || '').trim() || x?.name || ''
// `who` = { id (PCS entry), visitorId, personId } — any id ties a ref to this person.
const isMe = (ref, who) => !!ref && refMatchesPerson(ref, who) === 'id'
const isPerson = (p, who) => !!who && (isMe(p, who) || isMe(p.spouse, who))

function findLinkedEvent(events, type, app, who) {
  const ofType = (events || []).filter((e) => e.type === type)
  const rowOf = (ev) => (ev.participants || []).find((p) => (app?.id && p.applicationId === app.id) || isPerson(p, who))
  // An engagement links the marriage application through its own field.
  const linkId = type === 'engagement' ? app?.linkedEngagementEventId : app?.linkedEventId
  const byId = linkId && ofType.find((e) => e.id === linkId)
  if (byId) return { event: byId, row: rowOf(byId) || null }
  for (const ev of ofType) {
    const row = (ev.participants || []).find((p) => app?.id && p.applicationId === app.id)
    if (row) return { event: ev, row }
  }
  if (who) {
    // Newest event first (subscribeCaringEvents sorts newest date first).
    for (const ev of ofType) {
      const row = (ev.participants || []).find((p) => isPerson(p, who))
      if (row) return { event: ev, row }
    }
  }
  return null
}

/**
 * "Linked Event / Baptism Details" — shown inside a Baptism / Dedication / Marriage
 * application form. Reads the Caring event live, so editing the event (date, time,
 * venue, officiant, notes, order) shows here straight away. Renders nothing when the
 * person isn't on an event of that type yet.
 */
// preferredDate: the application's preferable date (engagement) — shown beside the
// event date, and in its place while the event has no date yet.
// fallback: rendered when the person isn't on an event of this type.
// person: { id, visitorId, personId } — finds rows added before the PCS link existed.
export default function LinkedEventCard({ type, app, pcsEntryId, person = null, preferredDate = '', fallback = null, className = '' }) {
  const [events, setEvents] = useState(null)
  useEffect(() => subscribeCaringEvents(setEvents, () => setEvents([])), [])
  if (!events) return null
  const meId = pcsEntryId || app?.pcsEntryId
  const who = person ? { ...person, id: person.id || meId } : meId ? { id: meId } : null
  const hit = findLinkedEvent(events, type, app, who)
  if (!hit) return fallback
  const { event: ev, row } = hit
  const t = caringEventType(ev.type)
  const done = ev.status === 'completed'
  const order = row ? (ev.participants || []).indexOf(row) + 1 : 0
  // Couple events: the other partner (from this person's side when known).
  const other = row && isCoupleEvent(ev.type) ? couplePartnerOf(ev, row) : null
  const partner = !row || !isCoupleEvent(ev.type) ? ''
    : isMe(row.spouse, who) ? official(row) : official(other)
  const couple = row && isCoupleEvent(ev.type) ? [official(row), official(other)].filter(Boolean).join(' & ') : ''
  const fields = [
    ['Event Type', t.label],
    ['Church Role', churchRoleOf(ev) ? CHURCH_ROLES[churchRoleOf(ev)].option : ''],
    ['Church Representation / Side', churchSideOf(ev) ? `${CHURCH_SIDES[churchSideOf(ev)].option} (${CHURCH_SIDES[churchSideOf(ev)].hint})` : ''],
    ['Date', fmtDate(ev.date) || (preferredDate ? 'To be fixed' : '')],
    ['Preferable Date (from application)', fmtDate(preferredDate)],
    ['Time', fmtTime(ev.time)],
    ['Batch / Event Code', ev.batchCode],
    [couple && !partner ? 'Couple' : 'Partner', partner || couple],
    ['Officiating Pastor / Minister', ev.officiant],
    ['Venue / Church Location', ev.venue],
    ['Serial No.', row?.serialNo ? serialLabel(row.serialNo) : ''],
    ['Order in event', order ? `${order} of ${(ev.participants || []).length}` : ''],
  ].filter(([, v]) => v)
  return (
    <section className={`rounded-2xl border border-indigo-200 bg-gradient-to-br from-indigo-50 to-white p-4 space-y-3 ${className}`}>
      <div className="flex flex-wrap items-center gap-2">
        <CalendarCheck2 className="w-4 h-4 text-indigo-600" />
        <h4 className="text-xs font-bold uppercase tracking-wider text-indigo-800">Linked Event{HEADING[ev.type] ? ` / ${HEADING[ev.type]}` : ''}</h4>
        <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-indigo-600 text-white">Linked to {ev.batchCode || t.short}</span>
        {churchRoleOf(ev) && (
          <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${CHURCH_ROLES[churchRoleOf(ev)].cls}`}>{CHURCH_ROLES[churchRoleOf(ev)].label}</span>
        )}
        {churchSideOf(ev) && (
          <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${CHURCH_SIDES[churchSideOf(ev)].cls}`}>{CHURCH_SIDES[churchSideOf(ev)].label}</span>
        )}
        <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${done ? 'bg-emerald-100 text-emerald-700 border border-emerald-200' : 'bg-amber-100 text-amber-800 border border-amber-200'}`}>
          {done ? `Completed${ev.date ? `: ${fmtDate(ev.date)}` : ''}` : `Scheduled${ev.date ? `: ${fmtDate(ev.date)}` : ''}`}
        </span>
      </div>
      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {fields.map(([k, v]) => (
          <div key={k} className="min-w-0 rounded-xl bg-white border border-indigo-100 px-3 py-2">
            <dt className="text-[9px] font-bold uppercase tracking-wider text-slate-400">{k}</dt>
            <dd className="text-sm text-slate-800 break-words">{v}</dd>
          </div>
        ))}
        {ev.notes && (
          <div className="sm:col-span-2 min-w-0 rounded-xl bg-white border border-indigo-100 px-3 py-2">
            <dt className="text-[9px] font-bold uppercase tracking-wider text-slate-400">Notes</dt>
            <dd className="text-sm text-slate-800 whitespace-pre-wrap break-words">{ev.notes}</dd>
          </div>
        )}
      </dl>
    </section>
  )
}

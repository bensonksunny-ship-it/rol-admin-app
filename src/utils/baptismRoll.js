import { baptismSerialRenumbering, serialLabel } from '../constants/caringEvents'
import { findApplication } from './eventApplicationMatch'

// Batch + Roll No. at the top of a Baptism application (Dec 2026, user's call). Both come
// from the baptism batch in Caring → Events ("BAP-2026-B10", "#44"). They are copied onto
// the application (batchCode, rollNo) by components/caring/BaptismRollSync.jsx, because
// the applicant's own link cannot read events.

/** { batch, roll } as shown, '' where not on a batch yet. */
export const baptismRoll = (app) => ({
  batch: String(app?.batchCode || '').trim(),
  roll: Number(app?.rollNo) ? serialLabel(app.rollNo) : '',
})
/** "Batch BAP-2026-B10 · Roll No. #44", or ''. */
export const baptismRollText = (app) => {
  const { batch, roll } = baptismRoll(app)
  return [batch && `Batch ${batch}`, roll && `Roll No. ${roll}`].filter(Boolean).join(' · ')
}

/** Applications whose copy differs from the events: [{ id, batchCode, rollNo }]. Someone
 *  taken off their batch gets both cleared. Roll numbers are the continuous ones the
 *  Events page shows (baptismSerialRenumbering), even before it has re-saved them. */
export function baptismRollChanges(apps, events) {
  const fixed = new Map(baptismSerialRenumbering(events).map((r) => [r.event.id, r.participants]))
  const taken = new Set()
  const now = new Map()
  for (const ev of (events || []).filter((e) => e.type === 'baptism')) {
    for (const p of fixed.get(ev.id) || ev.participants || []) {
      const { app } = findApplication(ev, p, apps, taken)
      if (!app) continue
      taken.add(app.id)
      now.set(app.id, { batchCode: String(ev.batchCode || '').trim(), rollNo: Number(p.serialNo) || null })
    }
  }
  return apps.map((a) => ({ a, want: now.get(a.id) || { batchCode: '', rollNo: null } }))
    .filter(({ a, want }) => (a.batchCode || '') !== want.batchCode || (a.rollNo || null) !== want.rollNo)
    .map(({ a, want }) => ({ id: a.id, ...want }))
}

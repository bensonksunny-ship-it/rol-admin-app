import { useEffect } from 'react'
import { subscribeApplicationsByStatus, subscribeCaringEvents, updateBaptismApplication } from '../../services/firestore'
import { baptismRollChanges } from '../../utils/baptismRoll'

/**
 * Headless, mounted once for Caring staff and the Founder (as SharedDocumentsSync): copies
 * each candidate's batch code + roll number from Caring → Events onto their Baptism
 * application, so the form, its printout and the applicant's link show them. Writes only
 * what changed; the first run fills in existing applications.
 */
export default function BaptismRollSync() {
  useEffect(() => {
    let apps = null
    let events = null // stays null when unreadable: never clear numbers on a failed read
    let timer = null
    // Wait for both feeds to settle (an event save touches the event, then the applications).
    const check = () => {
      clearTimeout(timer)
      if (!apps || !events) return
      timer = setTimeout(() => {
        for (const { id, ...roll } of baptismRollChanges(apps, events)) {
          updateBaptismApplication(id, roll).catch((e) => console.error('BaptismRollSync:', e?.code || e))
        }
      }, 2000)
    }
    const unsubs = [
      subscribeApplicationsByStatus('baptism', ['pending', 'submitted', 'info_requested', 'approved'], (list) => { apps = list; check() }, () => { apps = null }),
      subscribeCaringEvents((list) => { events = list; check() }, () => { events = null }),
    ]
    return () => { clearTimeout(timer); unsubs.forEach((u) => u()) }
  }, [])
  return null
}

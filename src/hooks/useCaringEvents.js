import { useEffect, useState } from 'react'
import { subscribeCaringEvents } from '../services/firestore'

/** Live Caring events (newest first); null while loading, [] when unreadable. */
export default function useCaringEvents(enabled = true) {
  const [events, setEvents] = useState(null)
  useEffect(() => {
    if (!enabled) return undefined
    return subscribeCaringEvents(setEvents, () => setEvents([]))
  }, [enabled])
  return enabled ? events : null
}

import { useEffect, useRef, useState } from 'react'
import {
  subscribeEventLiveLink,
  subscribeEventLive,
  mergeEventLiveIntoEvent,
  updateDepartmentEvent,
} from '../../services/firestore'

/**
 * Event Management → Live Control: keeps the selected event in step with its
 * public share link (/live/{eventId}?token=…). Returns { link, live }
 * (live: undefined while loading, null when the link's public record is gone).
 * When `enabled` (a signed-in editor has the event open), every volunteer change on
 * the link — START / NEXT / undo, attendance, walk-in guests — is merged into the
 * event's own record (timings + attendance only) and handed to onApply for the
 * screen. Staff changes travel the other way inside updateDepartmentEvent.
 */
export default function useEventLiveSync(eventId, { enabled, getEvent, onApply }) {
  const [linkState, setLinkState] = useState({ eventId: null, link: null })
  const [liveState, setLiveState] = useState({ token: null, live: null })
  const getEventRef = useRef(getEvent)
  const onApplyRef = useRef(onApply)
  const lastOpsRef = useRef(0)
  useEffect(() => {
    getEventRef.current = getEvent
    onApplyRef.current = onApply
  })

  useEffect(() => {
    if (!eventId) return undefined
    return subscribeEventLiveLink(eventId, (link) => setLinkState({ eventId, link }))
  }, [eventId])

  const link = linkState.eventId === eventId ? linkState.link : null
  const token = link?.token || null

  useEffect(() => {
    if (!token) return undefined
    lastOpsRef.current = 0
    return subscribeEventLive(token, (live) => {
      setLiveState({ token, live })
      if (!enabled || !live || live.opsBy !== 'volunteer') return
      const at = live.opsAt?.toMillis?.() || 0
      if (at && at <= lastOpsRef.current) return
      lastOpsRef.current = at
      const ev = getEventRef.current?.()
      if (!ev || ev.id !== live.eventId) return
      const merged = mergeEventLiveIntoEvent(ev, live)
      onApplyRef.current?.(merged)
      updateDepartmentEvent(ev.id, merged, { mirror: false }).catch(() => {})
    })
  }, [token, enabled])

  return { link, live: token && liveState.token === token ? liveState.live : undefined }
}

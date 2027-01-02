// Event Management → Live Control → Share Live Link: the link's address and expiry.

const LIVE_APP = 'https://rol-admin-app.vercel.app'

/**
 * Where shared links must point. A link made on this computer's dev server, a home
 * network address or a Vercel preview (which asks for a Vercel login) can't be opened
 * on anyone else's phone, so those use the live app. Same database either way.
 */
export function shareOrigin(loc = window.location) {
  const h = loc.hostname
  const local = h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h === '[::1]'
    || /^(127|10)\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\./.test(h)
  const preview = h.endsWith('.vercel.app') && loc.origin !== LIVE_APP
  return local || preview ? LIVE_APP : loc.origin
}

export const eventLiveUrl = (eventId, token, loc) =>
  `${shareOrigin(loc)}/live/${encodeURIComponent(eventId)}?token=${encodeURIComponent(token)}`

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** Has a "stops working after" day ('YYYY-MM-DD') already passed? '' = never expires. */
export const liveLinkExpired = (expiresOn, now = new Date()) => !!expiresOn && String(expiresOn) < iso(now)

/**
 * Suggested last day: the day after the event, so a service that runs past midnight
 * (Watch Night) isn't cut off. No expiry when the event has no date or is over.
 */
export function defaultLiveExpiry(eventDate, now = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(eventDate || ''))
  if (!m) return ''
  const day = iso(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1))
  return liveLinkExpired(day, now) ? '' : day
}

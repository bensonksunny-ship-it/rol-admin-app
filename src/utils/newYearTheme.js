// New Year app theme (Dec 2026): which events use it, which year it welcomes and
// when it ends. Kept free of Firebase; saved by syncEventAppTheme (firestore.js).

const NEW_YEAR_NAME = /new\s*year|watch\s*-?\s*night/i

/** Is this a New Year event, by its name? It gets the New Year theme, never Christmas. */
export const isNewYearEvent = (ev) => NEW_YEAR_NAME.test(String(ev?.name || ''))

/** Is the New Year theme switched on for this event (on unless switched off)? */
export const eventNewYearThemeOn = (ev) => isNewYearEvent(ev) && ev?.newYearTheme !== false

const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** The year being welcomed: from the event's date (July on = next year), else its name, else today. */
export function newYearOf(ev, now = new Date()) {
  const from = (y, m) => (m >= 7 ? y + 1 : y)
  const d = /^(\d{4})-(\d{2})-\d{2}$/.exec(String(ev?.date || ''))
  if (d) return from(Number(d[1]), Number(d[2]))
  const named = String(ev?.name || '').match(/20\d{2}/g)
  if (named) return Math.max(...named.map(Number))
  return from(now.getFullYear(), now.getMonth() + 1)
}

/** The theme ends by itself after 7 January of the new year. */
export const newYearThemeEnd = (year) => `${year}-01-07`

/** Is a saved theme record (settings/app_theme.newYear) live today? */
export const newYearThemeLive = (t, now = new Date()) =>
  !!t?.active && Number(t.year) > 2000 && newYearThemeEnd(t.year) >= isoDay(now)

/** Under the year: a countdown before 1 January (hh/mm/ss on the last day), a blessing after. */
export function newYearGreeting(year, now = new Date()) {
  const left = new Date(year, 0, 1) - now
  if (left <= 0) return { arrived: true, sub: 'A blessed year ahead' }
  const secs = Math.ceil(left / 1000)
  if (secs > 86400) return { arrived: false, sub: `${Math.ceil(secs / 86400)} days to go` }
  const clock = [Math.floor(secs / 3600), Math.floor((secs % 3600) / 60), secs % 60].map((n) => String(n).padStart(2, '0'))
  return { arrived: false, clock }
}

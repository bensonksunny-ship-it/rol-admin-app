// Stale-while-revalidate cache for Sunday Ministry (Live Control + Program).
//
// Module-level, so it outlives the components: switching Live Control ⇄ Program
// (which unmounts one and mounts the other), or stepping to a date that was already
// opened or prefetched, renders from memory at once while a fresh read runs quietly
// in the background. Identical requests already in flight are shared, not repeated.
import {
  getSundayReport,
  getSundayProgramLogsByDate,
  getCellGroups,
  getSundayProgramDefault,
  getSundayProgramDesign,
  setSundayProgramDefault as setSundayProgramDefaultRaw,
  setSundayProgramDesign as setSundayProgramDesignRaw,
  pushProgramToSundayReport as pushProgramToSundayReportRaw,
  getPeople,
  getDelightVisitors,
  getPCSEntries,
  getAllDepartmentTeamMembers,
  getAllWorshipTeamMembers,
  getAllCellGroupMembers,
  getDepartmentChildren,
} from '../services/firestore'

const store = new Map() // key -> { value, at }
const inflight = new Map() // key -> Promise

/** Cached value for a key, or undefined. */
export function peek(key) {
  return store.get(key)?.value
}

/** Put a value into the cache (e.g. right after a save). */
export function prime(key, value) {
  store.set(key, { value, at: Date.now() })
}

export function invalidate(key) {
  store.delete(key)
}

/** Fresh read for a key (shared with any identical read in flight); updates the cache. */
export function fetchFresh(key, fetcher) {
  if (inflight.has(key)) return inflight.get(key)
  const p = Promise.resolve()
    .then(fetcher)
    .then((value) => {
      prime(key, value)
      return value
    })
    .finally(() => inflight.delete(key))
  inflight.set(key, p)
  return p
}

/** Fill the cache only if the key is missing or older than maxAgeMs — for prefetching. */
export function warm(key, fetcher, maxAgeMs = 60_000) {
  const hit = store.get(key)
  if (hit && Date.now() - hit.at < maxAgeMs) return Promise.resolve(hit.value)
  return fetchFresh(key, fetcher).catch(() => undefined)
}

export function sameData(a, b) {
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

// ── Keys + fetchers ──────────────────────────────────────────────────────────

export const sundayKeys = {
  report: (date) => `sunday:report:${date}`,
  logs: (date) => `sunday:logs:${date}`,
  cellGroups: 'sunday:cellGroups',
  programDocs: 'sunday:programDocs',
  directory: 'sunday:directory',
  roster: 'sunday:roster',
  rkKids: 'sunday:rkKids',
}

export const sundayFetchers = {
  report: (date) => () => getSundayReport(date),
  logs: (date) => () => getSundayProgramLogsByDate(date),
  cellGroups: () => getCellGroups('Cell'),
  programDocs: () => Promise.all([getSundayProgramDefault(), getSundayProgramDesign()]),
  // Each part falls back to [] on its own, so one denied read never blanks the rest.
  directory: () =>
    Promise.all([
      getPeople().catch(() => []),
      getDelightVisitors().catch(() => []),
      getPCSEntries().catch(() => []),
      getAllDepartmentTeamMembers().catch(() => []),
      getAllWorshipTeamMembers().catch(() => []),
    ]).then(([people, visitors, pcs, deptTeam, worshipTeam]) => ({ people, visitors, pcs, deptTeam, worshipTeam })),
  roster: () => getAllCellGroupMembers(),
  rkKids: () => getDepartmentChildren('River Kids'),
}

/** Live Control's per-date data, all three reads in parallel. */
export function fetchLiveControlDate(date) {
  return Promise.all([
    fetchFresh(sundayKeys.report(date), sundayFetchers.report(date)),
    fetchFresh(sundayKeys.cellGroups, sundayFetchers.cellGroups),
    fetchFresh(sundayKeys.logs(date), sundayFetchers.logs(date)),
  ])
}

/** Cached [report, cellGroups, logs] for a date, or null when any part is missing. */
export function peekLiveControlDate(date) {
  const rKey = sundayKeys.report(date)
  const lKey = sundayKeys.logs(date)
  if (!store.has(rKey) || !store.has(lKey) || !store.has(sundayKeys.cellGroups)) return null
  return [peek(rKey), peek(sundayKeys.cellGroups), peek(lKey)]
}

/** Prefetch one Sunday's Live Control data (no-op when recently cached). */
export function prefetchLiveControlDate(date) {
  if (!date) return
  warm(sundayKeys.report(date), sundayFetchers.report(date))
  warm(sundayKeys.logs(date), sundayFetchers.logs(date))
  warm(sundayKeys.cellGroups, sundayFetchers.cellGroups)
}

/** Prefetch everything Live Control needs besides the per-date docs. */
export function prefetchLiveControlShared() {
  warm(sundayKeys.cellGroups, sundayFetchers.cellGroups)
  warm(sundayKeys.programDocs, sundayFetchers.programDocs)
  warm(sundayKeys.directory, sundayFetchers.directory, 5 * 60_000)
  warm(sundayKeys.roster, sundayFetchers.roster, 5 * 60_000)
  warm(sundayKeys.rkKids, sundayFetchers.rkKids, 5 * 60_000)
}

function upcomingSundayStr() {
  const d = new Date()
  d.setDate(d.getDate() + (d.getDay() === 0 ? 0 : 7 - d.getDay()))
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** Everything Live Control opens with: the given (or upcoming) Sunday + shared lists. */
export function prefetchLiveControl(date) {
  prefetchLiveControlDate(date || upcomingSundayStr())
  prefetchLiveControlShared()
}

export function prefetchProgram() {
  warm(sundayKeys.programDocs, sundayFetchers.programDocs)
}

// Program saves go through these so the cached copy never shows pre-save data.
export async function setSundayProgramDefault(...args) {
  const res = await setSundayProgramDefaultRaw(...args)
  invalidate(sundayKeys.programDocs)
  return res
}

// Pushing a programme rewrites that Sunday's report, so its cached copy is dropped.
export async function pushProgramToSundayReport(dateStr, items) {
  const res = await pushProgramToSundayReportRaw(dateStr, items)
  if (dateStr) invalidate(sundayKeys.report(String(dateStr).slice(0, 10)))
  return res
}

export async function setSundayProgramDesign(...args) {
  const res = await setSundayProgramDesignRaw(...args)
  invalidate(sundayKeys.programDocs)
  return res
}

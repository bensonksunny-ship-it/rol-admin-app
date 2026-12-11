import { isoToDMY } from '../utils/date'
import { CheckCircle2, ChevronDown, Clock, Users } from 'lucide-react'
import { useEffect, useState, useCallback, useRef, useMemo } from 'react'
import { Link, useSearchParams, useNavigate } from 'react-router-dom'
import { format, addWeeks, subWeeks } from 'date-fns'
import { useAuth } from '../context/AuthContext'
import {
  setSundayReport,
  getCellGroupMembers,
  addSundayProgramLog,
  getSundayProgramLogsByDate,
  updateSundayProgramLog,
  subscribeAwayPCSEntries,
  returnPCSEntryFromAway,
  recordPersonSundayAttendance,
  subscribeSundayReportRiverKids,
  patchSundayReportRiverKids,
  patchSundayReportNameField,
  subscribeSundayReportNameField,
  patchSundayReportCellAttendance,
  subscribeToPastoralRoster,
  getRecentSundayReports,
  getRecentNonCellAttendeeNames,
  getSundayAttendanceNameSetsInRange,
} from '../services/firestore'
import { buildEngagementLookup, engagementTag } from '../utils/pcsEngagement'
import { AWAY_BADGE_CLS, findAwayEntriesFor } from '../utils/awayStatus'
import FloatingToast from '../components/FloatingToast'
import useFloatingToast from '../hooks/useFloatingToast'
import LiveElapsedTimer from '../components/LiveElapsedTimer'
import ProgramConfirmSheet from '../components/ProgramConfirmSheet'
import useSeniorPastor from '../hooks/useSeniorPastor'
import BackButton from '../components/BackButton'
import DateInput from '../components/DateInput'
import { looseNameKey } from '../utils/cellDuplicates'
import { separateRosterNames } from '../utils/rosterNames'
import {
  peek as peekCache,
  prime as primeCache,
  fetchFresh,
  sameData,
  sundayKeys,
  sundayFetchers,
  fetchLiveControlDate,
  peekLiveControlDate,
  prefetchLiveControlDate,
} from '../utils/sundayCache'

const MANUAL_ONLY_KEYS = [
  { key: 'nonCell', title: 'Non Cell' },
  { key: 'others', title: 'Others' },
  { key: 'riverKids', title: 'River Kids' },
]

const PASTORAL_KEY = { key: 'pastoralAttendees', title: 'Pastoral Attendees' }

/** Local-only UX: order for Done → scroll to next attendance section */
// Pastoral attendees share the 'cells' card (one Done for both).
const ATTENDANCE_SECTION_ORDER = ['cells', 'nonCell', 'others', 'riverKids', 'newComers']


/** Map legacy report field → normalized cell name (lowercase, no spaces) */
const LEGACY_CELL_MAP = [
  ['olive', 'olive'],
  ['jordan', 'jordan'],
  ['bethany', 'bethany'],
  ['edenStream', 'edenstream'],
  ['bethel', 'bethel'],
  ['newCell1', 'newcell'],
  ['newCell1', 'newcell1'],
  ['children', 'children'],
]

function normalizeCellName(n) {
  return String(n || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
}

/** Minutes the actual (logged) start time differs from the planned time — positive = late. */
function plannedDeltaMinutes(plannedTime, logTime) {
  if (!plannedTime || !logTime) return null
  const [ph, pm] = plannedTime.split(':').map(Number)
  const [lh, lm] = logTime.split(':').map(Number)
  if ([ph, pm, lh, lm].some((n) => Number.isNaN(n))) return null
  return (lh * 60 + lm) - (ph * 60 + pm)
}

// Oldest cell first, newest last, by launchDate — cells with no launchDate sort after all dated ones.
function sortCellsByLaunchDate(cells) {
  return [...cells].sort((a, b) => {
    if (!a.launchDate && !b.launchDate) return 0
    if (!a.launchDate) return 1
    if (!b.launchDate) return -1
    return a.launchDate < b.launchDate ? -1 : a.launchDate > b.launchDate ? 1 : 0
  })
}

function migrateLegacyCellAttendance(report, cellGroups) {
  const byNorm = {}
  for (const g of cellGroups) {
    const id = g.id
    const nn = normalizeCellName(g.cellName)
    if (nn) byNorm[nn] = id
  }
  const sca = { ...(report.sundayCellAttendance && typeof report.sundayCellAttendance === 'object' ? report.sundayCellAttendance : {}) }
  for (const [legacyKey, norm] of LEGACY_CELL_MAP) {
    const arr = report[legacyKey]
    if (!Array.isArray(arr) || !arr.length) continue
    const gid = byNorm[norm]
    if (!gid) continue
    const names = arr.map((x) => String(x).trim()).filter(Boolean)
    sca[gid] = [...new Set([...(sca[gid] || []), ...names])]
  }
  return sca
}

function fmtFirstVisit(dateStr) {
  if (!dateStr) return ''
  const d = new Date(dateStr + 'T00:00:00')
  if (Number.isNaN(d.getTime())) return ''
  return format(d, 'dd/MM/yyyy')
}

function NameListSection({ title, names, canEdit, onAddValue, onRemove, suggestions = [], loadingSuggestions = false, suggestionsLabel = 'From D-Light this week — tap to add', onSuggestionClick = null, people = null, searchPlaceholder = 'Search people directory…', searchEmptyText = '', linkDirectory = null, onLink, linkedNames = null, duplicateNorms = null, allowGuest = false, className = '', hideTitle = false }) {
  const [query, setQuery] = useState('')
  const [guestName, setGuestName] = useState('')
  const [linkingIdx, setLinkingIdx] = useState(null)
  const [linkQuery, setLinkQuery] = useState('')
  const { isSeniorPastorName, title: SENIOR_PASTOR_TITLE, fullTitle: SENIOR_PASTOR_FULL_TITLE } = useSeniorPastor()
  const nameSet = useMemo(() => new Set((names || []).map(n => n.trim().toLowerCase())), [names])
  const unusedSuggestions = useMemo(
    () => suggestions.filter(s => !nameSet.has(s.trim().toLowerCase())),
    [suggestions, nameSet]
  )
  const searchResults = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q || !people) return []
    return people
      .filter((p) => p.name && p.name.trim().toLowerCase().includes(q) && !nameSet.has(p.name.trim().toLowerCase()))
      .slice(0, 8)
  }, [query, people, nameSet])
  const linkResults = useMemo(() => {
    const words = linkQuery.trim().toLowerCase().split(/\s+/).filter(Boolean)
    if (!words.length || !linkDirectory) return []
    return linkDirectory
      .filter((m) => m.name)
      .map((m) => ({ ...m, score: scorePerson(m.name, words) }))
      .filter((m) => m.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
  }, [linkQuery, linkDirectory])

  return (
    <div className={`rounded-xl border p-4 shadow-sm ${className || 'bg-white border-slate-200'}`}>
      {!hideTitle && <h3 className="font-semibold text-slate-800 mb-3">{title}</h3>}

      {/* Search people directory */}
      {canEdit && people && (
        <div className="mb-3 relative">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={searchPlaceholder}
            className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
          />
          {searchResults.length > 0 && (
            <div className="absolute z-10 mt-1 w-full bg-white border border-slate-200 rounded-lg shadow-lg max-h-56 overflow-y-auto">
              {searchResults.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => { onAddValue?.(p.name.trim()); setQuery('') }}
                  className="w-full text-left px-3 py-2 text-sm hover:bg-indigo-50 flex flex-col"
                >
                  <span className="text-slate-800 font-medium">{p.name}</span>
                  {(p.phone || p.date) && (
                    <span className="text-xs text-slate-400">
                      {p.phone}{p.phone && p.date ? ' · ' : ''}{p.date ? `First attended ${fmtFirstVisit(p.date)}` : ''}
                    </span>
                  )}
                </button>
              ))}
            </div>
          )}
          {searchEmptyText && query.trim() && searchResults.length === 0 && (
            <p className="text-xs text-slate-400 mt-1">{searchEmptyText}</p>
          )}
        </div>
      )}

      {/* D-Light visitor suggestions */}
      {canEdit && (loadingSuggestions || unusedSuggestions.length > 0) && (
        <div className="mb-3">
          <p className="text-[11px] font-semibold text-slate-400 uppercase tracking-wide mb-1.5">
            {suggestionsLabel}
          </p>
          {loadingSuggestions ? (
            <p className="text-xs text-slate-400">Loading visitors…</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {unusedSuggestions.map((name) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => (onSuggestionClick ? onSuggestionClick(name) : onAddValue?.(name))}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-700 text-sm font-medium hover:bg-indigo-100 transition-colors"
                >
                  <svg width="9" height="9" viewBox="0 0 10 10" fill="none">
                    <path d="M5 1v8M1 5h8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/>
                  </svg>
                  {name}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <ul className="space-y-2">
        {(names || []).map((name, idx) => {
          const isLinked = linkedNames?.has(String(name).trim().toLowerCase())
          const isDupe = duplicateNorms?.has(String(name).replace(/\s+/g, ' ').trim().toLowerCase())
          const isSeniorPastor = isSeniorPastorName(name)
          return (
          <li key={idx} className={linkDirectory ? 'relative' : undefined}>
            <div className="flex items-center gap-2">
              {canEdit ? (
                <>
                  {/* Names come from the directory (visitor-first rule), so they can't be
                      retyped into a new spelling of the same person. Where linking is on,
                      tapping the name searches from it — the typed text is only the search,
                      and the row changes only when a match is picked. */}
                  {linkDirectory && linkingIdx === idx ? (
                    <input
                      type="text"
                      value={linkQuery}
                      onChange={(e) => setLinkQuery(e.target.value)}
                      onFocus={(e) => e.target.setSelectionRange(e.target.value.length, e.target.value.length)}
                      onBlur={() => setLinkingIdx(null)}
                      onKeyDown={(e) => { if (e.key === 'Escape') setLinkingIdx(null) }}
                      aria-label={`Find the directory match for ${name}`}
                      autoFocus
                      className="flex-1 min-w-0 px-2 py-1.5 rounded border border-indigo-300 text-sm outline-none ring-2 ring-indigo-200"
                    />
                  ) : linkDirectory ? (
                    <button
                      type="button"
                      onClick={() => { setLinkingIdx(idx); setLinkQuery(name || '') }}
                      title="Tap to find this person in the directory"
                      className={`flex-1 min-w-0 text-left px-3 py-1.5 rounded-lg border text-sm font-medium cursor-text hover:border-indigo-300 ${isDupe ? 'border-red-400 bg-red-100 text-red-700' : 'border-slate-200 bg-slate-100 text-slate-800'}`}
                    >
                      {name || '—'}
                    </button>
                  ) : (
                    <span className={`flex-1 px-3 py-1.5 rounded-lg border text-sm font-medium ${isDupe ? 'border-red-400 bg-red-100 text-red-700' : 'border-slate-200 bg-slate-100 text-slate-800'}`}>{name || '—'}</span>
                  )}
                  {isSeniorPastor && (
                    <span
                      className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-amber-800 text-xs font-bold whitespace-nowrap"
                      title={SENIOR_PASTOR_FULL_TITLE}
                    >
                      {SENIOR_PASTOR_TITLE}
                    </span>
                  )}
                  {isDupe && (
                    <span className="text-xs font-bold text-red-600 whitespace-nowrap">Duplicate</span>
                  )}
                  {!isDupe && isLinked && (
                    <span className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-semibold whitespace-nowrap">
                      ✓ Linked
                    </span>
                  )}
                  <button type="button" onClick={() => onRemove(idx)} className="text-red-600 hover:underline text-sm">
                    Remove
                  </button>
                </>
              ) : (
                <>
                  <span className={isDupe ? 'text-red-600 font-semibold' : 'text-slate-800'}>{name || '—'}</span>
                  {isSeniorPastor && (
                    <span
                      className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-amber-800 text-xs font-bold whitespace-nowrap"
                      title={SENIOR_PASTOR_FULL_TITLE}
                    >
                      {SENIOR_PASTOR_TITLE}
                    </span>
                  )}
                </>
              )}
            </div>
            {linkDirectory && linkingIdx === idx && (
              <div className="relative">
                {linkResults.length > 0 && (
                  // preventDefault keeps focus in the name box, so its blur doesn't close the list first.
                  <div onMouseDown={(e) => e.preventDefault()} className="absolute z-10 mt-1 w-full bg-white border border-slate-200 rounded-lg shadow-lg max-h-56 overflow-y-auto">
                    {linkResults.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => { onLink?.(idx, m); setLinkingIdx(null); setLinkQuery('') }}
                        className="w-full text-left px-3 py-2 text-sm hover:bg-indigo-50 flex flex-col"
                      >
                        <span className="text-slate-800 font-medium">{m.name}</span>
                        <span className="text-xs text-indigo-500">
                          {{ visitor: 'D-Light Visitor', cell: 'Cell Member', pcs: 'PCS', team: 'Dept/Worship Team', kid: 'River Kids' }[m.source] || 'People Directory'}{m.phone ? ` · ${m.phone}` : ''}{m.date ? ` · First attended ${fmtFirstVisit(m.date)}` : ''}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
                {linkQuery.trim() && linkResults.length === 0 && (
                  <p className="text-xs text-slate-400 mt-1">No match found for "{linkQuery.trim()}".</p>
                )}
              </div>
            )}
          </li>
          )
        })}
        {canEdit && allowGuest && (
          // A one-off guest: the typed name is saved on this Sunday's report only —
          // it never becomes a People Directory record (visitor-first rule).
          <li>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const n = guestName.trim()
                if (!n || nameSet.has(n.toLowerCase())) return
                onAddValue?.(n)
                setGuestName('')
              }}
              className="flex items-center gap-2"
            >
              <input
                type="text"
                value={guestName}
                onChange={(e) => setGuestName(e.target.value)}
                placeholder="Name as given (unidentified)"
                className="flex-1 px-2 py-1.5 rounded border border-dashed border-slate-300 text-sm"
              />
              <button type="submit" disabled={!guestName.trim()} className="text-indigo-600 hover:underline text-sm font-medium whitespace-nowrap disabled:opacity-40">
                + Add
              </button>
            </form>
          </li>
        )}

      </ul>
    </div>
  )
}

const normName = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase()

/** A cell's leader is named on the cell (cell_groups.leader) and should also have a
 *  roster row, but a row can go missing — so check whether `members` holds them. */
function leaderOnRoster(group, members, peopleDirectory) {
  const key = normName(group.leader)
  const visitorId = group.leaderPersonId && peopleDirectory.find((p) => p.id === group.leaderPersonId)?.visitorId
  return members.some((m) =>
    [m.name, m.originalName, m.displayName].some((n) => normName(n) === key) ||
    (visitorId && m.visitorId === visitorId)
  )
}

function NonCellSection({ names, canEdit, people, destinationFor, onAddValue, onRemove, duplicateNorms = null, suggestions = [], loadingSuggestions = false, className = '', hideTitle = false }) {
  const [query, setQuery] = useState('')
  const nameSet = useMemo(() => new Set((names || []).map(n => n.trim().toLowerCase())), [names])
  const results = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return []
    return (people || [])
      .filter((p) => {
        if (!p.name) return false
        const lower = p.name.trim().toLowerCase()
        if (!lower.includes(q)) return false
        if (nameSet.has(lower)) return false
        return true
      })
      .slice(0, 8)
  }, [query, people, nameSet])

  return (
    <div className={`rounded-xl border p-4 shadow-sm ${className || 'bg-white border-slate-200'}`}>
      {!hideTitle && <h3 className="font-semibold text-slate-800 mb-3">Non Cell</h3>}

      {canEdit && (
        <div className="mb-3 relative">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search people directory…"
            className="w-full px-3 py-2 rounded-lg border border-slate-300 text-sm"
          />
          {results.length > 0 && (
            <div className="absolute z-10 mt-1 w-full bg-white border border-slate-200 rounded-lg shadow-lg max-h-56 overflow-y-auto">
              {results.map((p) => {
                const dest = destinationFor(p)
                return (
                  <button
                    key={p.id}
                    type="button"
                    disabled={dest.alreadyThere}
                    onClick={() => { onAddValue(p); setQuery('') }}
                    className="w-full text-left px-3 py-2 text-sm hover:bg-indigo-50 flex flex-col disabled:opacity-60 disabled:hover:bg-white"
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="text-slate-800 font-medium truncate min-w-0">{p.name}</span>
                      <span className="text-xs font-semibold text-indigo-500 whitespace-nowrap">
                        {dest.alreadyThere ? `Already in ${dest.label}` : `→ ${dest.label}`}
                      </span>
                    </span>
                    {(p.phone || p.date) && (
                      <span className="text-xs text-slate-400">
                        {p.phone}{p.phone && p.date ? ' · ' : ''}{p.date ? `First attended ${fmtFirstVisit(p.date)}` : ''}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* Smart suggestions — seen at Sunday Service in the last 4 weeks, not currently
          in a cell. One tap both adds them here and records their attendance. */}
      {canEdit && (loadingSuggestions || suggestions.length > 0) && (
        <div className="mb-3">
          {loadingSuggestions ? (
            <p className="text-xs text-slate-400">Loading suggestions…</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {suggestions.map((p) => (
                <button
                  key={p.id || p.name}
                  type="button"
                  onClick={() => onAddValue(p)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-50 border border-teal-200 text-teal-700 text-sm font-medium hover:bg-teal-100 transition-colors"
                >
                  <svg width="9" height="9" viewBox="0 0 10 10" fill="none">
                    <path d="M5 1v8M1 5h8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/>
                  </svg>
                  {p.name}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <ul className="space-y-2">
        {(names || []).map((name, idx) => {
          const isDupe = duplicateNorms?.has((name || '').replace(/\s+/g, ' ').trim().toLowerCase())
          const dest = destinationFor({ name })
          return (
          <li key={idx} className="flex items-center gap-2">
            {canEdit ? (
              <>
                <span className={`flex-1 min-w-0 px-3 py-1.5 rounded-lg border text-sm font-medium ${isDupe ? 'border-red-400 bg-red-100 text-red-700' : 'border-slate-200 bg-slate-100 text-slate-800'}`}>{name || '—'}</span>
                {isDupe && <span className="text-xs font-bold text-red-600 whitespace-nowrap">Duplicate</span>}
                {dest.section !== 'nonCell' && (
                  <button type="button" onClick={() => onAddValue({ name })} className="text-indigo-600 hover:underline text-sm whitespace-nowrap">
                    Move to {dest.label}
                  </button>
                )}
                <button type="button" onClick={() => onRemove(idx)} className="text-red-600 hover:underline text-sm">
                  Remove
                </button>
              </>
            ) : (
              <span className={isDupe ? 'text-red-600 font-semibold' : 'text-slate-800'}>{name || '—'}</span>
            )}
          </li>
        )})}
        {(names || []).length === 0 && !canEdit && (
          <li className="text-sm text-slate-400">No names added.</li>
        )}
      </ul>
    </div>
  )
}

// Per-section colour accents (full class strings so Tailwind keeps them).
const SECTION_ACCENTS = {
  indigo:  { strip: 'border-l-indigo-500',  border: 'border-indigo-200',  head: 'bg-indigo-50 border-indigo-100 text-indigo-900',    badge: 'bg-indigo-600' },
  sky:     { strip: 'border-l-sky-500',     border: 'border-sky-200',     head: 'bg-sky-50 border-sky-100 text-sky-900',             badge: 'bg-sky-600' },
  amber:   { strip: 'border-l-amber-500',   border: 'border-amber-200',   head: 'bg-amber-50 border-amber-100 text-amber-900',       badge: 'bg-amber-500' },
  emerald: { strip: 'border-l-emerald-500', border: 'border-emerald-200', head: 'bg-emerald-50 border-emerald-100 text-emerald-900', badge: 'bg-emerald-600' },
  rose:    { strip: 'border-l-rose-500',    border: 'border-rose-200',    head: 'bg-rose-50 border-rose-100 text-rose-900',          badge: 'bg-rose-500' },
}

/** Local-only: wrap attendance blocks with Done/Undo, scroll target, completed/active
 * styling, and a tinted header (title + count badge) in the section's accent colour. */
function AttendanceSectionShell({
  sectionRef,
  completed,
  isActive,
  canManage,
  onDone,
  onUndo,
  title,
  count,
  accent = 'indigo',
  children,
}) {
  const isCompleted = !!completed
  const a = SECTION_ACCENTS[accent] || SECTION_ACCENTS.indigo
  const shellClass = isCompleted
    ? 'bg-emerald-50/90 border-emerald-300'
    : isActive
      ? `bg-white ${a.border} ring-2 ring-indigo-200/90`
      : `bg-white ${a.border}`

  return (
    <div ref={sectionRef} className={`rounded-xl border border-l-4 ${a.strip} p-4 shadow-sm transition-colors scroll-mt-4 ${shellClass}`}>
      {title && (
        <div className={`-mx-4 -mt-4 mb-3 px-4 py-2.5 rounded-tr-xl border-b flex items-center justify-between gap-2 ${a.head}`}>
          <h3 className="font-semibold">{title}</h3>
          <div className="flex items-center gap-1.5">
            {isCompleted && <span className="text-xs font-semibold text-emerald-700">✓ Done</span>}
            {count != null && (
              <span className={`min-w-[1.75rem] text-center text-xs font-bold text-white px-2 py-0.5 rounded-full tabular-nums ${a.badge}`}>{count}</span>
            )}
          </div>
        </div>
      )}
      {children}
      {canManage && (
        <div className="mt-4 flex justify-end border-t border-slate-200/70 pt-3">
          <button
            type="button"
            onClick={() => (isCompleted ? onUndo() : onDone())}
            className="px-4 min-h-[44px] py-2 rounded-lg text-sm font-medium border border-slate-300 bg-white hover:bg-slate-50 hover:border-slate-400 active:bg-slate-100 text-slate-800 transition-colors"
          >
            {isCompleted ? 'Undo' : 'Done'}
          </button>
        </div>
      )}
    </div>
  )
}

const BULK_SECTIONS = [
  { key: 'pastoral',              label: 'Pastoral'        },
  { key: 'others',                label: 'Others'          },
  { key: 'nonCell',               label: 'Non-Cell'        },
  { key: 'riverKids',             label: 'River Kids'      },
  { key: 'newComers',             label: 'New Comers'      },
  { key: 'secondWeek',            label: '2nd Week'        },
  { key: 'thirdWeek',             label: '3rd Week'        },
  { key: 'fourthWeek',            label: '4th Week'        },
]

function scorePerson(name, words) {
  const lower = name.toLowerCase()
  const nameWords = lower.split(/\s+/)
  let score = 0
  for (const w of words) {
    if (lower.includes(w)) score += 2
    if (nameWords.some(nw => nw.startsWith(w))) score += 1
  }
  return score
}

// ─── Excel grid paste support (Bulk Import) ────────────────────────────────

/** Lowercase, punctuation → spaces (keeps parenthetical text as extra tokens
 *  e.g. "New Cell- 1 (Olive)" → "new cell 1 olive"), collapsed whitespace. */
function normalizeHeaderText(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()
}

/** Known category-header keywords → BULK_SECTIONS key, checked before cell-name matching. */
const HEADER_CATEGORY_PATTERNS = [
  { key: 'riverKids',  patterns: ['children', 'river kids', 'sunday school'] },
  { key: 'pastoral',   patterns: ['pastoral'] },
  { key: 'nonCell',    patterns: ['non cell', 'noncell'] },
  { key: 'newComers',  patterns: ['new comer', 'newcomer'] },
  { key: 'fourthWeek', patterns: ['4th wk', '4th week', 'fourth wk', 'fourth week'] },
  { key: 'thirdWeek',  patterns: ['3rd wk', '3rd week', 'third wk', 'third week'] },
  { key: 'secondWeek', patterns: ['2nd wk', '2nd week', 'second wk', 'second week'] },
  { key: 'others',     patterns: ['others', 'other'] },
]

/** Splits a raw paste into a grid of rows/columns. Prefers literal tabs (the standard
 *  clipboard format when copying cells out of Excel/Sheets); if no line has a tab at all,
 *  falls back to runs of 2+ spaces as the column boundary, since some paste paths
 *  (clipboard managers, browser extensions, re-typed data) collapse tabs into spaces
 *  while still preserving column alignment. */
function splitGridRows(rawText) {
  const rawLines = rawText.replace(/\r\n?/g, '\n').split('\n')
  if (rawLines.some((l) => l.includes('\t'))) {
    return rawLines.map((r) => r.split('\t'))
  }
  if (rawLines.some((l) => /\S\s{2,}\S/.test(l))) {
    return rawLines.map((r) => r.split(/\s{2,}/))
  }
  return rawLines.map((r) => [r])
}

/** Strict header match — used only to find which row is the header row (a data row full
 *  of ordinary names should score 0 here, or it'd be mistaken for the header). */
function classifyBulkHeaderStrict(headerRaw, cellGroups) {
  const norm = normalizeHeaderText(headerRaw)
  if (!norm) return null
  for (const { key, patterns } of HEADER_CATEGORY_PATTERNS) {
    if (patterns.some((p) => norm.includes(p))) {
      return { section: key, cellId: '', label: BULK_SECTIONS.find((s) => s.key === key)?.label || key }
    }
  }
  let best = null
  let bestScore = 0
  for (const cg of (cellGroups || [])) {
    const cgNorm = normalizeHeaderText(cg.cellName)
    if (!cgNorm) continue
    let score = 0
    if (norm === cgNorm) score = 100
    else if (norm.includes(cgNorm) || cgNorm.includes(norm)) score = 60 + Math.min(cgNorm.length, norm.length)
    else {
      const hTokens = new Set(norm.split(' ').filter(Boolean))
      const overlap = cgNorm.split(' ').filter((t) => t && hTokens.has(t)).length
      if (overlap > 0) score = overlap * 10
    }
    if (score > bestScore) { bestScore = score; best = cg }
  }
  return best ? { section: 'cell', cellId: best.id, label: best.cellName } : null
}

/** Same as the strict classifier, but a non-empty header that doesn't match any known
 *  category or cell name still gets a column instead of being dropped — it's bucketed
 *  as "Others" under its own original header text, correctable in review. This is what
 *  actually assigns columns once the header row has been located, so a header we don't
 *  recognize (a typo, an unlisted cell name, a column we've never seen) never silently
 *  loses its names. */
function classifyBulkHeaderLenient(headerRaw, cellGroups) {
  const strict = classifyBulkHeaderStrict(headerRaw, cellGroups)
  if (strict) return strict
  const trimmed = String(headerRaw || '').trim()
  if (!trimmed) return null
  return { section: 'others', cellId: '', label: trimmed }
}

/** Parses a raw Excel-grid paste into pre-categorized line entries. Auto-detects which of
 *  the first few rows is the header row (whichever has the most recognized headers), then
 *  reads every non-empty cell beneath each header as a name assigned to that column —
 *  falling back to "Others" for a header it doesn't otherwise recognize. Returns null if the
 *  pasted text isn't actually a multi-column grid, so the caller falls back to the plain
 *  one-name-per-line parser. If, after all that, not a single name came out (a genuinely
 *  unparseable header row), every non-empty cell in the whole paste is captured anyway. */
function parseBulkImportGrid(rawText, cellGroups) {
  const allRows = splitGridRows(rawText).filter((row) => row.some((c) => c.trim()))
  if (!allRows.some((row) => row.length > 1)) return null

  const scanLimit = Math.min(3, allRows.length)
  let headerRowIdx = 0
  let bestMatches = -1
  for (let i = 0; i < scanLimit; i++) {
    const matches = allRows[i].filter((cell) => classifyBulkHeaderStrict(cell, cellGroups)).length
    if (matches > bestMatches) { bestMatches = matches; headerRowIdx = i }
  }
  const columns = allRows[headerRowIdx].map((cell) => classifyBulkHeaderLenient(cell, cellGroups))

  const lines = []
  for (let r = headerRowIdx + 1; r < allRows.length; r++) {
    const row = allRows[r]
    for (let c = 0; c < row.length; c++) {
      const col = columns[c]
      if (!col) continue
      const name = (row[c] || '').trim()
      if (!name) continue
      lines.push({
        raw: name,
        status: 'pending',
        confirmedName: null,
        presetSection: col.section,
        presetCellId: col.cellId,
        presetLabel: col.label,
      })
    }
  }
  if (lines.length > 0) return lines

  // Last resort: nothing came out of header-based parsing (e.g. every column header was
  // itself blank). Capture every non-empty cell in the entire grid — including what we
  // guessed was the header row — as an unassigned "Others" name rather than reporting zero.
  const fallback = []
  for (const row of allRows) {
    for (const cell of row) {
      const name = (cell || '').trim()
      if (!name) continue
      fallback.push({ raw: name, status: 'pending', confirmedName: null, presetSection: 'others', presetCellId: '', presetLabel: 'Others' })
    }
  }
  return fallback
}

function BulkImportPanel({ isOpen, onClose, selectedDate, report, updateReport, cellGroups, searchPool, cellMemberMap, rkKidsNorms, userEmail }) {
  const [step, setStep] = useState('setup')
  const [pastedText, setPastedText] = useState('')
  const [lines, setLines] = useState([])
  const [currentIdx, setCurrentIdx] = useState(0)
  const [searchQuery, setSearchQuery] = useState('')
  const [saving, setSaving] = useState(false)
  // Per-line section selection (chosen during review)
  const [lineSection, setLineSection] = useState('others')
  const [lineCellId, setLineCellId] = useState('')
  // Tracks norms added this session (ref for synchronous access in advance())
  const addedNormsRef = useRef(new Set())

  // Live preview: is the current paste an Excel grid, and what would it parse into?
  const gridPreview = useMemo(() => parseBulkImportGrid(pastedText, cellGroups), [pastedText, cellGroups])

  if (!isOpen) return null

  // Collapses ALL unicode whitespace (including non-breaking spaces from Excel) to a single space
  const nn = (s) => (s || '').replace(/\s+/g, ' ').trim().toLowerCase()

  // Norms across ALL sections — used for duplicate detection
  const buildExistingNorms = () => {
    const s = new Set()
    const addArr = (arr) => (arr || []).forEach(n => { const k = nn(n); if (k) s.add(k) })
    addArr(report?.pastoralAttendees)
    // Not Others: those are unidentified names, never a specific person.
    addArr(report?.nonCell)
    addArr(report?.riverKids)
    addArr(report?.newComers)
    addArr(report?.secondWeekAttendeesNames)
    addArr(report?.thirdWeekAttendeesNames)
    addArr(report?.fourthWeekAttendeesNames)
    Object.values(report?.sundayCellAttendance || {}).forEach(arr => addArr(arr))
    for (const n of addedNormsRef.current) s.add(n)
    return s
  }

  const topSuggestion = (raw) => {
    if (!nn(raw)) return null
    const words = nn(raw).split(' ').filter(Boolean)
    return searchPool
      .map(p => ({ ...p, score: scorePerson(p.name, words) }))
      .filter(p => p.score > 0)
      .sort((a, b) => b.score - a.score)[0] || null
  }

  const autoSuggest = (raw) => {
    if (!nn(raw)) return []
    const words = nn(raw).split(' ').filter(Boolean)
    return searchPool
      .map(p => ({ ...p, score: scorePerson(p.name, words) }))
      .filter(p => p.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
  }

  const searchPeople = (q) => {
    if (!nn(q)) return []
    const lower = nn(q)
    return searchPool.filter(p => nn(p.name).includes(lower)).slice(0, 8)
  }

  // Auto-detect section: River Kids registry → riverKids, cell member → cell, else → Non Cell.
  // (Others is only for names that couldn't be identified — this is always a known person.)
  const detectSection = (personName) => {
    const key = nn(personName)
    if (rkKidsNorms?.has(key)) return { section: 'riverKids', cellId: '' }
    const entry = cellMemberMap.get(key) || cellMemberMap.get(looseNameKey(key))
    if (entry) return { section: 'cell', cellId: entry.cellId }
    return { section: 'nonCell', cellId: '' }
  }

  const resolveAlreadyPresent = (currentLines, startIdx, existingNorms) => {
    let updated = currentLines
    for (let i = startIdx; i < updated.length; i++) {
      if (updated[i].status !== 'pending') continue
      const rawNorm = nn(updated[i].raw)
      const top = topSuggestion(updated[i].raw)
      const allSuggs = autoSuggest(updated[i].raw)
      // Matches if the raw text itself, or ANY of its candidate suggestions (not just the
      // single top-ranked one), is already recorded — the right person isn't always ranked
      // #1, so requiring only the top suggestion to match let real duplicates slip through.
      const matchedAlready = allSuggs.find(p => existingNorms.has(nn(p.name)))
      const isAlready = existingNorms.has(rawNorm) || !!matchedAlready
      if (isAlready) {
        updated = updated.map((l, idx) => idx === i
          ? { ...l, status: 'already', confirmedName: matchedAlready?.name || top?.name || updated[i].raw }
          : l)
      } else {
        return { updated, nextIdx: i }
      }
    }
    return { updated, nextIdx: -1 }
  }

  // Section for a line: use the grid column's pre-detected section if this line came from
  // an Excel grid paste, otherwise fall back to fuzzy name-based auto-detection as before.
  const applyLineSection = (line) => {
    if (line.presetSection) {
      setLineSection(line.presetSection)
      setLineCellId(line.presetCellId || '')
      return
    }
    const top = topSuggestion(line.raw)
    if (top) {
      const det = detectSection(top.name)
      setLineSection(det.section)
      setLineCellId(det.cellId)
    } else {
      setLineSection('others')
      setLineCellId('')
    }
  }

  const gotoLine = (updatedLines, fromIdx) => {
    const existingNorms = buildExistingNorms()
    const { updated, nextIdx } = resolveAlreadyPresent(updatedLines, fromIdx + 1, existingNorms)
    setLines(updated)
    if (nextIdx === -1) { setStep('done') }
    else {
      setCurrentIdx(nextIdx)
      setSearchQuery('')
      applyLineSection(updated[nextIdx])
    }
  }

  const handleParse = () => {
    addedNormsRef.current = new Set()
    const existingNorms = buildExistingNorms()
    const gridLines = parseBulkImportGrid(pastedText, cellGroups)
    const raw = gridLines || pastedText.split('\n').map(l => l.trim()).filter(Boolean)
      .map(r => ({ raw: r, status: 'pending', confirmedName: null }))
    if (!raw.length) return
    const { updated, nextIdx } = resolveAlreadyPresent(raw, 0, existingNorms)
    setLines(updated)
    setSearchQuery('')
    if (nextIdx === -1) { setStep('done') }
    else {
      setCurrentIdx(nextIdx)
      setStep('review')
      applyLineSection(updated[nextIdx])
    }
  }

  // Called when user taps a suggestion — auto-detects section from the tapped person
  const handleSuggestionPick = (person) => {
    if (saving) return
    const det = detectSection(person.name)
    setLineSection(det.section)
    setLineCellId(det.cellId)
    handleConfirmWithSection(person, det.section, det.cellId)
  }

  const handleConfirmWithSection = async (person, sectionKey, cid) => {
    // A person picked from the directory has been identified, so they never go in
    // Others (the unidentified list) — an identified non-cell attendee is Non Cell.
    const sec = sectionKey === 'others' && person?.id ? 'nonCell' : sectionKey
    if (saving || (sec === 'cell' && !cid)) return
    setSaving(true)
    const name = person.name.trim()
    const norm = nn(name)
    try {
      if (sec === 'pastoral') {
        const existing = report?.pastoralAttendees || []
        if (!existing.some(n => nn(n) === norm)) {
          const next = [...existing, name]
          updateReport({ pastoralAttendees: next })
          await patchSundayReportNameField(selectedDate, 'pastoralAttendees', next, userEmail)
        }
      } else if (sec === 'others') {
        const existing = report?.others || []
        if (!existing.some(n => nn(n) === norm)) {
          const next = [...existing, name]
          updateReport({ others: next })
          await patchSundayReportNameField(selectedDate, 'others', next, userEmail)
        }
      } else if (sec === 'nonCell') {
        const existing = report?.nonCell || []
        if (!existing.some(n => nn(n) === norm)) {
          const next = [...existing, name]
          updateReport({ nonCell: next })
          await patchSundayReportNameField(selectedDate, 'nonCell', next, userEmail)
        }
      } else if (sec === 'riverKids') {
        const existing = report?.riverKids || []
        if (!existing.some(n => nn(n) === norm)) {
          const next = [...existing, name]
          updateReport({ riverKids: next })
          await patchSundayReportRiverKids(selectedDate, next, userEmail)
        }
      } else if (sec === 'newComers') {
        const existing = report?.newComers || []
        if (!existing.some(n => nn(n) === norm)) {
          const next = [...existing, name]
          updateReport({ newComers: next })
          await patchSundayReportNameField(selectedDate, 'newComers', next, userEmail)
        }
      } else if (sec === 'secondWeek') {
        const existing = report?.secondWeekAttendeesNames || []
        if (!existing.some(n => nn(n) === norm)) {
          const next = [...existing, name]
          updateReport({ secondWeekAttendeesNames: next })
          await patchSundayReportNameField(selectedDate, 'secondWeekAttendeesNames', next, userEmail)
        }
      } else if (sec === 'thirdWeek') {
        const existing = report?.thirdWeekAttendeesNames || []
        if (!existing.some(n => nn(n) === norm)) {
          const next = [...existing, name]
          updateReport({ thirdWeekAttendeesNames: next })
          await patchSundayReportNameField(selectedDate, 'thirdWeekAttendeesNames', next, userEmail)
        }
      } else if (sec === 'fourthWeek') {
        const existing = report?.fourthWeekAttendeesNames || []
        if (!existing.some(n => nn(n) === norm)) {
          const next = [...existing, name]
          updateReport({ fourthWeekAttendeesNames: next })
          await patchSundayReportNameField(selectedDate, 'fourthWeekAttendeesNames', next, userEmail)
        }
      } else if (sec === 'cell' && cid) {
        const sca = { ...(report?.sundayCellAttendance || {}) }
        const existing = sca[cid] || []
        if (!existing.some(n => nn(String(n)) === norm)) {
          sca[cid] = [...existing, name]
          updateReport({ sundayCellAttendance: sca })
          await patchSundayReportCellAttendance(selectedDate, cid, sca[cid], userEmail)
        }
      }
    } catch { /* optimistic update already applied */ }
    addedNormsRef.current.add(norm)
    addedNormsRef.current.add(nn(lines[currentIdx]?.raw || ''))
    const updated = lines.map((l, i) => i === currentIdx ? { ...l, status: 'confirmed', confirmedName: name } : l)
    setSaving(false)
    gotoLine(updated, currentIdx)
  }

  const handleSkip = () => {
    const updated = lines.map((l, i) => i === currentIdx ? { ...l, status: 'skipped' } : l)
    gotoLine(updated, currentIdx)
  }

  const handleReset = () => {
    setStep('setup'); setPastedText(''); setLines([])
    setCurrentIdx(0); setSearchQuery(''); setSaving(false)
    setLineSection('others'); setLineCellId('')
    addedNormsRef.current = new Set()
  }

  const confirmed  = lines.filter(l => l.status === 'confirmed').length
  const already    = lines.filter(l => l.status === 'already').length
  const skipped    = lines.filter(l => l.status === 'skipped').length
  const done       = confirmed + already + skipped
  const current    = lines[currentIdx]
  const existingNorms  = buildExistingNorms()
  const suggestions    = current ? autoSuggest(current.raw) : []
  const manualResults  = searchPeople(searchQuery)
  const progress   = lines.length ? (done / lines.length) * 100 : 0

  // Name of the currently selected cell group (for display)
  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex flex-col justify-end"
      onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="bg-white rounded-t-3xl max-h-[94vh] flex flex-col shadow-2xl">

        {/* Header */}
        <div className="flex items-center justify-between px-5 pt-5 pb-4 border-b border-slate-100 shrink-0">
          <div>
            <h2 className="font-bold text-slate-800 text-lg">Bulk Import</h2>
            <p className="text-[11px] text-amber-600 font-semibold tracking-wide">FOUNDER · HISTORICAL RECORDS</p>
          </div>
          <button type="button" onClick={onClose}
            className="w-9 h-9 flex items-center justify-center rounded-full bg-slate-100 text-slate-500 hover:bg-slate-200 text-xl leading-none">×</button>
        </div>

        <div className="overflow-y-auto flex-1 px-5 py-5">

          {/* ── STEP 1: SETUP ── */}
          {step === 'setup' && (
            <div className="space-y-5">
              <div className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 flex items-center gap-2">
                <span className="text-xs text-slate-400 font-medium">Date</span>
                <span className="text-sm font-bold text-slate-800">{isoToDMY(selectedDate)}</span>
              </div>

              <div className="bg-indigo-50 border border-indigo-100 rounded-xl px-4 py-3">
                <p className="text-xs font-semibold text-indigo-700 mb-1">Paste all names together — or paste an Excel grid</p>
                <p className="text-xs text-indigo-500">
                  Either a plain list (one name per line, mixing cells/others/non-cell freely — you'll assign each
                  to the right section during review), or select and copy a whole table straight out of Excel
                  (header row with cell/category names like "Eden Stream", "Bethel", "Children", "Others",
                  "New Comers", "Second wk att" — plus the name columns beneath) and paste it here as-is.
                  Columns are auto-matched to their section so review is just a quick confirm.
                </p>
              </div>

              <div>
                <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-2">Paste Names or Excel Grid</p>
                <textarea
                  value={pastedText}
                  onChange={e => setPastedText(e.target.value)}
                  placeholder={"John Smith\nSarah Johnson\nMichael Brown\n...\n\n— or paste a full Excel table (headers + columns) —"}
                  rows={10}
                  className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-300 font-mono resize-none"
                />
                {gridPreview ? (
                  <p className="text-xs text-emerald-600 font-medium mt-1">
                    Excel grid detected — {gridPreview.length} name{gridPreview.length !== 1 ? 's' : ''} across{' '}
                    {new Set(gridPreview.map((l) => l.presetLabel)).size} column{new Set(gridPreview.map((l) => l.presetLabel)).size !== 1 ? 's' : ''}
                  </p>
                ) : (
                  <p className="text-xs text-slate-400 mt-1">
                    {pastedText.split('\n').filter(l => l.trim()).length} names detected
                  </p>
                )}
              </div>

              <button type="button" onClick={handleParse} disabled={!pastedText.trim()}
                className="w-full py-3 rounded-2xl bg-indigo-600 text-white font-bold text-sm disabled:opacity-40 active:bg-indigo-700 transition-colors">
                Parse Names →
              </button>
            </div>
          )}

          {/* ── STEP 2: REVIEW ── */}
          {step === 'review' && current && (
            <div className="space-y-4">
              {/* Back + progress */}
              <div className="flex items-center gap-3">
                <button type="button" onClick={() => setStep('setup')}
                  className="text-indigo-600 text-sm font-semibold shrink-0">← Back</button>
                <div className="flex-1 bg-slate-100 rounded-full h-2 overflow-hidden">
                  <div className="bg-indigo-500 h-2 rounded-full transition-all duration-300" style={{ width: `${progress}%` }} />
                </div>
                <span className="text-xs text-slate-500 font-semibold shrink-0">{done + 1} / {lines.length}</span>
              </div>

              {/* Current raw name */}
              <div className="bg-amber-50 border border-amber-200 rounded-2xl px-4 py-3">
                <p className="text-[10px] font-bold text-amber-500 uppercase tracking-widest mb-1">Pasted Name</p>
                <p className="font-bold text-slate-800 text-base">"{current.raw}"</p>
                {current.presetLabel && (
                  <p className="text-[11px] text-emerald-600 font-semibold mt-1">
                    ✓ Detected from "{current.presetLabel}" column — confirm below
                  </p>
                )}
              </div>

              {/* Section picker for this name */}
              <div className="bg-white border border-slate-200 rounded-2xl px-4 py-3 space-y-2">
                <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Adding to</p>
                <div className="flex gap-1.5 flex-wrap">
                  {BULK_SECTIONS.map(s => (
                    <button key={s.key} type="button"
                      onClick={() => { setLineSection(s.key); setLineCellId('') }}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${lineSection === s.key ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-600 border-slate-200 hover:border-indigo-300'}`}>
                      {s.label}
                    </button>
                  ))}
                  {cellGroups.map(cg => {
                    const isActive = lineSection === 'cell' && lineCellId === cg.id
                    return (
                      <button key={cg.id} type="button"
                        onClick={() => { setLineSection('cell'); setLineCellId(cg.id) }}
                        className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${isActive ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-600 border-slate-200 hover:border-indigo-300'}`}>
                        {cg.cellName}
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Suggestions — always visible */}
              <div>
                <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-2">Suggestions — tap to confirm</p>
                {suggestions.length > 0 ? (
                  <div className="space-y-2">
                    {suggestions.map(p => {
                      const det = detectSection(p.name)
                      const cellLabel = det.section === 'cell' ? cellGroups.find(cg => cg.id === det.cellId)?.cellName : null
                      return (
                        <button key={p.id} type="button"
                          onClick={() => handleSuggestionPick(p)}
                          disabled={saving}
                          className="w-full flex items-center gap-3 rounded-2xl px-4 py-3 border transition-all bg-white border-slate-200 hover:border-indigo-300 hover:bg-indigo-50 active:scale-[.98] disabled:opacity-50">
                          <span className="w-8 h-8 rounded-full text-xs font-bold flex items-center justify-center shrink-0 bg-indigo-100 text-indigo-600">
                            {(p.name || '?')[0].toUpperCase()}
                          </span>
                          <span className="flex-1 min-w-0 text-left">
                            <span className="text-sm font-semibold text-slate-800 block">{p.name}</span>
                            {cellLabel && <span className="text-[10px] text-indigo-500 font-medium">{cellLabel}</span>}
                          </span>
                          <span className="text-xs font-bold text-indigo-500 shrink-0">Pick →</span>
                        </button>
                      )
                    })}
                  </div>
                ) : (
                  <p className="text-xs text-slate-400 text-center py-2">No close matches — use search below</p>
                )}
              </div>

              {/* Manual search — always visible */}
              <div>
                <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-2">Search Database</p>
                <input type="text" value={searchQuery} onChange={e => setSearchQuery(e.target.value)}
                  placeholder="Type any part of the name…"
                  className="w-full px-3 py-2.5 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-300" />
                {manualResults.length > 0 && (
                  <div className="mt-2 space-y-1.5">
                    {manualResults.map(p => {
                      const isAlready = existingNorms.has(p.name.toLowerCase().trim())
                      return (
                        <button key={p.id} type="button"
                          onClick={() => { if (!isAlready) handleSuggestionPick(p) }}
                          disabled={saving || isAlready}
                          className={`w-full flex items-center gap-3 rounded-2xl px-4 py-3 border transition-all
                            ${isAlready ? 'bg-slate-50 border-slate-100 cursor-default opacity-60'
                              : 'bg-white border-slate-200 hover:border-emerald-300 hover:bg-emerald-50 active:scale-[.98] disabled:opacity-50'}`}>
                          <span className={`w-8 h-8 rounded-full text-xs font-bold flex items-center justify-center shrink-0
                            ${isAlready ? 'bg-slate-100 text-slate-400' : 'bg-emerald-100 text-emerald-600'}`}>
                            {(p.name || '?')[0].toUpperCase()}
                          </span>
                          <span className="flex-1 text-sm font-semibold text-slate-800 text-left">{p.name}</span>
                          {isAlready
                            ? <span className="text-[10px] font-bold text-slate-400 bg-slate-100 px-2 py-0.5 rounded-full shrink-0">Already added</span>
                            : <span className="text-xs font-bold text-emerald-500 shrink-0">Pick →</span>}
                        </button>
                      )
                    })}
                  </div>
                )}
                {searchQuery.trim() && manualResults.length === 0 && (
                  <p className="text-xs text-slate-400 mt-2 text-center">No match found in database</p>
                )}
              </div>

              {/* An unmatched name may only go in Others — the unidentified list, saved on
                  this report alone, never as a directory person (visitor-first rule). */}
              <button type="button"
                onClick={() => handleConfirmWithSection({ name: current.raw }, 'others', '')}
                disabled={saving}
                className="w-full py-3 rounded-2xl bg-slate-700 text-white font-bold text-sm disabled:opacity-40 active:bg-slate-800 transition-colors">
                Couldn't identify — add "{current.raw}" to Others →
              </button>
              <p className="text-[11px] text-slate-400 text-center">
                This Sunday only, as a headcount — not added to the People Directory or matched to anyone.
              </p>

              <button type="button" onClick={handleSkip} disabled={saving}
                className="w-full py-3 rounded-2xl border border-slate-200 text-slate-500 font-semibold text-sm hover:bg-slate-50 disabled:opacity-40 transition-colors">
                Skip this name →
              </button>
            </div>
          )}

          {/* ── STEP 3: DONE ── */}
          {step === 'done' && (
            <div className="py-8 text-center space-y-6">
              <div className="text-6xl">✅</div>
              <div>
                <p className="font-bold text-slate-800 text-xl mb-1">Import Complete!</p>
                <p className="text-sm text-slate-400">{isoToDMY(selectedDate)}</p>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div className="bg-emerald-50 border border-emerald-100 rounded-2xl p-3">
                  <p className="text-2xl font-bold text-emerald-600">{confirmed}</p>
                  <p className="text-[10px] text-emerald-500 font-semibold mt-1">Added</p>
                </div>
                <div className="bg-blue-50 border border-blue-100 rounded-2xl p-3">
                  <p className="text-2xl font-bold text-blue-500">{already}</p>
                  <p className="text-[10px] text-blue-400 font-semibold mt-1">Already Present</p>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-2xl p-3">
                  <p className="text-2xl font-bold text-slate-400">{skipped}</p>
                  <p className="text-[10px] text-slate-400 font-semibold mt-1">Skipped</p>
                </div>
              </div>
              <div className="flex gap-3 pt-2">
                <button type="button" onClick={handleReset}
                  className="flex-1 py-3 rounded-2xl border border-slate-200 text-slate-700 font-semibold text-sm hover:bg-slate-50 transition-colors">
                  Import More
                </button>
                <button type="button" onClick={onClose}
                  className="flex-1 py-3 rounded-2xl bg-indigo-600 text-white font-bold text-sm hover:bg-indigo-700 transition-colors">
                  Done
                </button>
              </div>
            </div>
          )}

        </div>
      </div>
    </div>
  )
}

function RiverKidsRegistrySection({ kids, markedNames, canEdit, onToggle, duplicateNorms = null, hideTitle = false }) {
  const [search, setSearch] = useState('')
  const q = search.trim().toLowerCase()
  const filtered = q ? kids.filter(k => (k.name || '').toLowerCase().includes(q)) : kids
  return (
    <div>
      {!hideTitle && (
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-semibold text-slate-800">River Kids</h3>
          <span className="text-xs font-semibold bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-full">
            {markedNames.filter(Boolean).length} present
          </span>
        </div>
      )}
      {canEdit && (
        <input
          type="text"
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Search Sunday School kids…"
          className="w-full mb-3 px-3 py-2 border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-300"
        />
      )}
      <div className="flex flex-wrap gap-2">
        {filtered.map(kid => {
          const norm = kid.name.trim().toLowerCase()
          const isPresent = markedNames.some(n => (n || '').trim().toLowerCase() === norm)
          const isDupe = isPresent && duplicateNorms?.has(norm)
          return canEdit ? (
            <button
              key={kid.id}
              type="button"
              onClick={() => onToggle(kid.name, isPresent)}
              className={`px-3 py-1.5 rounded-lg text-sm font-medium border transition active:scale-95 ${
                isDupe
                  ? 'bg-red-100 text-red-700 border-red-400'
                  : isPresent
                    ? 'bg-emerald-600 text-white border-emerald-700 shadow-sm'
                    : 'bg-slate-100 text-slate-800 border-slate-200 hover:bg-slate-200'
              }`}
            >
              {kid.name}{isDupe && <span className="ml-1 font-bold">· Duplicate</span>}
            </button>
          ) : (
            <span
              key={kid.id}
              className={`px-3 py-1.5 rounded-lg text-sm font-medium border ${
                isPresent ? 'bg-emerald-100 text-emerald-700 border-emerald-200' : 'bg-slate-50 text-slate-400 border-slate-200'
              }`}
            >
              {kid.name}
            </span>
          )
        })}
        {filtered.length === 0 && (
          <p className="text-sm text-slate-400 py-2">
            {search ? 'No kids match your search.' : 'No kids in Sunday School. Add them via River Kids → Kids Register.'}
          </p>
        )}
      </div>
    </div>
  )
}

function upcomingSunday() {
  const today = new Date()
  const daysUntil = today.getDay() === 0 ? 0 : 7 - today.getDay()
  const d = new Date(today)
  d.setDate(today.getDate() + daysUntil)
  return format(d, 'yyyy-MM-dd')
}

/** Raw report doc + all cell groups → [normalized report, active sorted cells]. */
function normalizeLoaded(r, groups) {
  const active = sortCellsByLaunchDate((groups || []).filter((g) => g.status !== 'inactive'))
  let next = r || null
  if (next) {
    const hasSca =
      next.sundayCellAttendance &&
      typeof next.sundayCellAttendance === 'object' &&
      Object.keys(next.sundayCellAttendance).length > 0
    next = {
      ...next,
      sundayCellAttendance: hasSca ? next.sundayCellAttendance : migrateLegacyCellAttendance(next, active),
      sundayMinistryTeam: [],
    }
  }
  return [next, active]
}

function durationsFrom(programDocs) {
  const map = {}
  ;(programDocs?.[0]?.items || []).forEach((item) => { if (item.programName) map[item.programName] = item.duration || 0 })
  return map
}

function rosterFrom(list) {
  return (list || []).filter((m) => m.status !== 'inactive' && m.name)
}

/** Placeholder cards for the very first (cold) load only — the layout stays put. */
function LiveControlSkeleton() {
  const bar = 'rounded bg-slate-200/80 animate-pulse'
  return (
    <div className="grid grid-cols-1 lg:grid-cols-[1fr_280px] gap-5 items-start" aria-busy="true" aria-label="Loading report">
      <div className="space-y-4 min-w-0">
        <div className={`${bar} h-6 w-32`} />
        {[0, 1, 2].map((i) => (
          <div key={i} className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <div className={`${bar} h-4 w-40`} />
            <div className="flex flex-wrap gap-2">
              {[0, 1, 2, 3, 4].map((j) => <div key={j} className={`${bar} h-8 w-24`} />)}
            </div>
          </div>
        ))}
      </div>
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
        <div className={`${bar} h-4 w-28`} />
        {[0, 1, 2, 3].map((j) => <div key={j} className={`${bar} h-3 w-full`} />)}
      </div>
    </div>
  )
}

export default function SundayReport({ embedded = false }) {
  const { userProfile, canManageDepartment, isDepartmentHead, isSundayMinistryDirector, isFounder } = useAuth()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const [selectedDate, setSelectedDate] = useState(() => searchParams.get('date') || upcomingSunday())
  // Seed from the Sunday cache so a remount (Program → Live Control) or a date already
  // opened/prefetched paints immediately; fresh data then syncs in the background.
  const initialHit = useMemo(() => {
    const hit = peekLiveControlDate(selectedDate)
    return hit ? { norm: normalizeLoaded(hit[0], hit[1]), logs: hit[2] || [] } : null
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const [report, setReport] = useState(() => initialHit?.norm[0] ?? null)
  const [loading, setLoading] = useState(() => !initialHit)
  const [refreshing, setRefreshing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [cellGroups, setCellGroups] = useState(() => initialHit?.norm[1] ?? [])
  const [expandedCellId, setExpandedCellId] = useState(null)
  const [membersForCell, setMembersForCell] = useState([])
  const [loadingMembers, setLoadingMembers] = useState(false)
  const [programLogs, setProgramLogs] = useState(() => initialHit?.logs ?? [])
  const [showProgramConfirm, setShowProgramConfirm] = useState(false)
  // Default duration per program name (minutes), configured in Sunday Ministry's
  // Program design (Default Program tab, and Design Program's per-card timer too) —
  // a single global doc, not per-date, so this loads once on mount rather than
  // refetching alongside the date-scoped report/log data below.
  const [programDurations, setProgramDurations] = useState(() => durationsFrom(peekCache(sundayKeys.programDocs)))
  /** True once this report has been saved — shows a read-only "filed" summary instead of
   *  the edit form, until "Edit" is tapped. Synced from report.filed when the date loads. */
  const [filedView, setFiledView] = useState(() => !!initialHit?.norm[0]?.filed)
  const [loadingDlight, setLoadingDlight] = useState(false)
  const cachedDirectory = peekCache(sundayKeys.directory)
  const [peopleDirectory, setPeopleDirectory] = useState(() => cachedDirectory?.people ?? [])
  const [delightVisitorsAll, setDelightVisitorsAll] = useState(() => cachedDirectory?.visitors ?? [])
  const [rosterMembers, setRosterMembers] = useState(() => rosterFrom(peekCache(sundayKeys.roster)))
  // Every active roster row, plus each active cell's leader who has no roster row of their own.
  const allCellMembers = useMemo(() => {
    const leaders = cellGroups
      .filter((g) => normName(g.leader) && !leaderOnRoster(g, rosterMembers, peopleDirectory))
      .map((g) => ({ id: `leader_${g.id}`, cellId: g.id, name: g.leader.trim(), displayName: '', phone: '', visitorId: '', status: 'active' }))
    return [...rosterMembers, ...leaders]
  }, [rosterMembers, cellGroups, peopleDirectory])
  const cellMemberNames = useMemo(
    () => new Set(allCellMembers.map((m) => looseNameKey(m.name))),
    [allCellMembers]
  )
  const [pcsEntriesAll, setPcsEntriesAll] = useState(() => cachedDirectory?.pcs ?? [])
  const [deptTeamMembersAll, setDeptTeamMembersAll] = useState(() => cachedDirectory?.deptTeam ?? [])
  const [worshipTeamMembersAll, setWorshipTeamMembersAll] = useState(() => cachedDirectory?.worshipTeam ?? [])
  const [editingLogIdx, setEditingLogIdx] = useState(null)
  const [editingLogTime, setEditingLogTime] = useState('')
  const [editingPlannedIdx, setEditingPlannedIdx] = useState(null)
  const [editingPlannedTime, setEditingPlannedTime] = useState('')
  const [editingProgramIdx, setEditingProgramIdx] = useState(null)
  const [editingProgramName, setEditingProgramName] = useState('')
  const [rkSchoolKids, setRkSchoolKids] = useState(() =>
    (peekCache(sundayKeys.rkKids) || []).filter((k) => k.active !== false && (k.classGroups || []).includes('sunday-school')))
  const [allRkKids, setAllRkKids] = useState(() => (peekCache(sundayKeys.rkKids) || []).filter((k) => k.active !== false))
  const [showBulkImport, setShowBulkImport] = useState(false)
  /** Local-only: which attendance sections are marked done (no Firestore) */
  const [completedSections, setCompletedSections] = useState({})

  const cellsSectionRef = useRef(null)

  const newComersSectionRef = useRef(null)
  const othersSectionRef = useRef(null)
  const nonCellSectionRef = useRef(null)
  const riverKidsSectionRef = useRef(null)

  const sectionRefById = useMemo(
    () => ({
      cells: cellsSectionRef,
      newComers: newComersSectionRef,
      others: othersSectionRef,
      nonCell: nonCellSectionRef,
      riverKids: riverKidsSectionRef,
    }),
    []
  )

  const canEdit = isSundayMinistryDirector
  const canEditEffective = canEdit

  const summaryComputed = useMemo(() => {
    const cellRows = (cellGroups || [])
      .map((g) => {
        const names = (report?.sundayCellAttendance?.[g.id] || []).filter(Boolean)
        return { id: g.id, name: g.cellName || 'Unnamed', count: names.length, names }
      })
      .filter((r) => r.count > 0)
    const othersNames       = (report?.others || []).filter(Boolean)
    const nonCellNames      = (report?.nonCell || []).filter(Boolean)
    const secondWeekNames   = (report?.secondWeekAttendeesNames || []).filter(Boolean)
    const thirdWeekNames    = (report?.thirdWeekAttendeesNames || []).filter(Boolean)
    const fourthWeekNames   = (report?.fourthWeekAttendeesNames || []).filter(Boolean)
    const pastoralNames     = (report?.pastoralAttendees || []).filter(Boolean)
    const riverKidsNames    = (report?.riverKids || []).filter(Boolean)
    const newcomersNames    = (report?.newComers || []).filter(Boolean)
    const othersCount       = othersNames.length
    const nonCellCount      = nonCellNames.length
    const secondWeekCount   = secondWeekNames.length
    const thirdWeekCount    = thirdWeekNames.length
    const fourthWeekCount   = fourthWeekNames.length
    const newcomersCount    = newcomersNames.length
    const pastoralCount     = pastoralNames.length
    const riverKidsCount    = riverKidsNames.length
    const cellTotal         = cellRows.reduce((s, r) => s + r.count, 0)
    const totalAdults       = cellTotal + othersCount + nonCellCount + secondWeekCount + thirdWeekCount + fourthWeekCount + newcomersCount + pastoralCount
    const total             = totalAdults + riverKidsCount
    return {
      cellRows, othersCount, othersNames, nonCellCount, nonCellNames, secondWeekCount, secondWeekNames,
      thirdWeekCount, thirdWeekNames, fourthWeekCount, fourthWeekNames,
      newcomersCount, newcomersNames, pastoralCount, pastoralNames, riverKidsCount, riverKidsNames,
      totalAdults, total,
    }
  }, [cellGroups, report])

  // Names that appear in 2+ different sections — used to show red duplicate warning
  const duplicateNorms = useMemo(() => {
    const sectionSets = new Map()
    const add = (sectionKey, name) => {
      const key = (name || '').replace(/\s+/g, ' ').trim().toLowerCase()
      if (!key) return
      if (!sectionSets.has(key)) sectionSets.set(key, new Set())
      sectionSets.get(key).add(sectionKey)
    }
    for (const [cellId, names] of Object.entries(report?.sundayCellAttendance || {})) {
      for (const n of (names || [])) add(`cell:${cellId}`, n)
    }
    for (const n of (report?.others || [])) add('others', n)
    for (const n of (report?.nonCell || [])) add('nonCell', n)
    for (const n of (report?.pastoralAttendees || [])) add('pastoral', n)
    for (const n of (report?.riverKids || [])) add('riverKids', n)
    for (const n of (report?.secondWeekAttendeesNames || [])) add('secondWeek', n)
    for (const n of (report?.thirdWeekAttendeesNames || [])) add('thirdWeek', n)
    for (const n of (report?.fourthWeekAttendeesNames || [])) add('fourthWeek', n)
    for (const n of (report?.newComers || [])) add('newComers', n)
    const dupes = new Set()
    for (const [key, sections] of sectionSets) {
      if (sections.size > 1) dupes.add(key)
    }
    return dupes
  }, [report])

  /** First incomplete attendance section = “active” highlight (editors only) */
  const activeSectionId = useMemo(() => {
    if (!canEditEffective) return null
    return ATTENDANCE_SECTION_ORDER.find((id) => !completedSections[id]) ?? null
  }, [canEditEffective, completedSections])

  const attendanceProgressTotal = ATTENDANCE_SECTION_ORDER.length
  const attendanceProgressDone = useMemo(
    () => ATTENDANCE_SECTION_ORDER.filter((id) => completedSections[id]).length,
    [completedSections]
  )
  const attendanceProgressPct = attendanceProgressTotal
    ? Math.round((attendanceProgressDone / attendanceProgressTotal) * 100)
    : 0

  useEffect(() => {
    fetchFresh(sundayKeys.programDocs, sundayFetchers.programDocs)
      .then((docs) => setProgramDurations(durationsFrom(docs)))
      .catch(() => {})
  }, [])

  useEffect(() => {
    const dateFromUrl = searchParams.get('date')
    if (dateFromUrl && dateFromUrl !== selectedDate) {
      setSelectedDate(dateFromUrl)
    }
  }, [searchParams])

  useEffect(() => {
    setCompletedSections({})
  }, [selectedDate])

  // Names currently held by a given attendance section — used to block marking that
  // section "Done" while any of its names is flagged in duplicateNorms (appears in
  // 2+ sections). 'cells' covers every cell group at once, matching its single
  // shared Done button in the section order below.
  const namesForSection = useCallback((sectionId) => {
    if (sectionId === 'cells') return [...Object.values(report?.sundayCellAttendance || {}).flat(), ...(report?.pastoralAttendees || [])]
    if (sectionId === 'pastoral') return report?.pastoralAttendees || []
    return report?.[sectionId] || []
  }, [report])

  const sectionHasDuplicate = useCallback((sectionId) => {
    const names = namesForSection(sectionId)
    return names.some((n) => duplicateNorms.has((n || '').replace(/\s+/g, ' ').trim().toLowerCase()))
  }, [namesForSection, duplicateNorms])

  const handleAttendanceDone = useCallback(
    (sectionId) => {
      if (sectionHasDuplicate(sectionId)) {
        alert('This section has a name that also appears in another attendance section. Please resolve the duplicate (shown in red) before marking it done.')
        return
      }
      setCompletedSections((prev) => ({ ...prev, [sectionId]: true }))
      const idx = ATTENDANCE_SECTION_ORDER.indexOf(sectionId)
      const nextId = ATTENDANCE_SECTION_ORDER[idx + 1]
      const nextEl = nextId ? sectionRefById[nextId]?.current : null
      if (nextEl) {
        requestAnimationFrame(() => {
          nextEl.scrollIntoView({ behavior: 'smooth', block: 'start' })
        })
      }
    },
    [sectionRefById, sectionHasDuplicate]
  )

  const handleAttendanceUndo = useCallback((sectionId) => {
    setCompletedSections((prev) => ({ ...prev, [sectionId]: false }))
  }, [])

  // Load the People's Directory + all D-Light visitors + PCS + dept/worship team members once —
  // together they're the full base of both the Non Cell search pool and the Others-linking pool
  // (othersLinkDirectory), so anyone recorded anywhere in the church's records is searchable here,
  // not just people explicitly added to the standalone People Directory.
  // Cached across tab switches (utils/sundayCache.js): the spinner shows only when
  // nothing is cached yet; otherwise the cached lists stay up while this refreshes.
  const loadDirectoryData = useCallback(() => {
    if (!peekCache(sundayKeys.directory)) setLoadingDlight(true)
    return fetchFresh(sundayKeys.directory, sundayFetchers.directory)
      .then((d) => {
        setPeopleDirectory(d.people)
        setDelightVisitorsAll(d.visitors)
        setPcsEntriesAll(d.pcs)
        setDeptTeamMembersAll(d.deptTeam)
        setWorshipTeamMembersAll(d.worshipTeam)
      })
      .catch(() => {})
      .finally(() => setLoadingDlight(false))
  }, [])

  useEffect(() => {
    loadDirectoryData()
  }, [loadDirectoryData])

  // On tab focus: also refresh the directory data, so a visitor/person just added in
  // another tab shows up in the Non Cell / Others-link search without a full page reload.
  useEffect(() => {
    const handleVisible = () => {
      if (document.visibilityState === 'visible') loadDirectoryData()
    }
    document.addEventListener('visibilitychange', handleVisible)
    return () => document.removeEventListener('visibilitychange', handleVisible)
  }, [loadDirectoryData])

  // Build the set of names already belonging to any cell — excluded from Non Cell search results.
  // Single collection-group query across every cell's members subcollection, rather than one
  // getCellGroupMembers() call per cell in a Promise.all — a single denied/failed cell in that
  // approach would blank the whole exclusion set and let every cell member back into the search.
  useEffect(() => {
    const hadCache = peekCache(sundayKeys.roster) !== undefined
    fetchFresh(sundayKeys.roster, sundayFetchers.roster)
      .then((list) => setRosterMembers(rosterFrom(list)))
      .catch(() => { if (!hadCache) setRosterMembers([]) })
  }, [])

  useEffect(() => {
    if (!expandedCellId) {
      setMembersForCell([])
      return
    }
    setLoadingMembers(true)
    getCellGroupMembers(expandedCellId)
      .then((list) => setMembersForCell((list || []).filter((m) => m.status !== 'inactive')))
      .catch(() => setMembersForCell([]))
      .finally(() => setLoadingMembers(false))
  }, [expandedCellId])

  // Enrich membersForCell: if a member has a visitorId, swap in the canonical name from
  // visitors/people directory so attendance is stored under the full registered name.
  // Also resolve each member's church-join date (D-Light "attended date" / People's Directory
  // "first visit date") so the list can be sorted by seniority, with the cell leader pinned first.
  const enrichedMembersForCell = useMemo(() => {
    const visitorMap = new Map(delightVisitorsAll.map(v => [v.id, v]))
    const peopleMap  = new Map(peopleDirectory.map(p => [p.id, p]))
    const group = cellGroups.find(g => g.id === expandedCellId)
    const leaderName = (group?.leader || '').trim().toLowerCase()
    const resolved = membersForCell.map(m => {
      const linked = m.visitorId ? (peopleMap.get(m.visitorId) || visitorMap.get(m.visitorId)) : null
      const canonical = linked?.name || m.name
      const joinDate = linked?.firstVisitDate || linked?.attendedDate || ''
      return { ...m, name: canonical, originalName: m.name, joinDate }
    })
    // One name → one chip, or ticking one person ticks another (utils/rosterNames.js).
    // Unmatched rows keep originalName === name, as before.
    const enriched = separateRosterNames(resolved).map(m => (m.originalName == null ? { ...m, originalName: m.name } : m))
    // Until a missing leader is restored to the roster (Cell Groups tab), they can still be marked present.
    if (leaderName && !leaderOnRoster(group, enriched, peopleDirectory)) {
      const name = group.leader.trim()
      enriched.push({ id: `leader_${group.id}`, name, originalName: name, displayName: '', phone: '', visitorId: '', joinDate: '' })
    }
    return enriched.sort((a, b) => {
      const aLeader = a.name.trim().toLowerCase() === leaderName
      const bLeader = b.name.trim().toLowerCase() === leaderName
      if (aLeader !== bLeader) return aLeader ? -1 : 1
      if (a.joinDate && b.joinDate) return a.joinDate < b.joinDate ? -1 : a.joinDate > b.joinDate ? 1 : 0
      if (a.joinDate) return -1
      if (b.joinDate) return 1
      return 0
    })
  }, [membersForCell, delightVisitorsAll, peopleDirectory, cellGroups, expandedCellId])

  // D-Light visitors for the week of selectedDate (attendedDate within 7 days before
  // the Sunday) — "New Comers" suggestion chips. Derived from the shared delightVisitorsAll
  // directory fetch (refreshed on tab focus, see loadDirectoryData) instead of its own
  // fetch tied only to selectedDate — a visitor D-Light adds while this report is open
  // in another tab must show up here as soon as delightVisitorsAll refreshes, otherwise
  // dlightRecommendationNames below (which excludes anyone in this list) never learns
  // about them and wrongly offers them as a D-Light Recommendation instead.
  const dlightSuggestions = useMemo(() => {
    if (!selectedDate) return []
    const sunday = new Date(selectedDate + 'T00:00:00')
    const weekAgo = new Date(sunday)
    weekAgo.setDate(sunday.getDate() - 6)
    const thisWeek = delightVisitorsAll.filter(v => {
      if (!v.attendedDate) return false
      const d = new Date(v.attendedDate + 'T00:00:00')
      return d >= weekAgo && d <= sunday
    })
    return [...new Set(thisWeek.map(v => v.name).filter(Boolean))]
  }, [delightVisitorsAll, selectedDate])

  // Names already sitting in Non Cell, Others, or a Cell's attendance — the buckets
  // a D-Light Recommendation click writes into (see addDlightRecommendation). Shared
  // by both directions of the New Comers / D-Light Recommendations split below:
  // someone added via a Recommendation chip must drop out of the New Comers
  // suggestion list, not just the other way around.
  const alreadyPresentElsewhere = useMemo(() => {
    const set = new Set()
    const addAll = (arr) => (arr || []).forEach((n) => {
      const t = String(n || '').trim().toLowerCase()
      if (t) set.add(t)
    })
    addAll(report?.nonCell)
    Object.values(report?.sundayCellAttendance || {}).forEach(addAll)
    return set
  }, [report?.nonCell, report?.sundayCellAttendance])

  // New Comers suggestion chips — this week's D-Light visitors, minus anyone already
  // marked present elsewhere on the report (e.g. added via a D-Light Recommendation
  // click instead). NameListSection separately hides anyone already IN report.newComers.
  const dlightSuggestionsVisible = useMemo(
    () => dlightSuggestions.filter((n) => !alreadyPresentElsewhere.has(String(n || '').trim().toLowerCase())),
    [dlightSuggestions, alreadyPresentElsewhere]
  )

  // Real confirmed attendance within the D-Light Recommendations' 30-day window — so a
  // visitor isn't recommended purely because their FIRST visit is recent (attendedDate
  // alone proves nothing about whether they ever came back). They must have at least
  // one actual sunday_reports attendance record somewhere in the window — written by
  // the D-Light "Sunday Worship" toggle on some other Sunday, or any other attendance
  // entry — before they're a real candidate, not a guess.
  const [confirmedAttendanceNames, setConfirmedAttendanceNames] = useState(new Set())
  useEffect(() => {
    if (!selectedDate) { setConfirmedAttendanceNames(new Set()); return }
    const sunday = new Date(selectedDate + 'T00:00:00')
    const windowStart = new Date(sunday)
    windowStart.setDate(sunday.getDate() - 30)
    getSundayAttendanceNameSetsInRange(format(windowStart, 'yyyy-MM-dd'), selectedDate)
      .then((weeks) => {
        const names = new Set()
        weeks.forEach((w) => w.names.forEach((n) => names.add(n)))
        setConfirmedAttendanceNames(names)
      })
      .catch(() => setConfirmedAttendanceNames(new Set()))
  }, [selectedDate])

  // D-Light Recommendations — visitors within their first month (attendedDate in the
  // last 30 days of selectedDate) who have at least one confirmed attendance record
  // somewhere in that same window (see confirmedAttendanceNames above), and are not yet
  // marked present anywhere on this report. Fully computed, no separate Firestore write
  // of its own: clicking one just adds the name into their Cell's attendance (or Non
  // Cell, if they're not a member) via the same local updateReport() every other section
  // uses — see addDlightRecommendation below. Replaces the old separate Second/Third/
  // Fourth Week Attendee sections, which were their own bucket kept apart from Cell/Non
  // Cell to avoid double-counting; recommendations route straight into the real bucket
  // instead, so there's nothing separate left to double-count.
  const dlightRecommendationNames = useMemo(() => {
    if (!selectedDate) return new Set()
    const sunday = new Date(selectedDate + 'T00:00:00')
    const windowStart = new Date(sunday)
    windowStart.setDate(sunday.getDate() - 30)

    const alreadyPresent = new Set(alreadyPresentElsewhere)
    const addOne = (n) => { const t = String(n || '').trim().toLowerCase(); if (t) alreadyPresent.add(t) }
    ;(report?.newComers || []).forEach(addOne)
    // Anyone already showing as a New Comers suggestion chip (this week's D-Light
    // visitors, not yet clicked into report.newComers) belongs there only — strict
    // separation between the two lists, not just dedup against what's actually saved.
    dlightSuggestions.forEach(addOne)

    const names = delightVisitorsAll
      .filter((v) => v.attendedDate)
      .filter((v) => {
        const d = new Date(v.attendedDate + 'T00:00:00')
        return d >= windowStart && d <= sunday
      })
      .map((v) => String(v.name || '').trim())
      .filter(Boolean)

    return new Set(
      names
        .filter((n) => !alreadyPresent.has(n.toLowerCase()))
        .filter((n) => confirmedAttendanceNames.has(n.toLowerCase()))
        .map((n) => n.toLowerCase())
    )
  }, [delightVisitorsAll, selectedDate, alreadyPresentElsewhere, report?.newComers, dlightSuggestions, confirmedAttendanceNames])

  const dlightRecommendations = useMemo(() => {
    const byLower = new Map()
    delightVisitorsAll.forEach((v) => {
      const name = String(v.name || '').trim()
      const key = name.toLowerCase()
      if (dlightRecommendationNames.has(key) && !byLower.has(key)) byLower.set(key, v)
    })
    return [...byLower.values()]
  }, [delightVisitorsAll, dlightRecommendationNames])

  // Adds a D-Light-recommended visitor straight into the correct existing bucket
  // (avoids the duplication a separate bucket would risk) — same routing as the
  // Non Cell search and Others linking, see assignToSundayDestination below.
  const addDlightRecommendation = (visitor) => assignToSundayDestination({ ...visitor, source: 'visitor' })

  // Master load, stale-while-revalidate (utils/sundayCache.js): a cached date renders at
  // once and the fresh read (report + cells + logs, in parallel) syncs in silently. Only a
  // never-seen date shows skeleton cards, and the previous date never bleeds through.
  // A fresh report never overwrites attendance edits made while it was loading.
  const localEditRef = useRef(false)
  const firstLoadRef = useRef(true)
  const applyLoaded = useCallback(([r, groups, logs], { keepReport = false } = {}) => {
    const [next, active] = normalizeLoaded(r, groups)
    setCellGroups(active)
    if (!keepReport) {
      setReport(next)
      setFiledView(!!next?.filed)
    }
    setProgramLogs(logs || [])
  }, [])

  useEffect(() => {
    let cancelled = false
    const isFirst = firstLoadRef.current
    firstLoadRef.current = false
    setShowProgramConfirm(false)
    // The first mount was already seeded from the cache in useState.
    const hit = isFirst ? (initialHit ? peekLiveControlDate(selectedDate) : null) : peekLiveControlDate(selectedDate)
    if (!isFirst) {
      localEditRef.current = false
      if (hit) {
        applyLoaded(hit)
        setLoading(false)
      } else {
        setReport(null)
        setProgramLogs([])
        setLoading(true)
      }
    }
    fetchLiveControlDate(selectedDate)
      .then((fresh) => {
        if (cancelled) return
        if (hit && sameData(hit, fresh)) return
        applyLoaded(fresh, { keepReport: !!hit && localEditRef.current })
      })
      .catch(() => {
        if (cancelled || hit) return
        setReport(null)
        setProgramLogs([])
      })
      .finally(() => {
        if (cancelled) return
        setLoading(false)
        // Warm the neighbouring Sundays so ← / → paint instantly.
        const base = new Date(selectedDate + 'T00:00:00')
        prefetchLiveControlDate(format(subWeeks(base, 1), 'yyyy-MM-dd'))
        prefetchLiveControlDate(format(addWeeks(base, 1), 'yyyy-MM-dd'))
      })
    return () => { cancelled = true }
  }, [selectedDate]) // eslint-disable-line react-hooks/exhaustive-deps

  // Manual ↻ replaces the report with the server copy (discarding unsaved edits, as
  // before) but keeps the page on screen while it loads.
  const refreshAll = useCallback(() => {
    setRefreshing(true)
    setCompletedSections({})
    fetchLiveControlDate(selectedDate)
      .then((fresh) => {
        localEditRef.current = false
        applyLoaded(fresh)
      })
      .catch(() => {})
      .finally(() => setRefreshing(false))
  }, [selectedDate, applyLoaded])

  // Keep the cached logs in step with log taps made here, so a remount shows them.
  useEffect(() => {
    if (!loading) primeCache(sundayKeys.logs(selectedDate), programLogs)
  }, [programLogs]) // eslint-disable-line react-hooks/exhaustive-deps

  // On tab focus: only refresh program logs (not the full report — that would wipe unsaved attendance edits)
  useEffect(() => {
    const handleVisible = () => {
      if (document.visibilityState === 'visible') {
        getSundayProgramLogsByDate(selectedDate).then(setProgramLogs).catch(() => {})
      }
    }
    document.addEventListener('visibilitychange', handleVisible)
    return () => document.removeEventListener('visibilitychange', handleVisible)
  }, [selectedDate])

  // Load River Kids registry (one-time, no date dependency)
  useEffect(() => {
    fetchFresh(sundayKeys.rkKids, sundayFetchers.rkKids).then(kids => {
      const active = (kids || []).filter(k => k.active !== false)
      setAllRkKids(active)
      setRkSchoolKids(active.filter(k => (k.classGroups || []).includes('sunday-school')))
    }).catch(() => {})
  }, [])

  // Real-time sync: keep report.riverKids up to date when River Kids director makes changes
  useEffect(() => {
    if (!selectedDate) return
    return subscribeSundayReportRiverKids(selectedDate, (names) => {
      setReport(prev => prev ? { ...prev, riverKids: names } : prev)
    })
  }, [selectedDate])

  // Real-time sync: D-Light marks second/third/fourth week comers directly on this report
  // from the Visitors page, possibly while this report is open here at the same time. Unlike
  // riverKids (whose local edits save immediately), edits to these fields here are local-only
  // until "Save" — so an incoming snapshot is merged into local state rather than replacing it,
  // to avoid discarding an unsaved manual add/remove made in this session.
  useEffect(() => {
    if (!selectedDate) return
    const merge = (fieldKey) => (remoteNames) => {
      setReport((prev) => {
        if (!prev) return prev
        const current = prev[fieldKey] || []
        const seen = new Set(current.map((n) => String(n).trim().toLowerCase()))
        const additions = remoteNames.filter((n) => {
          const norm = String(n).trim().toLowerCase()
          if (!norm || seen.has(norm)) return false
          seen.add(norm)
          return true
        })
        if (additions.length === 0) return prev
        return { ...prev, [fieldKey]: [...current, ...additions] }
      })
    }
    const unsubs = [
      subscribeSundayReportNameField(selectedDate, 'secondWeekAttendeesNames', merge('secondWeekAttendeesNames')),
      subscribeSundayReportNameField(selectedDate, 'thirdWeekAttendeesNames', merge('thirdWeekAttendeesNames')),
      subscribeSundayReportNameField(selectedDate, 'fourthWeekAttendeesNames', merge('fourthWeekAttendeesNames')),
    ]
    return () => unsubs.forEach((unsub) => unsub())
  }, [selectedDate])

  const updateReport = (patch) => {
    localEditRef.current = true
    setReport((prev) => (prev ? { ...prev, ...patch } : { ...patch }))
  }

  // ── Auto-return from Away ──
  // PCS profiles currently marked Away (live). Marking one of them present on this
  // sheet flips them back to Active (returnPCSEntryFromAway) and toasts it. Only for
  // a Sunday on/after the date they went Away, so back-filling an old report doesn't
  // end a current trip.
  const [awayEntries, setAwayEntries] = useState([])
  useEffect(() => subscribeAwayPCSEntries(setAwayEntries), [])
  const [awayToast, showAwayToast] = useFloatingToast()
  const returningIdsRef = useRef(new Set())
  const autoReturnFromAway = (people) => {
    const by = userProfile?.displayName || userProfile?.email || 'unknown'
    const seen = new Set()
    people.forEach((person) => {
      findAwayEntriesFor(awayEntries, person).forEach((entry) => {
        if (seen.has(entry.id) || returningIdsRef.current.has(entry.id)) return
        if (entry.awayFrom && selectedDate < entry.awayFrom) return
        seen.add(entry.id)
        returningIdsRef.current.add(entry.id)
        returnPCSEntryFromAway(entry, { via: 'Sunday Service', dateStr: selectedDate, by })
          .then(() => showAwayToast(`${entry.name} has been automatically set back to Active status.`))
          .catch((err) => {
            console.error('returnPCSEntryFromAway failed:', err)
            showAwayToast(`Couldn't update ${entry.name}'s Away status — please set them Active in PCS.`, 'error')
          })
          .finally(() => returningIdsRef.current.delete(entry.id))
      })
    })
  }

  const handleSave = async () => {
    if (!report || !canEdit) return
    // Catch Away people marked present in any section (Others, Non-Cell, Pastoral…),
    // not just the cell picker, which already handles it on tap.
    const presentNames = [
      ...Object.values(report.sundayCellAttendance || {}).flat(),
      // Others = unidentified names; only ones an older report linked to a profile count.
      ...(report.others || []).filter((n) => report.othersLinked?.[String(n).trim().toLowerCase()]),
      ...(report.nonCell || []), ...(report.pastoralAttendees || []),
      ...(report.newComers || []), ...(report.secondWeekAttendeesNames || []),
      ...(report.thirdWeekAttendeesNames || []), ...(report.fourthWeekAttendeesNames || []),
    ].filter(Boolean).map((name) => ({ name }))
    autoReturnFromAway(presentNames)
    // Firestore queues writes locally when offline and resolves optimistically — the button
    // would otherwise look like it worked with no error, while the write only reaches the
    // server once connectivity returns. Warn up front instead of a silent false "success".
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      const proceed = window.confirm(
        "You appear to be offline. This save will be queued on your device and sync automatically once you're back online — but if this device/app closes before that happens, the save will be lost. Continue?"
      )
      if (!proceed) return
    }
    setSaving(true)
    try {
      const { cellRows, othersCount, nonCellCount, secondWeekCount, thirdWeekCount, fourthWeekCount, newcomersCount, riverKidsCount, totalAdults, total } = summaryComputed
      const cellAttendanceCount = cellRows.reduce((s, r) => s + r.count, 0)

      const cellBreakdown = Object.fromEntries(cellRows.map((r) => [r.name, r.count]))

      const computedSummary = {
        ...report.summary,
        cellAttendance: cellAttendanceCount,
        othersCount,
        nonCellCount,
        newcomers: newcomersCount,
        secondWeekAttendees: secondWeekCount,
        thirdWeekAttendees: thirdWeekCount,
        fourthWeekAttendees: fourthWeekCount,
        riverKids: riverKidsCount,
        // Cleared on every live save: "Sunday School" as a bare count is a legacy bulk-import
        // artifact. Once a report is touched here, River Kids (with real names) is the single
        // source of truth for kids attendance, so any stale legacy number must not linger.
        sundaySchool: 0,
        totalAdults,
        totalAttendance: total,
      }

      // Only include logs for items currently in programList — orphaned logs
      // (from items removed via ✕) must not pollute the saved programTimings.
      const activeNames = new Set(
        (report?.programList || []).map((item) => String(item.programName || '').trim().toLowerCase())
      )
      const programListByName = Object.fromEntries(
        (report?.programList || []).map((item) => [String(item.programName || '').trim().toLowerCase(), item])
      )
      const timings = programLogs
        .filter((log) => activeNames.has(String(log.programName || '').trim().toLowerCase()))
        .map((log) => {
          const t = log.startTime instanceof Date ? log.startTime : log.startTime?.toDate?.() ?? null
          const listItem = programListByName[String(log.programName || '').trim().toLowerCase()]
          return {
            programName: log.programName,
            startTime: t ? t.toISOString() : null,
            plannedTime: listItem?.plannedTime || '',
          }
        })
        .filter((x) => x.startTime)

      const scrollY = window.scrollY
      await setSundayReport(
        selectedDate,
        {
          ...report,
          filed: true,
          summary: computedSummary,
          cellBreakdown,
          programList: report?.programList || [],
          programTimings: timings,
          sundayMinistryTeam: [],
        },
        userProfile?.email || 'unknown'
      )
      setReport((prev) => (prev ? { ...prev, filed: true, summary: computedSummary } : prev))
      // Saved copy becomes the cached one, so coming back here never flashes pre-save data.
      primeCache(sundayKeys.report(selectedDate), {
        ...(peekCache(sundayKeys.report(selectedDate)) || {}),
        ...report,
        filed: true,
        summary: computedSummary,
        cellBreakdown,
        programList: report?.programList || [],
        programTimings: timings,
      })
      localEditRef.current = false
      requestAnimationFrame(() => window.scrollTo(0, scrollY))
      // Save = closure: the page now shows a read-only filed summary until "Edit" is tapped.
      setFiledView(true)
    } catch (err) {
      console.error(err)
      alert('Failed to save')
    }
    setSaving(false)
  }

  const toggleMemberAttendance = (cellId, memberName, originalName = null) => {
    const name = String(memberName || '').trim()
    if (!name || !canEditEffective || completedSections.cells) return
    const sca = { ...(report?.sundayCellAttendance || {}) }
    const list = [...(sca[cellId] || [])]
    const i = list.indexOf(name)
    const origStored = originalName && originalName !== name ? String(originalName).trim() : null
    const origIdx = origStored ? list.indexOf(origStored) : -1
    if (i >= 0) {
      list.splice(i, 1)
    } else if (origIdx >= 0) {
      // Old short name in list — remove it (tap deselects; next tap will add canonical name)
      list.splice(origIdx, 1)
    } else {
      list.push(name)
      autoReturnFromAway([{ name }, ...(origStored ? [{ name: origStored }] : [])])
    }
    sca[cellId] = list
    // Present and Away are mutually exclusive — marking present clears an Away mark.
    const awayMap = { ...(report?.sundayCellAway || {}) }
    awayMap[cellId] = (awayMap[cellId] || []).filter((n) => n !== name && n !== origStored)
    updateReport({ sundayCellAttendance: sca, sundayCellAway: awayMap })
  }

  // Third attendance state for a cell member: Away (travel/vacation). Stored in
  // sundayCellAway[cellId]; absence counters skip this Sunday for them instead of
  // counting it as missed (see utils/awayStatus.js).
  const toggleMemberAway = (cellId, memberName, originalName = null) => {
    const name = String(memberName || '').trim()
    if (!name || !canEditEffective || completedSections.cells) return
    const origStored = originalName && originalName !== name ? String(originalName).trim() : null
    const awayMap = { ...(report?.sundayCellAway || {}) }
    const awayList = awayMap[cellId] || []
    const isAway = awayList.includes(name) || (origStored && awayList.includes(origStored))
    awayMap[cellId] = isAway
      ? awayList.filter((n) => n !== name && n !== origStored)
      : [...awayList, name]
    const sca = { ...(report?.sundayCellAttendance || {}) }
    if (!isAway) sca[cellId] = (sca[cellId] || []).filter((n) => n !== name && n !== origStored)
    updateReport({ sundayCellAttendance: sca, sundayCellAway: awayMap })
  }

  const addCellNameValue = (key, value) => updateReport({ [key]: [...(report?.[key] || []), value] })
  const removeCellName = (key, idx) => updateReport({ [key]: (report?.[key] || []).filter((_, i) => i !== idx) })

  const handleRiverKidsToggle = async (kidName, isCurrentlyPresent) => {
    if (!canEditEffective) return
    const trimmed = kidName.trim()
    const norm = trimmed.toLowerCase()
    const currentNames = report?.riverKids || []
    const newNames = isCurrentlyPresent
      ? currentNames.filter(n => (n || '').trim().toLowerCase() !== norm)
      : currentNames.some(n => (n || '').trim().toLowerCase() === norm) ? currentNames : [...currentNames, trimmed]
    updateReport({ riverKids: newNames })
    try {
      await patchSundayReportRiverKids(selectedDate, newNames, userProfile?.email || 'unknown')
    } catch { /* optimistic update already applied; subscription will resync */ }
  }

  // Search pool for linking an "Others" name — every known source of a person's name across the
  // whole app (People Directory, D-Light visitors, cell members, PCS, dept/worship teams), so the
  // search isn't limited to just the standalone People Directory + visitor records. Deduped by
  // normalized name, first source wins (order below is the priority when the same person appears
  // in multiple collections under the same name).
  const othersLinkDirectory = useMemo(() => {
    const seen = new Set()
    const pool = []
    const add = (p, source) => {
      const name = (p.name || '').trim()
      const key = name.toLowerCase()
      if (!key || seen.has(key)) return
      seen.add(key)
      pool.push({ id: p.id, name, phone: p.phone || '', date: p.firstVisitDate || p.attendedDate || p.joinDate || '', source })
    }
    peopleDirectory.forEach((p) => add(p, 'people'))
    delightVisitorsAll.forEach((v) => add(v, 'visitor'))
    allCellMembers.forEach((m) => add(m, 'cell'))
    pcsEntriesAll.forEach((p) => add(p, 'pcs'))
    deptTeamMembersAll.forEach((t) => add(t, 'team'))
    worshipTeamMembersAll.forEach((t) => add(t, 'team'))
    return pool
  }, [peopleDirectory, delightVisitorsAll, allCellMembers, pcsEntriesAll, deptTeamMembersAll, worshipTeamMembersAll])

  // New Comers are first-timers, so their search is D-Light Visitor Entry records only —
  // someone not registered there yet must go through Visitor Entry first.
  const newComersSearchPool = useMemo(() => {
    const seen = new Set()
    const pool = []
    delightVisitorsAll.forEach((v) => {
      const name = (v.name || '').trim()
      const key = name.toLowerCase()
      if (!key || seen.has(key)) return
      seen.add(key)
      pool.push({ id: v.id, name, phone: v.phone || '', date: v.attendedDate || '' })
    })
    return pool
  }, [delightVisitorsAll])

  // Search pool for the Non Cell search and Others linking: the whole directory plus the
  // River Kids registry, since a pick routes to wherever the person belongs. Not deduped by
  // phone — family members often share a number, and one of them would become unfindable.
  const routingSearchPool = useMemo(() => {
    const seen = new Set(othersLinkDirectory.map((p) => p.name.toLowerCase()))
    const kids = allRkKids
      .map((k) => ({ id: k.id, name: (k.name || '').trim(), phone: '', date: '', source: 'kid' }))
      .filter((k) => k.name && !seen.has(k.name.toLowerCase()))
    return [...othersLinkDirectory, ...kids]
  }, [othersLinkDirectory, allRkKids])

  // ── Non Cell smart suggestions — names seen at Sunday Service in the last 4 weeks
  // (as of this report's date) who aren't currently in any cell group.
  const [recentAttendeeNames, setRecentAttendeeNames] = useState([])
  const [loadingNonCellSuggestions, setLoadingNonCellSuggestions] = useState(false)
  useEffect(() => {
    if (!selectedDate) return
    setLoadingNonCellSuggestions(true)
    getRecentNonCellAttendeeNames(selectedDate, 4)
      .then(setRecentAttendeeNames)
      .catch(() => setRecentAttendeeNames([]))
      .finally(() => setLoadingNonCellSuggestions(false))
  }, [selectedDate])

  const nonCellSuggestions = useMemo(() => {
    const nonCellSet = new Set([...(report?.nonCell || []), ...(report?.riverKids || [])].map((n) => (n || '').trim().toLowerCase()))
    const byName = new Map(routingSearchPool.map((p) => [(p.name || '').trim().toLowerCase(), p]))
    const names = recentAttendeeNames.filter((n) => {
      const key = n.trim().toLowerCase()
      if (!key || nonCellSet.has(key)) return false
      if (cellMemberNames?.has(looseNameKey(key))) return false
      // Anyone currently a D-Light Recommendation belongs in that panel only —
      // keeping them here too would render them twice.
      if (dlightRecommendationNames.has(key)) return false
      return true
    })
    return names.map((n) => byName.get(n.trim().toLowerCase()) || { name: n })
  }, [recentAttendeeNames, report?.nonCell, report?.riverKids, cellMemberNames, routingSearchPool, dlightRecommendationNames])

  // Combined people pool for bulk import matching: cell members + people directory + visitors + River Kids
  const bulkImportSearchPool = useMemo(() => {
    const seen = new Set()
    const pool = []
    const add = (p) => {
      const key = (p.name || '').trim().toLowerCase()
      if (key && !seen.has(key)) { seen.add(key); pool.push({ id: p.id || key, name: (p.name || '').trim() }) }
    }
    for (const m of allCellMembers) add(m)
    for (const p of peopleDirectory) add(p)
    for (const v of delightVisitorsAll) add(v)
    for (const k of allRkKids) add(k)
    return pool
  }, [allCellMembers, peopleDirectory, delightVisitorsAll, allRkKids])

  // Map from normalized name → { cellId } for auto-detecting section during bulk import
  const cellMemberMap = useMemo(() => {
    const m = new Map()
    for (const member of allCellMembers) {
      const key = (member.name || '').replace(/\s+/g, ' ').trim().toLowerCase()
      if (key && member.cellId) {
        m.set(key, { cellId: member.cellId })
        m.set(looseNameKey(key), { cellId: member.cellId })
      }
    }
    return m
  }, [allCellMembers])

  // Set of normalized River Kids names for auto-detecting riverKids section in bulk import
  const rkKidsNorms = useMemo(() => {
    const s = new Set()
    for (const k of allRkKids) {
      const key = (k.name || '').replace(/\s+/g, ' ').trim().toLowerCase()
      if (key) s.add(key)
    }
    return s
  }, [allRkKids])

  // A cell member must never sit in Non Cell. Names that were put there before the
  // person joined a cell (or typed with different spacing, "Daisy K J" vs the roster's
  // "Daisy KJ") are moved into their own cell's attendance under the roster name.
  // Once per date, only on an editable, not-yet-filed report.
  const nonCellCleanedRef = useRef('')
  useEffect(() => {
    if (!report || report.filed || !canEditEffective || !allCellMembers.length || !cellGroups.length) return
    if (nonCellCleanedRef.current === selectedDate) return
    nonCellCleanedRef.current = selectedDate
    const cellIds = new Set(cellGroups.map((g) => g.id))
    const byKey = new Map()
    for (const m of allCellMembers) {
      if (m.status === 'inactive' || !cellIds.has(m.cellId)) continue
      const k = looseNameKey(m.name)
      if (k && !byKey.has(k)) byKey.set(k, m)
    }
    const keep = []
    const sca = { ...(report.sundayCellAttendance || {}) }
    const touched = new Set()
    const moved = []
    for (const n of (report.nonCell || [])) {
      const m = byKey.get(looseNameKey(n))
      if (!m) { keep.push(n); continue }
      const rosterName = String(m.name).trim()
      const list = sca[m.cellId] || []
      if (!list.some((x) => looseNameKey(x) === looseNameKey(rosterName))) sca[m.cellId] = [...list, rosterName]
      touched.add(m.cellId)
      moved.push(rosterName)
    }
    if (!moved.length) return
    updateReport({ nonCell: keep, sundayCellAttendance: sca })
    const by = userProfile?.email || 'unknown'
    Promise.all([
      patchSundayReportNameField(selectedDate, 'nonCell', keep, by),
      ...[...touched].map((cid) => patchSundayReportCellAttendance(selectedDate, cid, sca[cid], by)),
    ])
      .then(() => showAwayToast(`Moved ${moved.join(', ')} from Non Cell to ${moved.length === 1 ? 'their cell' : 'their cells'}.`))
      .catch((err) => console.error('Moving cell members out of Non Cell failed:', err))
  }, [report, canEditEffective, allCellMembers, cellGroups, selectedDate])

  /**
   * Where a directory person belongs on this report: River Kids registry → River Kids,
   * active cell roster → that cell, anyone else → Non Cell. Cell attendance is stored
   * under the roster name so the cell picker shows them as present. A closed cell isn't
   * on the report, so its members fall through to Non Cell.
   */
  const sundayDestinationFor = (person) => {
    const name = String(person?.name || '').trim()
    const key = normName(name)
    const has = (list, n) => (list || []).some((x) => normName(x) === normName(n))
    if (rkKidsNorms.has(key)) {
      return { section: 'riverKids', name, label: 'River Kids', alreadyThere: has(report?.riverKids, name) }
    }
    const member = allCellMembers.find(
      (m) => (person?.source === 'visitor' && m.visitorId === person.id) || looseNameKey(m.name) === looseNameKey(name)
    )
    const cell = member && cellGroups.find((g) => g.id === member.cellId)
    if (cell) {
      const rosterName = String(member.name).trim()
      return {
        section: 'cell',
        cellId: cell.id,
        name: rosterName,
        label: cell.cellName || 'their cell',
        alreadyThere: has(report?.sundayCellAttendance?.[cell.id], rosterName),
      }
    }
    return { section: 'nonCell', name, label: 'Non Cell', alreadyThere: has(report?.nonCell, name) }
  }

  /**
   * Mark a directory person present in their destination, moving them out of Non Cell or
   * another cell if they were sitting there, and record it against their own profile.
   * `othersIdx` is the Others row being linked, which is dropped now they're identified.
   */
  const assignToSundayDestination = (person, othersIdx = null) => {
    const dest = sundayDestinationFor(person)
    if (!dest.name || !canEditEffective) return
    const keys = new Set([normName(dest.name), normName(person.name)])
    const notThem = (n) => !keys.has(normName(n))

    const nonCell = (report?.nonCell || []).filter(notThem)
    const sca = Object.fromEntries(
      Object.entries(report?.sundayCellAttendance || {}).map(([id, list]) => [id, (list || []).filter(notThem)])
    )
    const patch = { nonCell, sundayCellAttendance: sca }
    if (dest.section === 'nonCell') nonCell.push(dest.name)
    if (dest.section === 'cell') {
      sca[dest.cellId] = [...(sca[dest.cellId] || []), dest.name]
      // Present and Away are mutually exclusive — marking present clears an Away mark.
      patch.sundayCellAway = {
        ...(report?.sundayCellAway || {}),
        [dest.cellId]: (report?.sundayCellAway?.[dest.cellId] || []).filter(notThem),
      }
    }
    if (othersIdx !== null) patch.others = (report?.others || []).filter((_, i) => i !== othersIdx)
    updateReport(patch)
    if (dest.section === 'riverKids') handleRiverKidsToggle(dest.name, false)
    if (dest.section !== 'nonCell') showAwayToast(`${dest.name} added to ${dest.label}.`)

    recordPersonSundayAttendance({
      date: selectedDate,
      personId: person.source === 'people' ? person.id : null,
      visitorId: person.source === 'visitor' ? person.id : null,
      name: dest.name,
      recordedBy: userProfile?.email || 'unknown',
    }).catch(() => {})
  }

  const othersLinkedNames = useMemo(
    () => new Set(Object.keys(report?.othersLinked || {})),
    [report?.othersLinked]
  )

  const pastoralLinkedNames = useMemo(
    () => new Set(Object.keys(report?.pastoralLinked || {})),
    [report?.pastoralLinked]
  )

  /**
   * Link a Pastoral Attendees entry to a real profile (People Directory, D-Light
   * visitor, cell member, PCS, or dept/worship team record) so their attendance is
   * tied to their own profile via a real personId/visitorId — same mechanism as
   * linkOthersNameToCell (recordPersonSundayAttendance), minus Others' cell-move
   * behavior, which doesn't apply here: pastoral attendance is never reassigned into
   * a cell's attendance list just because a name happens to match a cell member.
   */
  const linkPastoralNameToRecord = (idx, person) => {
    const name = String(person?.name || '').trim()
    if (!name) return
    const pastoralAttendees = [...(report?.pastoralAttendees || [])]
    pastoralAttendees[idx] = name
    const pastoralLinked = { ...(report?.pastoralLinked || {}) }
    pastoralLinked[name.toLowerCase()] = { source: person.source, id: person.id }
    updateReport({ pastoralAttendees, pastoralLinked })

    recordPersonSundayAttendance({
      date: selectedDate,
      personId: person.source === 'people' ? person.id : null,
      visitorId: person.source === 'visitor' ? person.id : null,
      name,
      recordedBy: userProfile?.email || 'unknown',
    }).catch(() => {})
  }

  // ── Pastoral Roster — global default Pastor/leadership mapping, so "tap to add"
  // pre-links to a real database record instead of an unlinked string (see
  // firestore.js's settings/pastoral_roster). The "Manage Pastoral Roster" editor was
  // removed from Live Control (Dec 2026, user's call); the saved roster still feeds
  // the suggestions. Otherwise use the member-database search below.
  const [pastoralRosterDoc, setPastoralRosterDoc] = useState({})

  useEffect(() => {
    const unsub = subscribeToPastoralRoster(setPastoralRosterDoc, () => setPastoralRosterDoc({}))
    return unsub
  }, [])

  const pastoralRosterMembers = pastoralRosterDoc?.members?.length ? pastoralRosterDoc.members : []
  // Pastoral search pool — only people already known as Pastoral Attendees: the
  // pastoral roster plus anyone recorded under Pastoral in the last ~6 months of
  // Sunday reports. Never the member database or cell rosters, so a search here
  // can't pull in (or touch) cell attendance.
  const [pastoralHistoryNames, setPastoralHistoryNames] = useState([])
  useEffect(() => {
    let alive = true
    getRecentSundayReports(26)
      .then((rs) => { if (alive) setPastoralHistoryNames((rs || []).flatMap((r) => r.pastoralAttendees || [])) })
      .catch(() => { if (alive) setPastoralHistoryNames([]) })
    return () => { alive = false }
  }, [])
  const pastoralSearchPool = useMemo(() => {
    const seen = new Map()
    const add = (name) => {
      const n = String(name || '').replace(/\s+/g, ' ').trim()
      const key = n.toLowerCase()
      if (n && !seen.has(key)) seen.set(key, { id: `pastoral:${key}`, name: n })
    }
    ;(pastoralRosterDoc?.members || []).forEach((m) => add(m.name))
    pastoralHistoryNames.forEach(add)
    return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name))
  }, [pastoralRosterDoc, pastoralHistoryNames])

  const pastoralSuggestionNames = useMemo(
    () => pastoralRosterMembers.map((m) => m.name).filter(Boolean),
    [pastoralRosterMembers]
  )
  const pastoralRosterByName = useMemo(() => {
    const map = {}
    pastoralRosterMembers.forEach((m) => { if (m.name) map[m.name.trim().toLowerCase()] = m })
    return map
  }, [pastoralRosterMembers])

  /** Tapping a pastoral suggestion both adds the name AND links it in one step,
   * when the roster has a real record for that name — no separate "Link" tap needed. */
  const handlePastoralSuggestionClick = (name) => {
    const record = pastoralRosterByName[name.trim().toLowerCase()]
    if (record?.id && record?.source) {
      const idx = (report?.pastoralAttendees || []).length
      addCellNameValue(PASTORAL_KEY.key, name)
      linkPastoralNameToRecord(idx, record)
    } else {
      addCellNameValue(PASTORAL_KEY.key, name)
    }
  }


  /**
   * Link an "Others" entry to a real profile — either a People Directory record or a
   * D-Light visitor record — so their own profile can show this Sunday's attendance.
   * Once identified they leave Others (which holds only names nobody could identify)
   * for wherever they belong: River Kids, their cell, or Non Cell.
   */
  const linkOthersNameToCell = (idx, person) => assignToSundayDestination(person, idx)

  const logByName = useMemo(() => {
    const map = {}
    for (const log of programLogs) {
      const key = String(log.programName || '').trim().toLowerCase()
      if (key && !map[key]) map[key] = log
    }
    return map
  }, [programLogs])

  const logForItem = (item) => logByName[String(item?.programName || '').trim().toLowerCase()] || null

  // Sort by actual startTime when logged (reflects real service order),
  // fall back to the configured `order` field for items not yet started.
  const sortedProgram = useMemo(() => {
    const toMs = (log) => {
      if (!log?.startTime) return null
      const d = log.startTime instanceof Date ? log.startTime : new Date(log.startTime)
      return isNaN(d.getTime()) ? null : d.getTime()
    }
    return [...(report?.programList || [])].sort((a, b) => {
      const ta = toMs(logByName[String(a.programName || '').trim().toLowerCase()])
      const tb = toMs(logByName[String(b.programName || '').trim().toLowerCase()])
      if (ta !== null && tb !== null) return ta - tb
      if (ta !== null) return -1   // timed items float before untimed
      if (tb !== null) return 1
      return (a.order ?? 0) - (b.order ?? 0)
    })
  }, [report?.programList, logByName])


  const currentProgramItem = sortedProgram.find((item) => !logForItem(item)) || null
  const allProgramsTimed = sortedProgram.length > 0 && !currentProgramItem

  // The item currently running = the one just before the next-to-time item
  const runningProgramItem = useMemo(() => {
    if (!currentProgramItem) return null
    const idx = sortedProgram.indexOf(currentProgramItem)
    return idx > 0 ? sortedProgram[idx - 1] : null
  }, [sortedProgram, currentProgramItem])
  const runningLog = runningProgramItem ? logForItem(runningProgramItem) : null
  const runningStartMs = useMemo(() => {
    if (!runningLog?.startTime) return null
    const d = runningLog.startTime instanceof Date ? runningLog.startTime : new Date(runningLog.startTime)
    return isNaN(d.getTime()) ? null : d.getTime()
  }, [runningLog])

  const updateProgramItemName = (idx, name) => {
    const updated = sortedProgram.map((item, i) => i === idx ? { ...item, programName: name } : item)
    updateReport({ programList: updated })
  }

  const updateProgramItemPlannedTime = (idx, plannedTime) => {
    const updated = sortedProgram.map((item, i) => i === idx ? { ...item, plannedTime } : item)
    updateReport({ programList: updated })
  }

  const removeProgramItem = (idx) => {
    const updated = sortedProgram
      .filter((_, i) => i !== idx)
      .map((item, i) => ({ ...item, order: i }))
    updateReport({ programList: updated })
  }


  const handleProgramStart = async () => {
    if (!canEditEffective || !currentProgramItem) return
    try {
      await addSundayProgramLog({
        programName: currentProgramItem.programName,
        startTime: new Date(),
        reportDate: selectedDate,
      })
      const logs = await getSundayProgramLogsByDate(selectedDate)
      setProgramLogs(logs)
    } catch (e) {
      console.error(e)
      alert(e?.message || 'Failed to record time')
    }
  }

  const handleDownloadExcel = async () => {
    const XLSX = await import('xlsx')
    const wb = XLSX.utils.book_new()

    // ── Sheet 1: Summary ──────────────────────────────────────────────
    const rows = []
    rows.push([`Sunday Report — ${isoToDMY(selectedDate)}`])
    rows.push([])

    if (sortedProgram.length > 0) {
      rows.push(['Program', 'Start Time'])
      sortedProgram.forEach((item) => {
        const log = logForItem(item)
        const t = log?.startTime ? (log.startTime instanceof Date ? log.startTime : new Date(log.startTime)) : null
        rows.push([item.programName, t ? format(t, 'h:mm a') : '—'])
      })
      rows.push([])
    }

    const { cellRows, othersCount, nonCellCount, secondWeekCount, thirdWeekCount, fourthWeekCount, newcomersCount, riverKidsCount, totalAdults, total } = summaryComputed
    rows.push(['Attendance', 'Count'])
    cellRows.forEach((r) => rows.push([r.name, r.count]))
    rows.push(['Others', othersCount])
    rows.push(['Non Cell', nonCellCount])
    rows.push(['New Comers', newcomersCount])
    rows.push(['First Month Comers', secondWeekCount + thirdWeekCount + fourthWeekCount])
    rows.push(['River Kids', riverKidsCount])
    rows.push(['Sunday School', Number(report?.summary?.sundaySchool) || 0])
    rows.push([])
    rows.push(['Total Adults', totalAdults])
    rows.push(['Total', total])

    const ws1 = XLSX.utils.aoa_to_sheet(rows)
    ws1['!cols'] = [{ wch: 30 }, { wch: 14 }]
    XLSX.utils.book_append_sheet(wb, ws1, 'Summary')

    // ── Sheet 2: Attendance Detail ────────────────────────────────────
    const detailRows = [['Section', 'Name']]
    cellGroups.forEach((g) => {
      const members = (report?.sundayCellAttendance?.[g.id] || []).filter(Boolean)
      members.forEach((name) => detailRows.push([g.cellName || 'Cell', name]))
    })
    const listsToExport = [
      { label: 'Pastoral Attendees', key: 'pastoralAttendees' },
      { label: 'New Comers', key: 'newComers' },
      { label: 'Others', key: 'others' },
      { label: 'Non Cell', key: 'nonCell' },
      { label: 'River Kids', key: 'riverKids' },
    ]
    listsToExport.forEach(({ label, key }) => {
      const names = (report?.[key] || []).filter(Boolean)
      names.forEach((name) => detailRows.push([label, name]))
    })
    // First Month Comers — legacy data only (secondWeekAttendeesNames/thirdWeek.../
    // fourthWeek...), kept for reports that still carry it; new reports route
    // straight into Cell/Non Cell above via the D-Light Recommendations panel
    // instead, so this stays empty for them.
    ;[
      ...(report?.secondWeekAttendeesNames || []),
      ...(report?.thirdWeekAttendeesNames || []),
      ...(report?.fourthWeekAttendeesNames || []),
    ].filter(Boolean).forEach((name) => detailRows.push(['First Month Comers', name]))

    const ws2 = XLSX.utils.aoa_to_sheet(detailRows)
    ws2['!cols'] = [{ wch: 28 }, { wch: 28 }]
    XLSX.utils.book_append_sheet(wb, ws2, 'Attendance Detail')

    XLSX.writeFile(wb, `sunday-report-${selectedDate}.xlsx`)
  }

  const handleUpdateLog = async (idx) => {
    if (!editingLogTime) return
    const item = sortedProgram[idx]
    const log = logForItem(item)
    try {
      const [h, m] = editingLogTime.split(':').map(Number)
      const d = new Date(`${selectedDate}T00:00:00`)
      d.setHours(h, m, 0, 0)
      if (log?.id) {
        await updateSundayProgramLog(log.id, d)
      } else {
        await addSundayProgramLog({
          programName: item?.programName || '',
          startTime: d,
          reportDate: selectedDate,
        })
      }
      const logs = await getSundayProgramLogsByDate(selectedDate)
      setProgramLogs(logs)
      setEditingLogIdx(null)
    } catch (e) {
      console.error(e)
      alert(e?.message || 'Failed to save time')
    }
  }

  if (!isSundayMinistryDirector) {
    return (
      <div className="p-8 text-slate-600">
        <BackButton fallback="/department/sunday-ministry" className="-ml-2.5" />
        <p className="mt-2">You do not have access to Sunday Ministry.</p>
      </div>
    )
  }

  const selectedForCell = (cellId) => new Set(report?.sundayCellAttendance?.[cellId] || [])
  const awayForCell = (cellId) => new Set(report?.sundayCellAway?.[cellId] || [])

  // PCS profiles currently marked Away — shown as a hint on the cell roster chips.
  const pcsAwayNames = new Set(
    awayEntries.map((p) => String(p.name || '').trim().toLowerCase()).filter(Boolean)
  )

  // PCS Engagement Type → "Cell Only" / "Sunday Only" tag on each cell-roster button.
  // Informational only: Cell Only people stay listed and markable here.
  const engagementOf = buildEngagementLookup(pcsEntriesAll)

  const cellsEdit = canEditEffective && !completedSections.cells
  const pastoralEdit = canEditEffective && !completedSections.cells

  return (
    <div>
      <FloatingToast toast={awayToast} />
      {!embedded && (
        <div className="px-4 pt-4">
          <h1 className="text-xl sm:text-2xl font-bold text-slate-900">Live Control</h1>
        </div>
      )}
      <BulkImportPanel
        isOpen={showBulkImport}
        onClose={() => setShowBulkImport(false)}
        selectedDate={selectedDate}
        report={report}
        updateReport={updateReport}
        cellGroups={cellGroups}
        searchPool={bulkImportSearchPool}
        cellMemberMap={cellMemberMap}
        rkKidsNorms={rkKidsNorms}
        userEmail={userProfile?.email || 'unknown'}
      />
      <div className={embedded ? "pt-1" : "p-4"}>
        <div className="w-full space-y-4">
        {/* Date nav + actions */}
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setSelectedDate(format(subWeeks(new Date(selectedDate), 1), 'yyyy-MM-dd'))}
            className="px-3 py-2 rounded-lg border border-slate-200 text-sm text-slate-600 hover:bg-slate-50"
          >
            ←
          </button>
          <DateInput
            value={selectedDate}
            onChange={(e) => setSelectedDate(e.target.value)}
            className="px-3 py-2 rounded-lg border border-slate-200 text-sm text-slate-700 bg-white"
          />
          <button
            type="button"
            onClick={() => setSelectedDate(format(addWeeks(new Date(selectedDate), 1), 'yyyy-MM-dd'))}
            className="px-3 py-2 rounded-lg border border-slate-200 text-sm text-slate-600 hover:bg-slate-50"
          >
            →
          </button>
          <button
            type="button"
            onClick={refreshAll}
            disabled={loading || refreshing}
            className="px-3 py-2 rounded-lg border border-slate-200 text-sm text-slate-500 hover:bg-slate-50 disabled:opacity-40"
            title="Refresh"
          >
            <span className={refreshing ? 'inline-block animate-spin' : 'inline-block'}>↻</span>
          </button>
          {isFounder && (
            <button
              type="button"
              onClick={() => setShowBulkImport(true)}
              className="ml-auto px-3 min-h-[44px] py-2 rounded-lg border border-amber-300 bg-amber-50 text-amber-700 text-sm font-semibold hover:bg-amber-100 active:bg-amber-200 transition-colors"
              title="Bulk import historical attendance (Founder only)"
            >
              ↑ Import
            </button>
          )}
          {canEdit && !filedView && (
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className={`${isFounder ? '' : 'ml-auto'} px-5 min-h-[44px] py-2 rounded-lg bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 active:bg-indigo-800 disabled:opacity-50 transition-colors`}
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
          )}
        </div>

        {loading ? (
          <LiveControlSkeleton />
        ) : filedView ? (
          <FiledSummaryView
            selectedDate={selectedDate}
            sortedProgram={sortedProgram}
            programLogs={programLogs}
            summaryComputed={summaryComputed}
            onEdit={() => setFiledView(false)}
          />
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-[1fr_280px] gap-5 items-start">

            {/* ── Left column: all attendance sections ── */}
            <div className="space-y-4 min-w-0">
              <h2 className="text-lg font-semibold text-slate-800">Attendance</h2>

              {/* Pastoral + cell attendance in one card (one Done for both). */}
              <AttendanceSectionShell
                sectionRef={cellsSectionRef}
                completed={completedSections.cells}
                isActive={activeSectionId === 'cells'}
                canManage={canEditEffective}
                onDone={() => handleAttendanceDone('cells')}
                onUndo={() => handleAttendanceUndo('cells')}
                title="Pastoral & Cells"
                count={summaryComputed.pastoralCount + summaryComputed.cellRows.reduce((s, r) => s + r.count, 0)}
                accent="indigo"
              >
                <NameListSection
                  hideTitle
                  title={PASTORAL_KEY.title}
                  names={report?.[PASTORAL_KEY.key] || []}
                  canEdit={pastoralEdit}
                  onAddValue={(value) => addCellNameValue(PASTORAL_KEY.key, value)}
                  onRemove={(idx) => removeCellName(PASTORAL_KEY.key, idx)}
                  people={pastoralSearchPool}
                  searchPlaceholder="Search pastoral attendees…"
                  searchEmptyText="No pastoral attendee by that name. Cell members are marked in the cell tiles below."
                  suggestions={pastoralSuggestionNames}
                  suggestionsLabel="Pastors — tap to add"
                  onSuggestionClick={handlePastoralSuggestionClick}
                  linkDirectory={othersLinkDirectory}
                  onLink={linkPastoralNameToRecord}
                  linkedNames={pastoralLinkedNames}
                  duplicateNorms={duplicateNorms}
                  className="border-0 shadow-none bg-transparent p-0"
                />
                <div className="my-4 border-t border-indigo-100" />
                {/* Compact group tiles — member picker expands below the grid */}
                <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                  {cellGroups.map((g) => {
                    const isSelected = expandedCellId === g.id
                    const cellNames = report?.sundayCellAttendance?.[g.id] || []
                    const count = cellNames.length
                    const awayCount = (report?.sundayCellAway?.[g.id] || []).length
                    // Flagged without needing to expand — a name in this cell also appears
                    // in another section (or another cell) per the global duplicateNorms set.
                    const hasDupe = cellNames.some((n) => duplicateNorms.has((n || '').replace(/\s+/g, ' ').trim().toLowerCase()))
                    return (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => setExpandedCellId(isSelected ? null : g.id)}
                        title={hasDupe ? 'Contains a duplicate name — also recorded elsewhere' : undefined}
                        className={`relative rounded-xl border-2 text-center px-2 py-3 transition active:scale-95 ${
                          hasDupe
                            ? 'border-red-400 bg-red-100'
                            : isSelected
                              ? 'border-indigo-600 bg-indigo-200 shadow-md'
                              : count > 0
                                ? 'border-indigo-300 bg-indigo-100 hover:border-indigo-500'
                                : 'border-indigo-200 bg-indigo-50 hover:border-indigo-400'
                        }`}
                      >
                        {hasDupe && (
                          <span className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-red-500 text-white text-[10px] font-bold flex items-center justify-center shadow-sm">!</span>
                        )}
                        <p className={`text-sm font-semibold leading-tight truncate ${hasDupe ? 'text-red-700' : 'text-indigo-950'}`}>{g.cellName || 'Unnamed'}</p>
                        <p className={`text-xl font-extrabold tabular-nums mt-0.5 ${hasDupe ? 'text-red-600' : count > 0 ? 'text-indigo-700' : 'text-indigo-300'}`}>{count}</p>
                        {awayCount > 0 && <p className="text-[10px] font-semibold text-sky-600 leading-none">✈ {awayCount} away</p>}
                      </button>
                    )
                  })}
                </div>

                {/* Full-width member picker for the selected group */}
                {expandedCellId && (() => {
                  const g = cellGroups.find(x => x.id === expandedCellId)
                  if (!g) return null
                  return (
                    <div className="mt-3 rounded-xl border border-indigo-200 bg-white shadow-sm overflow-hidden">
                      <div className="flex items-center justify-between px-4 py-2.5 bg-indigo-50 border-b border-indigo-100">
                        <span className="font-semibold text-indigo-800 text-sm">{g.cellName || 'Unnamed'}</span>
                        <button
                          type="button"
                          onClick={() => setExpandedCellId(null)}
                          className="text-indigo-400 hover:text-indigo-600 text-lg leading-none px-1"
                        >✕</button>
                      </div>
                      <div className="p-3">
                        {loadingMembers ? (
                          <p className="text-xs text-slate-500 py-1">Loading members…</p>
                        ) : enrichedMembersForCell.length === 0 ? (
                          <p className="text-xs text-slate-500 py-1">No active members.</p>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            {enrichedMembersForCell.map((m) => {
                              const nm = (m.name || '').trim()
                              const cellSet = selectedForCell(g.id)
                              const sel = cellSet.has(nm) || (m.originalName !== nm && cellSet.has(m.originalName))
                              const awaySet = awayForCell(g.id)
                              const isAway = !sel && (awaySet.has(nm) || (m.originalName !== nm && awaySet.has(m.originalName)))
                              const profileAway = !sel && !isAway && (pcsAwayNames.has(nm.toLowerCase()) || pcsAwayNames.has(String(m.originalName || '').trim().toLowerCase()))
                              const isDupe = sel && duplicateNorms.has(nm.replace(/\s+/g, ' ').toLowerCase())
                              const tag = engagementTag(engagementOf({ visitorId: m.visitorId, phone: m.phone, name: nm }) || engagementOf({ name: m.originalName }))
                              return (
                                <span key={m.id} className="inline-flex items-stretch">
                                  <button
                                    type="button"
                                    disabled={!cellsEdit || !nm}
                                    onClick={() => toggleMemberAttendance(g.id, nm, m.originalName)}
                                    className={`pl-3 pr-2 py-1.5 rounded-l-lg text-sm font-medium border transition ${
                                      isDupe
                                        ? 'bg-red-100 text-red-700 border-red-400'
                                        : sel
                                          ? 'bg-indigo-600 text-white border-indigo-700 shadow-sm'
                                          : isAway
                                            ? 'bg-sky-50 text-sky-800 border-sky-300'
                                            : 'bg-slate-100 text-slate-800 border-slate-200 hover:bg-slate-200'
                                    } ${!cellsEdit ? 'opacity-70 cursor-default' : ''}`}
                                  >
                                    {/* Label only — the toggle still records the official name (nm). */}
                                    {String(m.displayName || '').trim() || nm || '—'}
                                    {tag && (
                                      <span className={`ml-1.5 align-middle text-[9px] font-bold px-1.5 py-0.5 rounded-full border leading-none ${sel && !isDupe ? 'bg-white/20 text-white border-white/30' : tag.cls}`}>
                                        {tag.label}
                                      </span>
                                    )}
                                    {isAway && <span className={`ml-1.5 align-middle text-[9px] font-bold px-1.5 py-0.5 rounded-full border leading-none ${AWAY_BADGE_CLS}`}>Away</span>}
                                    {profileAway && (
                                      <span title="PCS profile is marked Away" className={`ml-1.5 align-middle text-[9px] font-bold px-1.5 py-0.5 rounded-full border leading-none opacity-70 ${AWAY_BADGE_CLS}`}>Away?</span>
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={!cellsEdit || !nm}
                                    onClick={() => toggleMemberAway(g.id, nm, m.originalName)}
                                    title={isAway ? 'Clear Away' : 'Mark Away (travelling / vacation)'}
                                    aria-label={isAway ? `Clear Away for ${nm}` : `Mark ${nm} Away`}
                                    className={`px-2 rounded-r-lg text-xs border border-l-0 transition ${
                                      isAway
                                        ? 'bg-sky-600 text-white border-sky-600'
                                        : 'bg-white text-slate-400 border-slate-200 hover:text-sky-600 hover:bg-sky-50'
                                    } ${!cellsEdit ? 'opacity-70 cursor-default' : ''}`}
                                  >
                                    ✈
                                  </button>
                                </span>
                              )
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  )
                })()}

                {cellGroups.length === 0 && <p className="text-sm text-slate-500 mt-2">No cell groups found. Add cells under Cell department.</p>}
              </AttendanceSectionShell>

              {MANUAL_ONLY_KEYS.map(({ key, title }) => {
                const refMap = {
                  others: othersSectionRef,
                  nonCell: nonCellSectionRef,
                  riverKids: riverKidsSectionRef,
                }
                const sectionRef = refMap[key]
                const manualEdit = canEditEffective && !completedSections[key]
                return (
                  <AttendanceSectionShell
                    key={key}
                    sectionRef={sectionRef}
                    completed={completedSections[key]}
                    isActive={activeSectionId === key}
                    canManage={canEditEffective}
                    onDone={() => handleAttendanceDone(key)}
                    onUndo={() => handleAttendanceUndo(key)}
                    title={key === 'nonCell' ? 'Non Cell' : key === 'riverKids' ? 'River Kids' : title}
                    count={(report?.[key] || []).filter(Boolean).length}
                    accent={{ nonCell: 'sky', others: 'amber', riverKids: 'emerald' }[key] || 'indigo'}
                  >
                    {key === 'nonCell' ? (
                      <NonCellSection
                        names={report?.[key] || []}
                        canEdit={manualEdit}
                        people={routingSearchPool}
                        destinationFor={sundayDestinationFor}
                        onAddValue={assignToSundayDestination}
                        onRemove={(idx) => removeCellName(key, idx)}
                        duplicateNorms={duplicateNorms}
                        suggestions={nonCellSuggestions}
                        loadingSuggestions={loadingNonCellSuggestions}
                        className="border-0 shadow-none bg-transparent p-0"
                        hideTitle
                      />
                    ) : key === 'riverKids' ? (
                      <RiverKidsRegistrySection
                        kids={allRkKids}
                        markedNames={report?.riverKids || []}
                        canEdit={manualEdit}
                        onToggle={handleRiverKidsToggle}
                        duplicateNorms={duplicateNorms}
                        hideTitle
                      />
                    ) : (
                      <NameListSection
                        title={title}
                        names={report?.[key] || []}
                        canEdit={manualEdit}
                        onAddValue={(value) => addCellNameValue(key, value)}
                        onRemove={(idx) => removeCellName(key, idx)}
                        linkDirectory={key === 'others' ? routingSearchPool : null}
                        onLink={key === 'others' ? linkOthersNameToCell : undefined}
                        linkedNames={key === 'others' ? othersLinkedNames : undefined}
                        allowGuest={key === 'others'}
                        duplicateNorms={duplicateNorms}
                        className="border-0 shadow-none bg-transparent p-0"
                        hideTitle
                      />
                    )}
                  </AttendanceSectionShell>
                )
              })}

              {/* ── New Comers — suggested from D-Light Visitors, confirmed into the
                  report the same way every other section is (tap-to-add from
                  suggestions, editable, removable). Previously this was a read-only
                  list of dlightSuggestions that never wrote to report.newComers, so
                  the field saved as [] and the summary dashboard always showed 0. ── */}
              <AttendanceSectionShell
                sectionRef={newComersSectionRef}
                completed={completedSections.newComers}
                isActive={activeSectionId === 'newComers'}
                canManage={canEditEffective}
                onDone={() => handleAttendanceDone('newComers')}
                onUndo={() => handleAttendanceUndo('newComers')}
                title="New Comers"
                count={(report?.newComers || []).filter(Boolean).length}
                accent="rose"
              >
                <NameListSection
                  hideTitle
                  title="New Comers"
                  names={report?.newComers || []}
                  canEdit={canEditEffective && !completedSections.newComers}
                  onAddValue={(value) => addCellNameValue('newComers', value)}
                  onRemove={(idx) => removeCellName('newComers', idx)}
                  people={newComersSearchPool}
                  searchPlaceholder="Search D-Light visitors…"
                  suggestions={dlightSuggestionsVisible}
                  loadingSuggestions={loadingDlight}
                  suggestionsLabel="From D-Light visitors this week — tap to add"
                  duplicateNorms={duplicateNorms}
                  className="border-0 shadow-none bg-transparent p-0"
                />
              </AttendanceSectionShell>

              {/* ── D-Light Recommendations — replaces the old separate Second/Third/
                  Fourth Week Attendee sections. Not a guided/completable step (no
                  sectionRef, no Done/Undo): purely optional, live-computed chips.
                  Tapping one routes the name straight into their Cell's attendance
                  or Non Cell via addDlightRecommendation, so there's no separate
                  bucket left to double-count against Total Adults. ── */}
              {dlightRecommendations.length > 0 && (
                <div className="rounded-2xl border border-indigo-200 bg-indigo-50/40 p-4">
                  <p className="text-sm font-semibold text-indigo-900">💡 D-Light Recommendations</p>
                  <p className="text-xs text-slate-500 mt-0.5 mb-3">
                    First-month D-Light visitors not yet marked present today — tap a name to add them
                    (to River Kids or their Cell if they belong there, otherwise Non Cell).
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {dlightRecommendations.map((v) => (
                      <button
                        key={v.id || v.name}
                        type="button"
                        disabled={!canEditEffective}
                        onClick={() => addDlightRecommendation(v)}
                        className="px-2.5 py-1 rounded-full text-xs font-medium bg-white text-indigo-700 border border-indigo-200 hover:bg-indigo-100 transition-colors disabled:opacity-50"
                      >
                        + {v.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* ── Right sidebar: Total banner + Program ── */}
            <div className="space-y-4 lg:sticky lg:top-[calc(var(--sticky-top,0px)+16px)] min-w-0">

              {/* Total Attendance banner */}
              {report && summaryComputed.total > 0 && (
                <div className="bg-indigo-600 text-white rounded-xl px-4 py-3 shadow-sm">
                  <div className="flex items-baseline gap-2 mb-2">
                    <span className="text-3xl font-extrabold tabular-nums">{summaryComputed.total}</span>
                    <span className="text-xs font-bold uppercase tracking-wide text-indigo-200">Total</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="bg-indigo-700/50 rounded-lg px-3 py-2 text-center">
                      <p className="text-lg font-bold tabular-nums">{summaryComputed.totalAdults}</p>
                      <p className="text-[10px] text-indigo-300 uppercase tracking-wide">Adults</p>
                    </div>
                    <div className="bg-indigo-700/50 rounded-lg px-3 py-2 text-center">
                      <p className="text-lg font-bold tabular-nums">{summaryComputed.riverKidsCount}</p>
                      <p className="text-[10px] text-indigo-300 uppercase tracking-wide">Kids</p>
                    </div>
                  </div>
                </div>
              )}

              {/* Program */}
              {(sortedProgram.length > 0 || canEditEffective) && (
                <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-semibold text-slate-800">Program</h3>
                    <Link to="/department/sunday-ministry/sunday?subtab=program" className="text-xs text-indigo-600 hover:underline">
                      Manage →
                    </Link>
                  </div>

                  {sortedProgram.length === 0 ? (
                    <p className="text-sm text-slate-400">No programs yet.</p>
                  ) : (
                    <ul className="text-sm divide-y divide-slate-100 border border-slate-100 rounded-lg">
                      {sortedProgram.map((item, idx) => {
                        const log = logForItem(item)
                        const logTime = log?.startTime
                          ? format(log.startTime instanceof Date ? log.startTime : new Date(log.startTime), 'HH:mm')
                          : null
                        const nextLog = logForItem(sortedProgram[idx + 1])
                        const durationMs = log?.startTime && nextLog?.startTime
                          ? (nextLog.startTime instanceof Date ? nextLog.startTime : new Date(nextLog.startTime)) -
                            (log.startTime instanceof Date ? log.startTime : new Date(log.startTime))
                          : null
                        const durationLabel = durationMs > 0
                          ? (() => { const m = Math.round(durationMs / 60000); return m >= 60 ? `${Math.floor(m/60)}h${m%60?` ${m%60}m`:''}` : `${m}m` })()
                          : null
                        const isEditingTime = editingLogIdx === idx
                        const isEditingName = editingProgramIdx === idx
                        const canEditName = canEditEffective && !log
                        return (
                          <li key={`${item.programName}-${idx}`} className="flex items-center gap-2 px-3 py-1.5">
                            {/* Program name */}
                            {isEditingName ? (
                              <>
                                <input
                                  type="text"
                                  value={editingProgramName}
                                  onChange={(e) => setEditingProgramName(e.target.value)}
                                  onKeyDown={(e) => { if (e.key === 'Enter') { updateProgramItemName(idx, editingProgramName); setEditingProgramIdx(null) } if (e.key === 'Escape') setEditingProgramIdx(null) }}
                                  className="flex-1 px-2 py-1 rounded border border-slate-300 text-sm font-medium min-w-0"
                                  autoFocus
                                />
                                <button type="button" onClick={() => { updateProgramItemName(idx, editingProgramName); setEditingProgramIdx(null) }} className="text-emerald-600 font-bold text-base px-1 flex-shrink-0">✓</button>
                                <button type="button" onClick={() => setEditingProgramIdx(null)} className="text-red-500 font-bold text-base px-1 flex-shrink-0">✕</button>
                              </>
                            ) : (
                              <span className="flex items-center gap-1 min-w-0 flex-1">
                                <span className="font-medium text-slate-800 truncate text-sm">{item.programName}</span>
                                {canEditName && (
                                  <button
                                    type="button"
                                    onClick={() => { setEditingProgramIdx(idx); setEditingProgramName(item.programName) }}
                                    className="text-slate-300 hover:text-slate-500 text-xs flex-shrink-0"
                                    title="Edit name"
                                  >✎</button>
                                )}
                              </span>
                            )}

                            {/* Time + duration — compact cluster */}
                            {!isEditingName && (
                              <span className="flex items-center gap-1 flex-shrink-0">
                                {/* Planned time */}
                                {editingPlannedIdx === idx ? (
                                  <>
                                    <input
                                      type="time"
                                      value={editingPlannedTime}
                                      onChange={(e) => setEditingPlannedTime(e.target.value)}
                                      className="px-1.5 py-0.5 rounded border border-indigo-300 text-xs tabular-nums w-[80px]"
                                    />
                                    <button type="button" onClick={() => { updateProgramItemPlannedTime(idx, editingPlannedTime); setEditingPlannedIdx(null) }} className="text-emerald-600 font-bold text-sm px-0.5">✓</button>
                                    <button type="button" onClick={() => setEditingPlannedIdx(null)} className="text-red-500 font-bold text-sm px-0.5">✕</button>
                                  </>
                                ) : canEditEffective && !isEditingTime ? (
                                  <button
                                    type="button"
                                    onClick={() => { setEditingPlannedIdx(idx); setEditingPlannedTime(item.plannedTime || '') }}
                                    className={`tabular-nums text-[11px] font-medium px-1 py-0.5 rounded ${item.plannedTime ? 'text-indigo-500 hover:text-indigo-700 bg-indigo-50' : 'text-slate-300 hover:text-indigo-400'}`}
                                    title={item.plannedTime ? 'Edit planned time' : 'Set planned time'}
                                  >
                                    📋{item.plannedTime || '—:—'}
                                  </button>
                                ) : item.plannedTime ? (
                                  <span className="tabular-nums text-[11px] text-indigo-500 bg-indigo-50 px-1 py-0.5 rounded">📋{item.plannedTime}</span>
                                ) : null}

                                {isEditingTime ? (
                                  <>
                                    <input
                                      type="time"
                                      value={editingLogTime}
                                      onChange={(e) => setEditingLogTime(e.target.value)}
                                      className="px-1.5 py-0.5 rounded border border-slate-300 text-xs tabular-nums w-[80px]"
                                    />
                                    <button type="button" onClick={() => handleUpdateLog(idx)} className="text-emerald-600 font-bold text-sm px-0.5">✓</button>
                                    <button type="button" onClick={() => setEditingLogIdx(null)} className="text-red-500 font-bold text-sm px-0.5">✕</button>
                                  </>
                                ) : canEditEffective ? (
                                  <button
                                    type="button"
                                    onClick={() => { setEditingLogIdx(idx); setEditingLogTime(logTime || format(new Date(), 'HH:mm')) }}
                                    className={`tabular-nums text-xs font-medium ${logTime ? 'text-slate-600 hover:text-indigo-600' : 'text-slate-300 hover:text-indigo-400'}`}
                                    title={logTime ? 'Edit actual time' : 'Set actual time'}
                                  >
                                    {logTime || '—:—'}
                                  </button>
                                ) : (
                                  <span className="text-slate-500 tabular-nums text-xs">{logTime ?? '—'}</span>
                                )}
                                {(() => {
                                  const delta = plannedDeltaMinutes(item.plannedTime, logTime)
                                  if (delta === null || isEditingTime || editingPlannedIdx === idx) return null
                                  const label = delta === 0 ? 'On time' : delta > 0 ? `+${delta}m late` : `${-delta}m early`
                                  const cls = delta === 0 ? 'bg-emerald-50 text-emerald-600' : delta > 0 ? 'bg-red-50 text-red-600' : 'bg-sky-50 text-sky-600'
                                  return <span className={`px-1 py-0.5 rounded-full text-[10px] font-semibold whitespace-nowrap ${cls}`}>{label}</span>
                                })()}
                                {durationLabel && !isEditingTime && (
                                  <span className="px-1 py-0.5 rounded-full bg-slate-100 text-slate-500 text-[10px] tabular-nums font-medium">
                                    {durationLabel}
                                  </span>
                                )}
                                {canEditEffective && !isEditingTime && (
                                  <button
                                    type="button"
                                    onClick={() => removeProgramItem(idx)}
                                    className="text-slate-200 hover:text-red-500 text-xs px-0.5 ml-0.5"
                                    title="Remove"
                                  >✕</button>
                                )}
                              </span>
                            )}
                          </li>
                        )
                      })}
                    </ul>
                  )}

                  {/* Program confirm sheet */}
                  {showProgramConfirm && (
                    <ProgramConfirmSheet
                      title="Sunday Program"
                      items={sortedProgram.map(item => ({ name: item.programName }))}
                      onConfirm={() => { setShowProgramConfirm(false); handleProgramStart() }}
                      onEdit={() => { setShowProgramConfirm(false); navigate('/department/sunday-ministry/sunday-program') }}
                    />
                  )}

                  {runningStartMs && (
                    <div className="flex flex-col items-center gap-1 pt-1">
                      <p className="text-xs text-slate-500 font-medium">Now running: <strong>{runningProgramItem?.programName}</strong></p>
                      {/* Presets the countdown/progress target from this program's
                          configured default duration (Program → Design Program), so
                          activating a segment automatically shows how much of its
                          allotted time remains instead of a bare elapsed count. */}
                      <LiveElapsedTimer
                        startedAtMs={runningStartMs}
                        plannedMinutes={programDurations[runningProgramItem?.programName] || null}
                      />
                    </div>
                  )}

                  {canEditEffective && !allProgramsTimed && (
                    <div className="flex flex-col items-center pt-1">
                      <button
                        type="button"
                        onClick={() => programLogs.length === 0 ? setShowProgramConfirm(true) : handleProgramStart()}
                        className="rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white shadow-md border-2 border-indigo-700 flex flex-col items-center justify-center cursor-pointer active:scale-[0.98] transition px-6 py-4 w-full"
                      >
                        <span className="text-xl font-bold tracking-wide">START</span>
                        <span className="text-xs text-white/90 mt-1 font-medium">
                          {currentProgramItem ? currentProgramItem.programName : 'Service'}
                        </span>
                      </button>
                    </div>
                  )}
                  {canEditEffective && allProgramsTimed && (
                    <div className="flex flex-col items-center gap-2 pt-1">
                      <p className="text-xs text-emerald-700 font-medium text-center">All times recorded.</p>
                      <button
                        type="button"
                        onClick={handleSave}
                        disabled={saving}
                        className="w-full px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold shadow transition disabled:opacity-60"
                      >
                        {saving ? 'Saving…' : 'Complete & Save →'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
        </div>
      </div>

    </div>
  )
}

// ─── Filed Report Summary (view-only, shown once the report has been saved) ───

/** Fixed accent per category so the same section always reads the same color across reports. */
const ACCENT_THEME = {
  indigo:  { bg: 'bg-gradient-to-r from-indigo-50 to-white',  border: 'border-indigo-200',  dot: 'bg-indigo-500',  badge: 'bg-indigo-600 text-white',  chip: 'bg-white border-indigo-200 text-indigo-800' },
  violet:  { bg: 'bg-gradient-to-r from-violet-50 to-white',  border: 'border-violet-200',  dot: 'bg-violet-500',  badge: 'bg-violet-600 text-white',  chip: 'bg-white border-violet-200 text-violet-800' },
  sky:     { bg: 'bg-gradient-to-r from-sky-50 to-white',     border: 'border-sky-200',     dot: 'bg-sky-500',     badge: 'bg-sky-600 text-white',     chip: 'bg-white border-sky-200 text-sky-800' },
  amber:   { bg: 'bg-gradient-to-r from-amber-50 to-white',   border: 'border-amber-200',   dot: 'bg-amber-500',   badge: 'bg-amber-600 text-white',   chip: 'bg-white border-amber-200 text-amber-800' },
  emerald: { bg: 'bg-gradient-to-r from-emerald-50 to-white', border: 'border-emerald-200', dot: 'bg-emerald-500', badge: 'bg-emerald-600 text-white', chip: 'bg-white border-emerald-200 text-emerald-800' },
  rose:    { bg: 'bg-gradient-to-r from-rose-50 to-white',    border: 'border-rose-200',    dot: 'bg-rose-500',    badge: 'bg-rose-600 text-white',    chip: 'bg-white border-rose-200 text-rose-800' },
  teal:    { bg: 'bg-gradient-to-r from-teal-50 to-white',    border: 'border-teal-200',    dot: 'bg-teal-500',    badge: 'bg-teal-600 text-white',    chip: 'bg-white border-teal-200 text-teal-800' },
  fuchsia: { bg: 'bg-gradient-to-r from-fuchsia-50 to-white', border: 'border-fuchsia-200', dot: 'bg-fuchsia-500', badge: 'bg-fuchsia-600 text-white', chip: 'bg-white border-fuchsia-200 text-fuchsia-800' },
  orange:  { bg: 'bg-gradient-to-r from-orange-50 to-white',  border: 'border-orange-200',  dot: 'bg-orange-500',  badge: 'bg-orange-600 text-white',  chip: 'bg-white border-orange-200 text-orange-800' },
}
const CELL_ACCENT_CYCLE = ['indigo', 'sky', 'teal', 'violet', 'fuchsia', 'orange']

function FiledSummaryView({ selectedDate, sortedProgram, programLogs, summaryComputed, onEdit }) {
  const {
    cellRows, othersCount, othersNames, nonCellCount, nonCellNames, secondWeekCount, secondWeekNames,
    thirdWeekCount, thirdWeekNames, fourthWeekCount, fourthWeekNames,
    newcomersCount, newcomersNames, pastoralCount, pastoralNames, riverKidsCount, riverKidsNames,
    totalAdults, total,
  } = summaryComputed
  const logByName = {}
  for (const log of programLogs) {
    const key = String(log.programName || '').trim().toLowerCase()
    if (key && !logByName[key]) logByName[key] = log
  }
  const logForItem = (item) => logByName[String(item?.programName || '').trim().toLowerCase()] || null

  // Program Timings and Attendance Summary are one accordion: opening one closes the
  // other, and tapping the open one closes it. Attendance starts open.
  const [openSection, setOpenSection] = useState('attendance')
  const toggleSection = (key) => setOpenSection((cur) => (cur === key ? null : key))
  const timedCount = sortedProgram.filter((item) => logForItem(item)?.startTime).length

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden font-sans antialiased">
      {/* Header */}
      <div className="px-5 py-4 border-b border-emerald-100 flex items-center justify-between gap-3 bg-gradient-to-r from-emerald-50 via-teal-50/60 to-white">
        <div>
          <span className="inline-flex items-center gap-1 rounded-full bg-gradient-to-r from-emerald-500 to-teal-500 px-2.5 py-0.5 text-[10px] font-extrabold uppercase tracking-[0.14em] text-white shadow-sm shadow-emerald-500/30">
            <CheckCircle2 size={12} strokeWidth={2.6} /> Filed
          </span>
          <h2 className="text-xl font-extrabold text-slate-900 tracking-tight mt-1.5">
            {format(new Date(selectedDate + 'T00:00:00'), 'EEEE, dd/MM/yyyy')}
          </h2>
          <p className="text-slate-500 text-xs mt-1">This report has been saved. Tap Edit to make changes.</p>
        </div>
        <button
          type="button"
          onClick={onEdit}
          className="px-4 min-h-[44px] py-2 rounded-xl border border-emerald-200 bg-white text-emerald-800 text-sm font-semibold hover:bg-emerald-50 active:bg-emerald-100 transition-colors flex-shrink-0"
        >
          ✎ Edit
        </button>
      </div>

      {/* Hero totals */}
      <div className="px-5 pt-5 grid grid-cols-3 gap-2.5">
        <div className="rounded-2xl p-3.5 text-center text-white bg-gradient-to-br from-indigo-600 to-violet-600 shadow-md shadow-indigo-500/25">
          <p className="text-3xl font-extrabold tabular-nums tracking-tight leading-none">{total}</p>
          <p className="text-[10px] text-indigo-100 font-bold uppercase tracking-[0.14em] mt-1.5">Total</p>
        </div>
        <div className="rounded-2xl p-3.5 text-center bg-gradient-to-br from-emerald-50 to-white border border-emerald-200">
          <p className="text-3xl font-extrabold tabular-nums tracking-tight leading-none text-emerald-700">{totalAdults}</p>
          <p className="text-[10px] text-emerald-600 font-bold uppercase tracking-[0.14em] mt-1.5">Adults</p>
        </div>
        <div className="rounded-2xl p-3.5 text-center bg-gradient-to-br from-pink-50 to-white border border-pink-200">
          <p className="text-3xl font-extrabold tabular-nums tracking-tight leading-none text-pink-700">{riverKidsCount}</p>
          <p className="text-[10px] text-pink-600 font-bold uppercase tracking-[0.14em] mt-1.5">Kids</p>
        </div>
      </div>

      <div className="p-5 space-y-3">
        {/* Program timings */}
        {sortedProgram.length > 0 && (
          <div className={`rounded-2xl border overflow-hidden transition-colors ${openSection === 'timings' ? 'border-amber-200 shadow-sm' : 'border-slate-200'}`}>
            <button
              type="button"
              onClick={() => toggleSection('timings')}
              aria-expanded={openSection === 'timings'}
              className={`w-full flex items-center gap-3 px-4 py-3 text-left transition-colors ${openSection === 'timings' ? 'bg-gradient-to-r from-amber-100 via-orange-50 to-white' : 'bg-gradient-to-r from-amber-50/70 to-white hover:from-amber-100/70'}`}
            >
              <span className="w-8 h-8 rounded-xl bg-gradient-to-br from-amber-500 to-orange-500 text-white flex items-center justify-center shadow-sm shadow-amber-500/30 flex-shrink-0">
                <Clock size={16} strokeWidth={2.4} />
              </span>
              <span className="flex-1 min-w-0">
                <span className="block text-[11px] font-extrabold uppercase tracking-[0.14em] text-amber-800">Program Timings</span>
                <span className="block text-xs text-slate-500 tabular-nums">{timedCount} of {sortedProgram.length} items timed</span>
              </span>
              <ChevronDown size={18} className={`text-amber-700 transition-transform duration-200 ${openSection === 'timings' ? 'rotate-180' : ''}`} />
            </button>
            {openSection === 'timings' && (
              <div className="p-3 space-y-1.5 bg-white">
                {sortedProgram.map((item, idx) => {
                  const log = logForItem(item)
                  const t = log?.startTime instanceof Date ? log.startTime : (log?.startTime ? new Date(log.startTime) : null)
                  const logTime = t ? format(t, 'HH:mm') : null
                  const delta = plannedDeltaMinutes(item.plannedTime, logTime)
                  const deltaLabel = delta === null ? null : delta === 0 ? 'On time' : delta > 0 ? `+${delta}m late` : `${-delta}m early`
                  const deltaCls = delta === 0 ? 'bg-emerald-100 text-emerald-700' : delta > 0 ? 'bg-red-100 text-red-700' : 'bg-sky-100 text-sky-700'
                  return (
                    <div key={idx} className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-100">
                      <span className="flex items-center gap-2 min-w-0">
                        <span className="w-6 h-6 rounded-lg bg-amber-100 text-amber-800 text-[11px] font-bold tabular-nums flex items-center justify-center flex-shrink-0">{idx + 1}</span>
                        <span className="font-semibold text-slate-800 text-sm tracking-tight truncate">{item.programName}</span>
                      </span>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        {item.plannedTime && (
                          <span className="text-indigo-600 text-xs font-semibold tabular-nums bg-indigo-50 px-1.5 py-0.5 rounded" title="Planned time">
                            📋{item.plannedTime}
                          </span>
                        )}
                        <span className={`text-sm font-bold tabular-nums ${t ? 'text-slate-900' : 'text-slate-400'}`} title="Actual time">
                          {t ? format(t, 'h:mm a') : '—'}
                        </span>
                        {deltaLabel && (
                          <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full whitespace-nowrap ${deltaCls}`}>{deltaLabel}</span>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {/* Attendance summary */}
        <div className={`rounded-2xl border overflow-hidden transition-colors ${openSection === 'attendance' ? 'border-indigo-200 shadow-sm' : 'border-slate-200'}`}>
          <button
            type="button"
            onClick={() => toggleSection('attendance')}
            aria-expanded={openSection === 'attendance'}
            className={`w-full flex items-center gap-3 px-4 py-3 text-left transition-colors ${openSection === 'attendance' ? 'bg-gradient-to-r from-indigo-100 via-violet-50 to-white' : 'bg-gradient-to-r from-indigo-50/70 to-white hover:from-indigo-100/70'}`}
          >
            <span className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-500 text-white flex items-center justify-center shadow-sm shadow-indigo-500/30 flex-shrink-0">
              <Users size={16} strokeWidth={2.4} />
            </span>
            <span className="flex-1 min-w-0">
              <span className="block text-[11px] font-extrabold uppercase tracking-[0.14em] text-indigo-800">Attendance Summary</span>
              <span className="block text-xs text-slate-500 tabular-nums">{total} total · {totalAdults} adults · {riverKidsCount} kids</span>
            </span>
            <ChevronDown size={18} className={`text-indigo-700 transition-transform duration-200 ${openSection === 'attendance' ? 'rotate-180' : ''}`} />
          </button>
          {openSection === 'attendance' && (
            <div className="p-3 space-y-2 bg-white">
              {cellRows.map((r, i) => (
                <AttendanceRow key={r.id} label={r.name} count={r.count} names={r.names} accent={CELL_ACCENT_CYCLE[i % CELL_ACCENT_CYCLE.length]} />
              ))}
              <AttendanceRow label="Pastoral" count={pastoralCount} names={pastoralNames} accent="violet" />
              <AttendanceRow label="Non Cell" count={nonCellCount} names={nonCellNames} accent="amber" />
              <AttendanceRow label="Others" count={othersCount} names={othersNames} accent="sky" />
              {(secondWeekCount + thirdWeekCount + fourthWeekCount) > 0 && (
                <AttendanceRow
                  label="First Month Comers"
                  count={secondWeekCount + thirdWeekCount + fourthWeekCount}
                  names={[...secondWeekNames, ...thirdWeekNames, ...fourthWeekNames]}
                  accent="rose"
                />
              )}
              <AttendanceRow label="New Comers" count={newcomersCount} names={newcomersNames} accent="emerald" />
              <AttendanceRow label="River Kids" count={riverKidsCount} names={riverKidsNames} accent="teal" />

              <div className="flex justify-between px-4 py-3.5 rounded-xl bg-gradient-to-r from-indigo-50 to-violet-50 border border-indigo-200 text-sm font-bold mt-1">
                <span className="text-indigo-900">Total Adults</span>
                <span className="tabular-nums text-indigo-900">{totalAdults}</span>
              </div>
              <div className="flex justify-between px-4 py-3.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-sm font-bold shadow-md shadow-indigo-500/25">
                <span className="text-white">Total Attendance</span>
                <span className="tabular-nums text-white">{total}</span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

/** One attendance category row — count badge + the actual names as a proper chip list,
 *  not a comma-joined sentence, so a large roster is still easy to scan at a glance. */
function AttendanceRow({ label, count, names, accent = 'indigo' }) {
  const { isSeniorPastorName, title: SENIOR_PASTOR_TITLE, fullTitle: SENIOR_PASTOR_FULL_TITLE } = useSeniorPastor()
  if (!count) return null
  const theme = ACCENT_THEME[accent] || ACCENT_THEME.indigo
  return (
    <div className={`rounded-xl border ${theme.border} ${theme.bg} px-4 py-3`}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <span className={`w-2 h-2 rounded-full flex-shrink-0 ${theme.dot}`} />
          <span className="text-sm font-semibold text-slate-700 tracking-tight truncate">{label}</span>
        </div>
        <span className={`text-xs font-bold tabular-nums min-w-[2rem] text-center px-2.5 py-1 rounded-full flex-shrink-0 shadow-sm ${theme.badge}`}>{count}</span>
      </div>
      {names?.length > 0 && (
        <ul className="flex flex-wrap gap-1.5 mt-2.5">
          {names.map((n, i) => {
            const isSeniorPastor = isSeniorPastorName(n)
            return (
              <li
                key={i}
                title={isSeniorPastor ? SENIOR_PASTOR_FULL_TITLE : undefined}
                className={`inline-flex items-center gap-1 border text-xs font-medium px-2.5 py-1 rounded-full shadow-sm ${
                  isSeniorPastor
                    ? 'bg-amber-100 border-amber-300 text-amber-800 font-bold'
                    : theme.chip
                }`}
              >
                {n}
                {isSeniorPastor && <span className="opacity-70">· {SENIOR_PASTOR_TITLE}</span>}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

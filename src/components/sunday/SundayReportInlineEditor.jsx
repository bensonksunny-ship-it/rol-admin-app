import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { format, parseISO } from 'date-fns'
import { Check, Loader2, Plus, X } from 'lucide-react'
import {
  getSundayReportRaw, updateSundayReportAttendance, summarizeSundayReportDoc,
  getAllCellGroupMembers, getDelightVisitors, getRiverKidsLookup,
} from '../../services/firestore'
import { formatDisplayDate } from '../../utils/date'
import DirectoryPersonSearch from './DirectoryPersonSearch'

// Sunday Reports pop-up → ⋮ → Edit. Edits one Sunday's attendance right inside the
// pop-up: the five attendance name lists, cell attendance (member checkboxes from each
// cell's roster) and service notes, with every total recalculated live by the same
// summarizeSundayReportDoc the saved view uses. Save writes only these fields
// (updateSundayReportAttendance), so nothing else Live Control keeps is touched.
//
// Visitor-first rule: only "Others" takes typed names (report-only headcount of people
// nobody could identify). Non-Cell / 2nd Week pick from the People Directory, New
// Comers from D-Light visitors, River Kids from the River Kids register.

const nk = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ')
const cleanList = (arr) => (Array.isArray(arr) ? arr.map((n) => String(n || '').trim()).filter(Boolean) : [])

// Primary sections first; Others and 2nd Week last.
const SECTIONS = [
  { key: 'nonCell', statKey: 'nonCellCount', label: 'Non Cell', picker: 'directory', hint: 'Pick from the People Directory' },
  { key: 'riverKids', statKey: 'riverKidsCount', label: 'River Kids', picker: 'kids', hint: 'Pick from the River Kids register' },
  { key: 'newComers', statKey: 'newcomers', label: 'New Comers', picker: 'visitors', hint: 'Pick from D-Light visitors' },
  { key: 'others', statKey: 'othersCount', label: 'Others', picker: 'typed', hint: 'Names nobody could identify — headcount only' },
  { key: 'secondWeekAttendeesNames', statKey: 'secondWeekAttendees', label: '2nd Week', picker: 'directory', hint: 'Pick from the People Directory' },
]

// Small searchable picker over a fixed list of names (visitors, River Kids).
function NamePicker({ options, exclude, onPick, placeholder, loading }) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [])
  const ex = new Set(exclude.map(nk))
  const query = nk(q)
  const matches = query
    ? options.filter((n) => !ex.has(nk(n)) && nk(n).includes(query)).slice(0, 8)
    : []
  return (
    <div className="relative" ref={ref}>
      <input
        value={q}
        onChange={(e) => { setQ(e.target.value); setOpen(true) }}
        onFocus={() => setOpen(true)}
        placeholder={loading ? 'Loading…' : placeholder}
        disabled={loading}
        className="w-full px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-300"
      />
      {open && query && (
        <div className="absolute z-20 mt-1 w-full max-h-56 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg">
          {matches.length === 0 ? (
            <p className="px-3 py-2 text-xs text-slate-500">No match</p>
          ) : matches.map((n) => (
            <button key={n} type="button"
              onClick={() => { onPick(n); setQ(''); setOpen(false) }}
              className="block w-full text-left px-3 py-1.5 text-sm text-slate-700 hover:bg-indigo-50">
              {n}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function TypedAdder({ exclude, onAdd }) {
  const [v, setV] = useState('')
  const add = () => {
    const name = v.trim()
    if (!name) return
    if (exclude.some((x) => nk(x) === nk(name))) { setV(''); return }
    onAdd(name); setV('')
  }
  return (
    <div className="flex gap-1.5">
      <input value={v} onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add() } }}
        placeholder="Type a name and press Enter"
        className="flex-1 min-w-0 px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-300" />
      <button type="button" onClick={add} disabled={!v.trim()}
        className="px-2.5 rounded-lg bg-slate-800 text-white disabled:opacity-40" aria-label="Add name">
        <Plus size={15} />
      </button>
    </div>
  )
}

// Attendee names as plain text. Clicking a name highlights it (rounded tinted box)
// with Edit / Remove beside it; clicking anywhere else deselects. Edit follows the
// visitor-first rule: Others is renamed in a text box, every other section swaps the
// person by picking from its own list (directory / D-Light visitors / River Kids).
function NameList({ names, tone, picker, visitors, kids, onRemove, onReplace }) {
  const [sel, setSel] = useState(null)     // index of the highlighted name
  const [editing, setEditing] = useState(false)
  const [draftName, setDraftName] = useState('')
  const ref = useRef(null)

  useEffect(() => {
    if (sel === null) return undefined
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) { setSel(null); setEditing(false) } }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [sel])

  if (!names.length) return null
  const others = (i) => names.filter((_, j) => j !== i)
  const finish = () => { setSel(null); setEditing(false) }
  const replace = (i, n) => {
    const name = String(n || '').trim()
    if (!name) return
    if (others(i).some((x) => nk(x) === nk(name))) { finish(); return } // already listed
    onReplace(i, name); finish()
  }

  return (
    <div ref={ref} className="space-y-2">
      <p className="text-sm leading-7 text-slate-700">
        {names.map((n, i) => {
          const active = sel === i
          return (
            <span key={`${n}-${i}`} className="inline-flex items-center align-middle mr-1">
              <button type="button"
                onClick={() => { setSel(active ? null : i); setEditing(false) }}
                aria-pressed={active}
                className={`px-1.5 rounded-full transition-colors cursor-pointer ${active ? 'font-semibold' : 'hover:bg-white/80'}`}
                style={active ? { background: tone.light, boxShadow: `0 0 0 1.5px ${tone.accent}`, color: tone.dark || tone.accent } : undefined}>
                {n}
              </button>
              {active && !editing && (
                <span className="inline-flex items-center gap-1 ml-1">
                  <button type="button" onClick={() => { setEditing(true); setDraftName(n) }}
                    className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50">
                    Edit
                  </button>
                  <button type="button" onClick={() => { onRemove(i); finish() }}
                    className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 border border-rose-200 text-rose-700 hover:bg-rose-100">
                    Remove
                  </button>
                </span>
              )}
              {!active && i < names.length - 1 && <span className="text-slate-300 ml-1">·</span>}
            </span>
          )
        })}
      </p>
      {sel !== null && editing && (
        <div className="rounded-xl border bg-white p-2.5 space-y-1.5" style={{ borderColor: `${tone.accent}55` }}>
          <p className="text-[11px] font-semibold text-slate-500">
            {picker === 'typed' ? <>Rename <b className="text-slate-700">{names[sel]}</b></> : <>Swap <b className="text-slate-700">{names[sel]}</b> for…</>}
          </p>
          {picker === 'typed' ? (
            <div className="flex gap-1.5">
              <input autoFocus value={draftName} onChange={(e) => setDraftName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); replace(sel, draftName) } if (e.key === 'Escape') { e.stopPropagation(); finish() } }}
                className="flex-1 min-w-0 px-3 py-1.5 rounded-lg border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-300" />
              <button type="button" onClick={() => replace(sel, draftName)} disabled={!draftName.trim()}
                className="px-3 rounded-lg text-white text-xs font-bold disabled:opacity-40" style={{ background: tone.accent }}>Save</button>
              <button type="button" onClick={finish} className="px-2.5 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100">Cancel</button>
            </div>
          ) : (
            <div className="flex gap-1.5 items-start">
              <div className="flex-1 min-w-0">
                {picker === 'directory' && <DirectoryPersonSearch compact exclude={names} placeholder="Search people directory…" onPick={(n) => replace(sel, n)} />}
                {picker === 'visitors' && <NamePicker options={visitors || []} loading={!visitors} exclude={names} placeholder="Search D-Light visitors…" onPick={(n) => replace(sel, n)} />}
                {picker === 'kids' && <NamePicker options={kids || []} loading={!kids} exclude={names} placeholder="Search River Kids…" onPick={(n) => replace(sel, n)} />}
              </div>
              <button type="button" onClick={finish} className="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-100">Cancel</button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// Nested pop-up over the report pop-up: one cell's roster as a checklist. Ticks land
// in the editor's draft straight away (the cell card's count updates live); Done /
// Close / Escape / backdrop only close this window — the report pop-up stays open,
// and nothing is saved until Save Changes.
function CellChecklistModal({ cellName, tone, roster, loading, stored, isPresent, onToggle, onSetAll, onRemoveExtra, onClose }) {
  const [q, setQ] = useState('')
  useEffect(() => {
    // Capture phase on window runs before the report pop-up's document listener, so
    // Escape closes only this window.
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const rosterKeys = new Set(roster.flatMap((m) => [nk(m.name), nk(m.alt)]).filter(Boolean))
  const extras = stored.filter((n) => !rosterKeys.has(nk(n)))
  const query = nk(q)
  const shown = query ? roster.filter((m) => nk(m.label).includes(query) || nk(m.name).includes(query)) : roster
  const presentCount = stored.length

  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-slate-900/40 sm:p-6"
      onClick={(e) => { e.stopPropagation(); onClose() }}>
      <div role="dialog" aria-modal="true" aria-label={`${cellName} attendance`}
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-lg max-h-[85vh] flex flex-col bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden">
        <div className="px-5 py-4 flex items-center gap-3 text-white" style={{ background: `linear-gradient(135deg, ${tone.accent}, ${tone.accent}cc)` }}>
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-bold uppercase tracking-wider text-white/80">Tick who came</p>
            <p className="text-lg font-black truncate">{cellName}</p>
          </div>
          <span className="rounded-2xl bg-white/20 ring-1 ring-white/30 px-3 py-1.5 text-center leading-none">
            <span className="block text-2xl font-black tabular-nums">{presentCount}</span>
            <span className="block text-[10px] font-semibold text-white/85 mt-0.5">present</span>
          </span>
          <button type="button" onClick={onClose} aria-label="Close"
            className="w-9 h-9 rounded-xl flex items-center justify-center bg-white/15 hover:bg-white/30 ring-1 ring-white/30">
            <X size={16} strokeWidth={2.4} />
          </button>
        </div>

        {roster.length > 0 && (
          <div className="px-4 pt-3 pb-2 space-y-2 border-b border-slate-100">
            {roster.length > 10 && (
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search members"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-300" />
            )}
            <div className="flex items-center gap-2 text-xs">
              <span className="text-slate-500 tabular-nums">{roster.filter(isPresent).length} of {roster.length} members</span>
              <span className="flex-1" />
              <button type="button" onClick={() => onSetAll(true)} className="font-semibold hover:underline" style={{ color: tone.accent }}>Tick all</button>
              <span className="text-slate-300">·</span>
              <button type="button" onClick={() => onSetAll(false)} className="font-semibold text-slate-500 hover:underline">Clear</button>
            </div>
          </div>
        )}

        <div className="flex-1 overflow-y-auto px-2 py-2">
          {loading ? (
            <p className="flex items-center gap-2 px-3 py-4 text-sm text-slate-500"><Loader2 size={16} className="animate-spin" /> Loading members…</p>
          ) : roster.length === 0 && extras.length === 0 ? (
            <p className="px-3 py-4 text-sm text-slate-500">No active members on this cell's roster.</p>
          ) : (
            <>
              {shown.map((m) => {
                const on = isPresent(m)
                return (
                  <label key={m.name}
                    className="flex items-center gap-3 px-3 py-2.5 rounded-xl cursor-pointer select-none transition-colors hover:bg-slate-50"
                    style={on ? { background: tone.light } : undefined}>
                    <input type="checkbox" checked={on} onChange={() => onToggle(m)} className="sr-only" />
                    <span className="w-5 h-5 rounded-md border-2 flex items-center justify-center flex-shrink-0 transition-colors"
                      style={on ? { background: tone.accent, borderColor: tone.accent, color: '#fff' } : { borderColor: '#cbd5e1' }}>
                      {on && <Check size={13} strokeWidth={3} />}
                    </span>
                    <span className={`text-sm ${on ? 'font-semibold text-slate-900' : 'text-slate-700'}`}>{m.label}</span>
                  </label>
                )
              })}
              {shown.length === 0 && <p className="px-3 py-4 text-sm text-slate-500">No member matches “{q}”.</p>}
              {extras.length > 0 && (
                <div className="mt-2 px-3 pt-3 border-t border-slate-100">
                  <p className="text-[11px] font-semibold text-slate-500 mb-1.5">Marked present but not on the current roster</p>
                  <div className="flex flex-wrap gap-1.5">
                    {extras.map((n) => (
                      <span key={`x-${n}`} className="inline-flex items-center gap-1 rounded-full border border-dashed pl-2.5 pr-1 py-1 text-xs font-semibold bg-white text-slate-600"
                        style={{ borderColor: tone.accent }}>
                        {n}
                        <button type="button" onClick={() => onRemoveExtra(n)} aria-label={`Remove ${n}`}
                          className="w-5 h-5 rounded-full flex items-center justify-center text-slate-400 hover:text-rose-600 hover:bg-rose-50">
                          <X size={12} strokeWidth={2.6} />
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div className="px-4 py-3 border-t border-slate-100 flex items-center justify-between gap-2 bg-slate-50/80">
          <p className="text-[11px] text-slate-500">Changes are kept — use Save Changes on the report to store them.</p>
          <button type="button" onClick={onClose}
            className="px-5 py-2 rounded-xl text-white text-sm font-bold shadow-md active:scale-[0.98] transition flex-shrink-0"
            style={{ background: tone.accent }}>
            Done
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}

export default function SundayReportInlineEditor({ date, cellCols, statTones, cellTones, userEmail, onCancel, onSaved, onDirtyChange }) {
  const [raw, setRaw] = useState(null)
  const [draft, setDraft] = useState(null)
  const [loadErr, setLoadErr] = useState('')
  const [members, setMembers] = useState(null) // cellId → [{ name, label }]
  const [visitors, setVisitors] = useState(null)
  const [kids, setKids] = useState(null)
  const [openCell, setOpenCell] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saveErr, setSaveErr] = useState('')
  const [baseline, setBaseline] = useState('') // JSON of the draft as loaded / last saved

  useEffect(() => {
    let alive = true
    getSundayReportRaw(date)
      .then((data) => {
        if (!alive) return
        if (!data) { setLoadErr('This report could not be found.'); return }
        setRaw(data)
        const initial = {
          others: cleanList(data.others),
          nonCell: cleanList(data.nonCell),
          riverKids: cleanList(data.riverKids),
          secondWeekAttendeesNames: cleanList(data.secondWeekAttendeesNames),
          newComers: cleanList(data.newComers),
          sundayCellAttendance: Object.fromEntries(Object.entries(data.sundayCellAttendance || {}).map(([k, v]) => [k, cleanList(v)])),
          sundayCellAway: Object.fromEntries(Object.entries(data.sundayCellAway || {}).map(([k, v]) => [k, cleanList(v)])),
          serviceNotes: typeof data.serviceNotes === 'string' ? data.serviceNotes : '',
        }
        setDraft(initial)
        setBaseline(JSON.stringify(initial))
      })
      .catch(() => { if (alive) setLoadErr('Could not load this report. Check your connection and try again.') })
    getAllCellGroupMembers()
      .then((list) => {
        if (!alive) return
        const byCell = {}
        list.filter((m) => m.status !== 'inactive' && !m.mergedInto && (m.name || m.displayName)).forEach((m) => {
          const name = String(m.name || m.displayName).trim()
          ;(byCell[m.cellId] ||= []).push({ name, label: String(m.displayName || m.name).trim(), alt: String(m.displayName || '').trim() })
        })
        Object.values(byCell).forEach((arr) => arr.sort((a, b) => a.label.localeCompare(b.label)))
        setMembers(byCell)
      })
      .catch(() => { if (alive) setMembers({}) })
    getDelightVisitors()
      .then((list) => { if (alive) setVisitors([...new Set(list.map((v) => String(v.name || '').trim()).filter(Boolean))].sort()) })
      .catch(() => { if (alive) setVisitors([]) })
    getRiverKidsLookup()
      .then((list) => { if (alive) setKids([...new Set(list.map((k) => String(k.name || '').trim()).filter(Boolean))].sort()) })
      .catch(() => { if (alive) setKids([]) })
    return () => { alive = false }
  }, [date])

  const dirty = !!draft && !!baseline && JSON.stringify(draft) !== baseline
  useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])

  // Live totals — the same arithmetic as the saved view (and the save itself).
  const live = useMemo(() => {
    if (!raw || !draft) return null
    const merged = { ...raw, ...draft }
    if (cleanList(raw.newComers).length > 0) merged.summary = { ...(raw.summary || {}), newcomers: draft.newComers.length }
    return summarizeSundayReportDoc(date, merged)
  }, [raw, draft, date])

  const setList = (key, list) => setDraft((d) => ({ ...d, [key]: list }))
  const addTo = (key, name) => setDraft((d) => (d[key].some((x) => nk(x) === nk(name)) ? d : { ...d, [key]: [...d[key], name] }))
  const removeFrom = (key, idx) => setList(key, draft[key].filter((_, i) => i !== idx))

  const isPresent = (cellId, m) => {
    const keys = new Set([nk(m.name), nk(m.alt)].filter(Boolean))
    return (draft.sundayCellAttendance[cellId] || []).some((x) => keys.has(nk(x)))
  }
  const toggleMember = (cellId, m) => {
    const keys = new Set([nk(m.name), nk(m.alt)].filter(Boolean))
    setDraft((d) => {
      const list = d.sundayCellAttendance[cellId] || []
      const present = list.some((x) => keys.has(nk(x)))
      const nextList = present ? list.filter((x) => !keys.has(nk(x))) : [...list, m.name]
      // Present and Away are mutually exclusive, as in Live Control.
      const away = d.sundayCellAway[cellId] || []
      return {
        ...d,
        sundayCellAttendance: { ...d.sundayCellAttendance, [cellId]: nextList },
        sundayCellAway: present ? d.sundayCellAway : { ...d.sundayCellAway, [cellId]: away.filter((x) => !keys.has(nk(x))) },
      }
    })
  }
  const setAllMembers = (cellId, roster, on) => setDraft((d) => {
    const keysOf = (m) => [nk(m.name), nk(m.alt)].filter(Boolean)
    const allKeys = new Set(roster.flatMap(keysOf))
    const list = d.sundayCellAttendance[cellId] || []
    const away = d.sundayCellAway[cellId] || []
    if (!on) {
      return { ...d, sundayCellAttendance: { ...d.sundayCellAttendance, [cellId]: list.filter((x) => !allKeys.has(nk(x))) } }
    }
    const have = new Set(list.map(nk))
    const add = roster.filter((m) => !keysOf(m).some((k) => have.has(k))).map((m) => m.name)
    return {
      ...d,
      sundayCellAttendance: { ...d.sundayCellAttendance, [cellId]: [...list, ...add] },
      sundayCellAway: { ...d.sundayCellAway, [cellId]: away.filter((x) => !allKeys.has(nk(x))) },
    }
  })
  const removeCellName = (cellId, name) => setDraft((d) => ({
    ...d,
    sundayCellAttendance: { ...d.sundayCellAttendance, [cellId]: (d.sundayCellAttendance[cellId] || []).filter((x) => nk(x) !== nk(name)) },
  }))

  const save = async () => {
    setSaving(true); setSaveErr('')
    try {
      const cellNames = Object.fromEntries(cellCols.map((c) => [c.id, c.name]))
      const row = await updateSundayReportAttendance(date, draft, userEmail, cellNames)
      setBaseline(JSON.stringify(draft))
      onSaved(row)
    } catch (e) {
      setSaveErr(e?.message || 'Could not save. Please try again.')
      setSaving(false)
    }
  }

  const headerButtons = (
    <div className="flex items-center gap-1.5">
      <button type="button" onClick={onCancel} disabled={saving}
        className="px-3.5 py-2 rounded-xl text-sm font-semibold bg-white/15 hover:bg-white/25 ring-1 ring-white/30 text-white transition disabled:opacity-50">
        Cancel
      </button>
      <button type="button" onClick={save} disabled={saving || !draft || !dirty}
        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white text-indigo-700 text-sm font-bold shadow-md hover:bg-indigo-50 active:scale-[0.98] transition disabled:opacity-50">
        {saving ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} strokeWidth={2.6} />}
        {saving ? 'Saving…' : 'Save Changes'}
      </button>
    </div>
  )

  return (
    <>
      <div className="sticky top-0 z-10 bg-gradient-to-r from-indigo-600 via-violet-600 to-fuchsia-600 text-white px-5 sm:px-7 py-4 sm:py-5 shadow-lg shadow-violet-600/20">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-14 h-14 rounded-2xl bg-white/15 ring-1 ring-white/30 flex flex-col items-center justify-center leading-none flex-shrink-0">
              <span className="text-[10px] font-bold uppercase tracking-wider text-white/80">{format(parseISO(date), 'MMM')}</span>
              <span className="text-2xl font-black">{format(parseISO(date), 'd')}</span>
            </div>
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-wider text-white/75 flex items-center gap-2">
                Editing <span className="rounded-full bg-amber-300 text-amber-900 px-2 py-0.5 text-[10px] font-black normal-case tracking-normal">{dirty ? 'unsaved changes' : 'no changes yet'}</span>
              </p>
              <p className="text-xl sm:text-2xl font-black tracking-tight">{formatDisplayDate(date)}</p>
            </div>
          </div>
          <div className="flex items-baseline gap-2 rounded-2xl bg-white/15 ring-1 ring-white/25 px-4 py-2">
            <span className="text-3xl sm:text-4xl font-black tabular-nums leading-none">{live ? live.totalAttendance : '—'}</span>
            <span className="text-xs font-semibold text-white/80">total attendance</span>
          </div>
          <div className="ml-auto">{headerButtons}</div>
        </div>
      </div>

      <div className="px-4 sm:px-7 py-5 sm:py-6 space-y-6">
        {loadErr && <p className="rounded-xl bg-rose-50 text-rose-700 text-sm px-4 py-3">{loadErr}</p>}
        {!loadErr && !draft && (
          <p className="flex items-center gap-2 text-sm text-slate-500"><Loader2 size={16} className="animate-spin" /> Loading the report…</p>
        )}

        {draft && live && (
          <>
            {/* Cell attendance — first; tapping a cell opens its checklist pop-up */}
            {cellCols.length > 0 && (() => {
              const counts = cellCols.map((c) => (draft.sundayCellAttendance[c.id] || []).length)
              const maxCount = Math.max(1, ...counts)
              const cellTotal = counts.reduce((a, b) => a + b, 0)
              return (
                <section>
                  <div className="flex items-baseline justify-between gap-2 mb-2.5">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      Cell groups <span className="normal-case font-medium text-slate-400">· tap a cell to tick who came</span>
                    </h3>
                    <span className="text-xs font-bold text-violet-700 bg-violet-100 rounded-full px-2.5 py-0.5 tabular-nums">{cellTotal} from cells</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5">
                    {cellCols.map((c, i) => {
                      const count = counts[i]
                      const tone = cellTones[i % cellTones.length]
                      return (
                        <button key={c.id} type="button" onClick={() => setOpenCell(c.id)}
                          className="text-left rounded-xl px-3 py-2.5 border bg-white cursor-pointer hover:shadow-md hover:border-slate-300 active:scale-[0.98] transition-all"
                          style={{ borderColor: '#e2e8f0' }}>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-semibold text-slate-700 truncate">{c.name}</span>
                            <span className="text-lg font-black tabular-nums flex-shrink-0" style={{ color: tone.accent }}>{count}</span>
                          </div>
                          <div className="mt-1.5 h-1.5 rounded-full overflow-hidden" style={{ background: `${tone.accent}1a` }}>
                            <div className="h-full rounded-full transition-all duration-300" style={{ width: `${Math.round((count / maxCount) * 100)}%`, background: tone.accent }} />
                          </div>
                        </button>
                      )
                    })}
                  </div>
                  {openCell && (() => {
                    const idx = cellCols.findIndex((x) => x.id === openCell)
                    const c = cellCols[idx]
                    if (!c) return null
                    return (
                      <CellChecklistModal
                        cellName={c.name}
                        tone={cellTones[idx % cellTones.length]}
                        roster={members?.[c.id] || []}
                        loading={!members}
                        stored={draft.sundayCellAttendance[c.id] || []}
                        isPresent={(m) => isPresent(c.id, m)}
                        onToggle={(m) => toggleMember(c.id, m)}
                        onSetAll={(on) => setAllMembers(c.id, members?.[c.id] || [], on)}
                        onRemoveExtra={(n) => removeCellName(c.id, n)}
                        onClose={() => setOpenCell(null)}
                      />
                    )
                  })()}
                </section>
              )
            })()}

            {/* Attendance lists */}
            <section>
              <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2.5">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">Attendance breakdown</h3>
                <span className="text-xs font-bold text-indigo-700 bg-indigo-100 rounded-full px-2.5 py-0.5 tabular-nums">Total Adults {live.totalAdults}</span>
              </div>
              <div className="grid md:grid-cols-2 gap-3">
                {SECTIONS.map((sec) => {
                  const tone = statTones[sec.statKey] || statTones.othersCount
                  const list = draft[sec.key]
                  const count = live[sec.statKey] ?? list.length
                  const legacyOnly = sec.key === 'newComers' && list.length === 0 && count > 0
                  return (
                    <div key={sec.key} className="rounded-2xl border p-3.5 space-y-2.5"
                      style={{ background: `linear-gradient(135deg, ${tone.light}, #ffffff)`, borderColor: `${tone.accent}33` }}>
                      <div className="flex items-baseline justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-[11px] font-bold uppercase tracking-wide" style={{ color: tone.accent }}>{sec.label}</p>
                          <p className="text-[11px] text-slate-500 truncate">{sec.hint}</p>
                        </div>
                        <span className="text-2xl font-black tabular-nums" style={{ color: tone.dark }}>{count}</span>
                      </div>
                      {legacyOnly && (
                        <p className="text-[11px] text-amber-700 bg-amber-50 rounded-lg px-2 py-1">Older report: {count} counted without names. Adding names replaces that count.</p>
                      )}
                      <NameList names={list} tone={tone} picker={sec.picker} visitors={visitors} kids={kids}
                        onRemove={(i) => removeFrom(sec.key, i)}
                        onReplace={(i, n) => setList(sec.key, list.map((x, j) => (j === i ? n : x)))} />
                      {sec.picker === 'typed' && <TypedAdder exclude={list} onAdd={(n) => addTo(sec.key, n)} />}
                      {sec.picker === 'directory' && (
                        <DirectoryPersonSearch compact exclude={list} placeholder="Search people directory…" onPick={(n) => addTo(sec.key, n)} />
                      )}
                      {sec.picker === 'visitors' && (
                        <NamePicker options={visitors || []} loading={!visitors} exclude={list} placeholder="Search D-Light visitors…" onPick={(n) => addTo(sec.key, n)} />
                      )}
                      {sec.picker === 'kids' && (
                        <NamePicker options={kids || []} loading={!kids} exclude={list} placeholder="Search River Kids…" onPick={(n) => addTo(sec.key, n)} />
                      )}
                    </div>
                  )
                })}
              </div>
            </section>

            {/* Service notes */}
            <section>
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">Service notes</h3>
              <textarea rows={3} value={draft.serviceNotes} onChange={(e) => setDraft((d) => ({ ...d, serviceNotes: e.target.value }))}
                placeholder="Anything worth remembering about this service"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-300" />
            </section>

            {saveErr && <p className="rounded-xl bg-rose-50 text-rose-700 text-sm px-4 py-3">{saveErr}</p>}
          </>
        )}
      </div>

      {/* Footer — the same two actions, always reachable at the bottom */}
      <div className="sticky bottom-0 z-10 flex items-center justify-end gap-2 px-5 sm:px-7 py-3 border-t border-slate-200 bg-white/95 backdrop-blur">
        <button type="button" onClick={onCancel} disabled={saving}
          className="px-4 py-2 rounded-xl text-sm font-semibold text-slate-600 hover:bg-slate-100 disabled:opacity-50">
          Cancel
        </button>
        <button type="button" onClick={save} disabled={saving || !draft || !dirty}
          className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white text-sm font-bold shadow-md shadow-indigo-500/30 active:scale-[0.98] transition disabled:opacity-40 disabled:shadow-none">
          {saving ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} strokeWidth={2.6} />}
          {saving ? 'Saving…' : 'Save Changes'}
        </button>
      </div>
    </>
  )
}

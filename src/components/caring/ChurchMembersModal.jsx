import { useEffect, useMemo, useState } from 'react'
import { Pencil, Search } from 'lucide-react'
import { SummaryModalShell } from './CaringSummaryModal'
import { getApprovedMembershipApplications, getMemberStatusVisitorIds, updatePCSEntry } from '../../services/firestore'
import { isChurchMember, memberSinceOf } from '../../utils/membershipPipeline'
import { getMemberDisplayName } from '../../utils/displayName'
import { isoToDMY, parseDateToYYYYMMDD } from '../../utils/date'

const COLUMNS = [
  { key: 'name', label: 'Name' },
  { key: 'number', label: 'Membership No.' },
  { key: 'since', label: 'Member Since' },
]
const showSince = (v) => (/^\d{4}$/.test(v) ? v : v ? isoToDMY(v) : '')

/** "2019" or "14/09/2019" → stored value; '' clears it; null = not a valid past date. */
function parseSince(text) {
  const s = text.trim()
  if (!s) return ''
  const today = new Date()
  if (/^\d{4}$/.test(s)) return Number(s) >= 1900 && Number(s) <= today.getFullYear() ? s : null
  if (!/^\d{1,2}[/-]\d{1,2}[/-]\d{4}$/.test(s)) return null
  const iso = parseDateToYYYYMMDD(s)
  if (!iso) return null
  const [y, m, d] = iso.split('-').map(Number)
  const date = new Date(y, m - 1, d)
  return y >= 1900 && date.getMonth() === m - 1 && date <= today ? iso : null
}

/** PCS → Church Members: everyone in PCS who holds church membership (PCS also has
 *  regular attendees who are not members). Member Since comes from memberSinceOf;
 *  Caring can type it in for members who joined before applications were in the app. */
export default function ChurchMembersModal({ entries, canEdit, onClose, onSaved, onOpenProfile }) {
  const [apps, setApps] = useState(() => new Map())
  const [memberIds, setMemberIds] = useState(() => new Set())
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [q, setQ] = useState('')
  const [sort, setSort] = useState({ key: 'name', dir: 1 })
  const [editing, setEditing] = useState(null) // { id, text }
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let live = true
    Promise.allSettled([getApprovedMembershipApplications(), getMemberStatusVisitorIds()]).then(([a, m]) => {
      if (!live) return
      if (a.status === 'fulfilled') setApps(a.value)
      if (m.status === 'fulfilled') setMemberIds(m.value)
      const failed = [a, m].filter((r) => r.status === 'rejected')
      failed.forEach((r) => console.error('Church Members load:', r.reason))
      setLoadError(failed.length > 0)
      setLoading(false)
    })
    return () => { live = false }
  }, [])

  const members = useMemo(() => entries
    .filter((e) => isChurchMember(e) || (e.visitorId && memberIds.has(e.visitorId)))
    .map((e) => ({ entry: e, name: getMemberDisplayName(e), number: String(e.membershipNumber || '').trim(), since: memberSinceOf(e, apps.get(e.id)) })),
  [entries, memberIds, apps])

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase()
    return members
      .filter((m) => !s || [m.name, m.entry.name, m.number].some((v) => String(v || '').toLowerCase().includes(s)))
      .sort((a, b) => {
        const x = a[sort.key], y = b[sort.key]
        if (!x !== !y) return x ? -1 : 1 // blanks last, either direction
        return sort.dir * x.localeCompare(y, undefined, { numeric: true }) || a.name.localeCompare(b.name)
      })
  }, [members, q, sort])

  const save = async (id) => {
    const value = parseSince(editing.text)
    if (value === null) { setError('Enter a year (2019) or a date (14/09/2019), not in the future.'); return }
    setSaving(true); setError('')
    try {
      await updatePCSEntry(id, { memberSince: value })
      onSaved(id, value)
      setEditing(null)
    } catch (err) {
      console.error('Save member since:', err)
      setError('Could not save. Please try again.')
    } finally { setSaving(false) }
  }

  return (
    <SummaryModalShell title="Church Members" subtitle={loading ? 'Loading…' : `${members.length} church ${members.length === 1 ? 'member' : 'members'} in PCS`} onClose={onClose}>
      <div className="space-y-3">
        <div className="relative">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or membership no." aria-label="Search church members"
            className="w-full min-w-0 min-h-[40px] pl-9 pr-3 rounded-xl border border-slate-300 bg-white text-sm" />
        </div>
        {loadError && <p className="text-xs text-amber-700">Some membership records could not be loaded, so the list or dates may be incomplete.</p>}
        {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
        {loading ? <p className="py-10 text-center text-sm text-slate-400">Loading…</p>
          : !shown.length ? <p className="py-10 text-center text-sm text-slate-400">{members.length ? 'No one matches.' : 'No church members recorded in PCS yet.'}</p>
            : (
              <div className="overflow-x-auto rounded-xl border border-slate-200/80">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-xs text-slate-500">
                    <tr>
                      {COLUMNS.map((c) => (
                        <th key={c.key} className="text-left font-semibold p-0" aria-sort={sort.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
                          <button type="button" className="w-full text-left px-3 py-2.5 hover:text-slate-800"
                            onClick={() => setSort((p) => ({ key: c.key, dir: p.key === c.key ? -p.dir : 1 }))}>
                            {c.label} <span aria-hidden="true">{sort.key === c.key ? (sort.dir === 1 ? '↑' : '↓') : ''}</span>
                          </button>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {shown.map(({ entry, name, number, since }) => (
                      <tr key={entry.id}>
                        <td className="px-3 py-2.5">
                          <button type="button" onClick={() => onOpenProfile(entry)} className="text-left font-semibold text-slate-800 hover:text-indigo-700 hover:underline break-words">{name || '—'}</button>
                        </td>
                        <td className="px-3 py-2.5 tabular-nums text-slate-700">{number || <span className="text-slate-400">Not assigned</span>}</td>
                        <td className="px-3 py-2.5 tabular-nums text-slate-700">
                          {editing?.id === entry.id ? (
                            <form className="flex flex-wrap items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); save(entry.id) }}>
                              <input autoFocus value={editing.text} disabled={saving} placeholder="Year or DD/MM/YYYY" aria-label={`Member since for ${name}`}
                                onChange={(e) => setEditing({ id: entry.id, text: e.target.value })}
                                onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setEditing(null); setError('') } }}
                                className="w-40 min-h-[34px] px-2 rounded-lg border border-slate-300 bg-white text-sm" />
                              <button type="submit" disabled={saving} className="min-h-[34px] px-3 rounded-lg bg-[#1e3a5f] text-white text-xs font-bold disabled:opacity-50">{saving ? 'Saving…' : 'Save'}</button>
                              <button type="button" disabled={saving} onClick={() => { setEditing(null); setError('') }} className="min-h-[34px] px-2 text-xs font-semibold text-slate-500 hover:text-slate-700">Cancel</button>
                            </form>
                          ) : (
                            <span className="inline-flex items-center gap-1.5">
                              {showSince(since) || <span className="text-slate-400">Not recorded</span>}
                              {canEdit && (
                                <button type="button" disabled={saving} aria-label={`Edit member since for ${name}`} title="Edit member since"
                                  onClick={() => { setError(''); setEditing({ id: entry.id, text: showSince(since) }) }}
                                  className="p-1.5 rounded-lg text-slate-400 hover:text-indigo-700 hover:bg-slate-100"><Pencil size={13} aria-hidden="true" /></button>
                              )}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
      </div>
    </SummaryModalShell>
  )
}

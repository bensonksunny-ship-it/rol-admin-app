import { useEffect, useState } from 'react'
import { getCellGroups, updateTask } from '../../services/firestore'
import { todoPersonOf } from '../../utils/todoTasks'

const fmtWhen = (d) => {
  const dt = d instanceof Date ? d : d?.toDate ? d.toDate() : d ? new Date(d) : null
  return dt && !isNaN(dt.getTime()) ? dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : ''
}

/**
 * D-Light To-Do popup → "N cell assignment inputs pending", answered right inside
 * the popup: one row per person with a cell selector, an optional note and
 * "Recommend Cell". Writes the same fields as the D-Light Hub's "Recommendation for
 * [Name]" modal (DepartmentHub.jsx) onto the consult task — status 'Responded',
 * recommendation, recommendedCellId / recommendedCellName — which the Cell Director
 * sees as a Cell Placement Recommendation. 'Responded' drops the task off the To-Do,
 * so the row leaves and the ribbon count goes down; `onSubmitted(ids)` hides it at
 * once, and `onAllDone` closes the popup after the last one.
 */
export default function ConsultPlacementPanel({ tasks, by = '', onSubmitted, onAllDone }) {
  const [cells, setCells] = useState(null)
  const [cellPick, setCellPick] = useState({}) // taskId → cell group id
  const [notes, setNotes] = useState({}) // taskId → note
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState({}) // taskId → message
  const [done, setDone] = useState(() => new Set())

  useEffect(() => {
    let alive = true
    getCellGroups('Cell')
      .then((groups) => { if (alive) setCells((groups || []).filter((g) => g.status !== 'inactive').sort((a, b) => String(a.cellName || '').localeCompare(String(b.cellName || '')))) })
      .catch(() => { if (alive) setCells([]) })
    return () => { alive = false }
  }, [])

  const rows = tasks.filter((t) => !done.has(t.id))

  const submit = async (t) => {
    const cell = (cells || []).find((c) => c.id === cellPick[t.id]) || null
    const note = String(notes[t.id] || '').trim()
    if (!cell && !note) return
    setBusyId(t.id); setError((e) => ({ ...e, [t.id]: '' }))
    const ids = t.mergedTaskIds || [t.id]
    try {
      const payload = {
        status: 'Responded',
        recommendation: note || `Recommended cell: ${cell.cellName || cell.id}`,
        recommendedCellId: cell?.id || '',
        recommendedCellName: cell?.cellName || '',
        respondedBy: by,
        respondedAt: new Date().toISOString(),
      }
      await Promise.all(ids.map((id) => updateTask(id, payload)))
      setDone((prev) => new Set([...prev, t.id]))
      onSubmitted?.(ids)
      if (rows.length <= 1) onAllDone?.()
    } catch (err) {
      console.error('Recommend cell (To-Do popup)', err)
      setError((e) => ({ ...e, [t.id]: err?.code === 'permission-denied' ? "You don't have permission to answer this." : 'Could not send. Please try again.' }))
    }
    setBusyId('')
  }

  if (!rows.length) return null
  return (
    <ul className="mt-3 space-y-2">
      {rows.map((t) => {
        const name = todoPersonOf(t) || t.taskTitle || 'Someone'
        const canSend = !!cellPick[t.id] || !!String(notes[t.id] || '').trim()
        return (
          <li key={t.id} className="rounded-xl bg-white border border-amber-200 p-3 space-y-2 text-slate-800">
            <div className="min-w-0">
              <p className="text-sm font-bold break-words">{name}</p>
              <p className="text-xs text-slate-500 break-words">
                {[t.consultPersonPhone, t.requestedBy && `asked by ${t.requestedBy}`, fmtWhen(t.createdAt)].filter(Boolean).join(' · ')}
              </p>
              {t.consultNote && <p className="text-xs text-slate-600 mt-1 break-words">“{t.consultNote}”</p>}
            </div>
            <select
              value={cellPick[t.id] || ''}
              onChange={(e) => setCellPick((p) => ({ ...p, [t.id]: e.target.value }))}
              disabled={cells === null}
              aria-label={`Recommended cell for ${name}`}
              className="w-full min-h-[38px] px-2 rounded-lg border border-slate-300 bg-white text-sm disabled:opacity-60"
            >
              <option value="">{cells === null ? 'Loading cells…' : 'Choose a cell…'}</option>
              {(cells || []).map((c) => (
                <option key={c.id} value={c.id}>{c.cellName || c.id}{c.leader ? ` · ${c.leader}` : ''}</option>
              ))}
            </select>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                value={notes[t.id] || ''}
                onChange={(e) => setNotes((p) => ({ ...p, [t.id]: e.target.value }))}
                placeholder="Note for the Cell Director (optional)"
                className="min-w-0 flex-1 min-h-[38px] px-2 rounded-lg border border-slate-300 text-sm"
              />
              <button
                type="button"
                disabled={!canSend || busyId === t.id}
                onClick={() => submit(t)}
                className="min-h-[38px] px-4 rounded-lg bg-blue-600 text-white text-xs font-bold hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
              >
                {busyId === t.id ? 'Sending…' : 'Recommend Cell'}
              </button>
            </div>
            {error[t.id] && <p className="text-xs text-red-600">{error[t.id]}</p>}
          </li>
        )
      })}
    </ul>
  )
}

import { useState } from 'react'
import { addDelightVisitor, updateTask } from '../../services/firestore'
import { todoPersonOf } from '../../utils/todoTasks'

const fmtWhen = (d) => {
  const dt = d instanceof Date ? d : d?.toDate ? d.toDate() : d ? new Date(d) : null
  return dt && !isNaN(dt.getTime()) ? dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' }) : ''
}
const phoneOf = (t) => t.pcsPersonPhone || t.memberPhone || t.consultPersonPhone || ''

/**
 * D-Light To-Do popup → "N people to add to D-Light", handled right inside the
 * popup: one row per person (name + phone editable, optional current place) with
 * "Register in D-Light" and "Dismiss". Same writes as the D-Light Hub's "Forwarded
 * from PCS" list (DepartmentHub.jsx): addDelightVisitor (which returns the existing
 * visitor instead of adding a duplicate), then the task, and any duplicates folded
 * into it, is marked Completed. The row leaves at once (`onSubmitted(ids)`), the
 * ribbon count goes down, and `onAllDone` closes the popup after the last one.
 */
export default function AddToDLightPanel({ tasks, by = '', onSubmitted, onAllDone }) {
  const [form, setForm] = useState({}) // taskId → { name, phone, currentPlace }
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState({})
  const [done, setDone] = useState(() => new Set())

  const rows = tasks.filter((t) => !done.has(t.id))
  const valueOf = (t) => ({ name: todoPersonOf(t), phone: phoneOf(t), currentPlace: '', ...(form[t.id] || {}) })
  const setField = (t, field, v) => setForm((p) => ({ ...p, [t.id]: { ...valueOf(t), [field]: v } }))

  const finish = async (t, register) => {
    const v = valueOf(t)
    if (register && !String(v.name).trim()) return
    if (!register && !window.confirm(`Dismiss the request to add ${v.name || 'this person'} to D-Light?`)) return
    setBusyId(t.id); setError((e) => ({ ...e, [t.id]: '' }))
    const ids = t.mergedTaskIds || [t.id]
    try {
      if (register) {
        await addDelightVisitor({
          name: String(v.name).trim(), phone: String(v.phone || '').trim(), currentPlace: String(v.currentPlace || '').trim(),
          source: 'pcs', year: new Date().getFullYear(), createdBy: by || 'unknown',
        })
      }
      await Promise.all(ids.map((id) => updateTask(id, { status: 'Completed' })))
      setDone((prev) => new Set([...prev, t.id]))
      onSubmitted?.(ids)
      if (rows.length <= 1) onAllDone?.()
    } catch (err) {
      console.error('Add to D-Light (To-Do popup)', err)
      setError((e) => ({ ...e, [t.id]: err?.code === 'permission-denied' ? "You don't have permission for this." : register ? 'Could not register. Please try again.' : 'Could not dismiss. Please try again.' }))
    }
    setBusyId('')
  }

  if (!rows.length) return null
  const inp = 'min-w-0 min-h-[38px] px-2 rounded-lg border border-slate-300 bg-white text-sm'
  return (
    <ul className="mt-3 space-y-2">
      {rows.map((t) => {
        const v = valueOf(t)
        const busy = busyId === t.id
        return (
          <li key={t.id} className="rounded-xl bg-white border border-amber-200 p-3 space-y-2 text-slate-800">
            <div className="min-w-0">
              <p className="text-sm font-bold break-words">{todoPersonOf(t) || t.taskTitle || 'Someone'}</p>
              <p className="text-xs text-slate-500 break-words">{[t.createdBy && `from ${t.createdBy}`, fmtWhen(t.createdAt)].filter(Boolean).join(' · ')}</p>
              {t.notes && <p className="text-xs text-slate-600 mt-1 break-words">{t.notes}</p>}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input value={v.name} onChange={(e) => setField(t, 'name', e.target.value)} placeholder="Full name" aria-label="Full name" className={inp} />
              <input value={v.phone} onChange={(e) => setField(t, 'phone', e.target.value)} placeholder="Phone" inputMode="tel" aria-label="Phone" className={inp} />
              <input value={v.currentPlace} onChange={(e) => setField(t, 'currentPlace', e.target.value)} placeholder="Area / place (optional)" aria-label="Area or current place" className={inp} />
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" disabled={busy} onClick={() => finish(t, false)}
                className="min-h-[38px] px-3 rounded-lg border border-slate-300 bg-white text-slate-600 text-xs font-semibold hover:bg-slate-50 disabled:opacity-50">
                Dismiss
              </button>
              <button type="button" disabled={busy || !String(v.name).trim()} onClick={() => finish(t, true)}
                className="min-h-[38px] px-4 rounded-lg bg-blue-600 text-white text-xs font-bold hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap">
                {busy ? 'Saving…' : 'Register in D-Light'}
              </button>
            </div>
            {error[t.id] && <p className="text-xs text-red-600">{error[t.id]}</p>}
          </li>
        )
      })}
    </ul>
  )
}

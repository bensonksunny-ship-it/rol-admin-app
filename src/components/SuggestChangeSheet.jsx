import { useEffect, useState } from 'react'
import DateInput from './DateInput'

/**
 * "Suggest Change" drawer for a locked detail on a public application form: the
 * applicant writes the corrected value and an optional reason. It is only a request:
 * it is sent with the application as Pending Caring Review and changes nothing until
 * Caring confirms it.
 */
export default function SuggestChangeSheet({ label, current, type = 'text', initial = null, onCancel, onSave }) {
  const [suggested, setSuggested] = useState(initial?.suggested || '')
  const [note, setNote] = useState(initial?.note || '')
  const [error, setError] = useState('')

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onCancel() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onCancel])

  const save = (e) => {
    e.preventDefault()
    const v = String(suggested || '').trim()
    if (!v) { setError('Please enter the correct value.'); return }
    if (v === String(current || '').trim()) { setError('That is the same as the current value.'); return }
    onSave({ suggested: v, note: String(note || '').trim() })
  }

  const cls = 'w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-blue-300'
  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onCancel}>
      <form onSubmit={save} onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-md bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl p-5 space-y-4">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Suggest Change</p>
          <h3 className="text-base font-bold text-slate-800">{label}</h3>
        </div>
        <div className="rounded-xl bg-slate-50 border border-slate-200 px-3 py-2">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Current</p>
          <p className="text-sm text-slate-800 break-words">{current || '—'}</p>
        </div>
        <label className="block space-y-1">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Correct value</span>
          <DateInput type={type === 'date' ? 'date' : 'text'} value={suggested} onChange={(e) => { setSuggested(e.target.value); setError('') }}
            className={cls} autoFocus />
        </label>
        <label className="block space-y-1">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Reason / note (optional)</span>
          <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} className={`${cls} resize-none`}
            placeholder="e.g. spelling as on the Aadhaar card" />
        </label>
        <p className="text-xs text-slate-500">This is sent with your application as a request. The Caring team checks it before anything is changed.</p>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex gap-2">
          <button type="button" onClick={onCancel} className="flex-1 min-h-[44px] rounded-xl border border-slate-300 text-sm font-bold text-slate-700">Cancel</button>
          <button type="submit" className="flex-1 min-h-[44px] rounded-xl bg-[#1e3a5f] text-white text-sm font-bold">Save suggestion</button>
        </div>
      </form>
    </div>
  )
}

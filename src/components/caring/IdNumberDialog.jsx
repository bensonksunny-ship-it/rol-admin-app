import { useState } from 'react'
import { createPortal } from 'react-dom'
import { idNumberMissing } from '../../utils/idVerification'
import IdCheckFields from './IdCheckFields'

/** Asks for the missing ID card type + number before a download (see useIdNumberGate). */
export default function IdNumberDialog({ people, onSave, onClose }) {
  const [edits, setEdits] = useState({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const missing = people.map((p) => [p.label, idNumberMissing({ ...p.check, ...edits[p.side] })]).filter(([, m]) => m)
  const submit = async () => {
    setSaving(true); setError('')
    try { await onSave(edits) } catch (e) {
      console.error('Save ID card number', e)
      setError(e?.code === 'permission-denied' ? "You don't have permission to add this. Ask the Caring Department to enter it." : 'Could not save. Please try again.')
      setSaving(false)
    }
  }
  return createPortal(
    <div className="fixed inset-0 z-[110] bg-black/60 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={(e) => e.stopPropagation()}>
      <div role="dialog" aria-modal="true" aria-labelledby="id-gate-title" className="w-full sm:max-w-lg max-h-[92dvh] overflow-y-auto bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl p-5 space-y-4">
        <div>
          <h2 id="id-gate-title" className="text-base font-bold text-slate-900">Add the ID card number first</h2>
          <p className="mt-1 text-sm text-slate-600">This application can be downloaded or printed only after the type of government ID card and its number are entered. Both are shown on the application.</p>
        </div>
        {people.map((p) => (
          <div key={p.side} className="space-y-2">
            {p.label && <p className="text-sm font-bold text-slate-800">{p.label}</p>}
            <IdCheckFields name={p.name} value={{ ...p.check, ...edits[p.side] }} disabled={saving}
              onChange={(patch) => setEdits((v) => ({ ...v, [p.side]: { ...v[p.side], ...patch } }))} />
          </div>
        ))}
        {missing.length > 0 && <p className="text-xs text-amber-700">Still needed: {missing.map(([label, m]) => (label ? `${label}: ${m}` : m)).join('; ')}.</p>}
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" disabled={saving} onClick={onClose} className="min-h-[40px] px-4 rounded-xl border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">Cancel</button>
          <button type="button" disabled={saving || missing.length > 0} onClick={submit} className="min-h-[40px] px-4 rounded-xl bg-[#1e3a5f] text-white text-sm font-bold hover:bg-[#16304f] disabled:opacity-50">{saving ? 'Saving…' : 'Save & Continue'}</button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

import { useState } from 'react'
import { useAuth } from '../../context/AuthContext'
import { saveBaptismApplicationEdits } from '../../services/firestore'
import { BAPTISM_FIELDS, baptismFieldValue, hasValue } from '../../constants/baptismForm'
import DateInput from '../DateInput'
import ApplicationPhotoField from './ApplicationPhotoField'

const INPUT = 'w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#1e3a5f]/30'
const LABEL = 'block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1'
const NAME_KEYS = ['firstName', 'middleName', 'lastName']
const FIELDS = BAPTISM_FIELDS.filter((f) => !NAME_KEYS.includes(f.key))

/** Official name parts as the application shows them (split from legalFullName if needed). */
function nameParts(app) {
  const parts = Object.fromEntries(NAME_KEYS.map((k) => [k, baptismFieldValue(app, k)]))
  if (!parts.firstName && !parts.lastName && app?.applicant?.legalFullName) {
    const w = String(app.applicant.legalFullName).trim().split(/\s+/)
    return { firstName: w[0] || '', middleName: w.length > 2 ? w.slice(1, -1).join(' ') : '', lastName: w.length > 1 ? w[w.length - 1] : '' }
  }
  return parts
}

/**
 * Caring's "Edit Application" for a submitted Baptism application: the Candidate
 * Information fields as inputs, with Save Changes / Cancel.
 * Save writes the application and syncs changed identity fields to PCS
 * (saveBaptismApplicationEdits); `onSaved(patchedApp, result)` lets the opener show
 * the refreshed A4 sheet straight away. Names only — never internal ids.
 */
export default function BaptismApplicationEditForm({ app, onCancel, onSaved, startCamera = false }) {
  const { userProfile } = useAuth()
  const [values, setValues] = useState(() => ({
    ...nameParts(app),
    ...Object.fromEntries(FIELDS.map((f) => [f.key, baptismFieldValue(app, f.key) || ''])),
  }))
  const notes = app?.officeNotes || '' // Notes box removed from the edit form (Dec 2026); existing notes are kept as they are
  const [photo, setPhoto] = useState(app?.photoDataUrl || '') // Cancel drops an unsaved replacement
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (k, v) => setValues((all) => ({ ...all, [k]: v }))
  const married = values.maritalStatus === 'Married'

  const save = async () => {
    setError('')
    if (!hasValue(values.firstName) || !hasValue(values.lastName)) { setError('Enter the first and last name as on the government ID.'); return }
    if (hasValue(values.dob) && !/^\d{4}-\d{2}-\d{2}$/.test(values.dob)) { setError('Enter the full date of birth (DD/MM/YYYY).'); return }
    setBusy(true)
    try {
      const sent = { ...values, ...(married ? {} : { spouseName: '' }) }
      const result = await saveBaptismApplicationEdits(app, { values: sent, officeNotes: notes, photoDataUrl: photo }, userProfile?.displayName || userProfile?.email || '')
      // The A4 sheet reads these straight away (the live record follows a moment later).
      const applicant = { ...(app.applicant || {}) }
      const prefill = { ...(app.prefill || {}) }
      for (const k of result.changed.filter((x) => x !== 'photo')) {
        applicant[k] = String(sent[k] ?? '').trim()
        if (!applicant[k] && prefill[k]) prefill[k] = ''
      }
      if (result.changed.some((k) => NAME_KEYS.includes(k))) applicant.legalFullName = NAME_KEYS.map((k) => String(sent[k] || '').trim()).filter(Boolean).join(' ')
      const photoDataUrl = result.changed.includes('photo') ? photo : app.photoDataUrl
      onSaved({ ...app, applicant, prefill, officeNotes: notes, photoDataUrl }, { ...result, notesChanged: notes.trim() !== String(app.officeNotes || '').trim() })
    } catch (e) {
      console.error('Edit baptism application', e)
      setError(e?.code === 'permission-denied' ? 'You do not have permission to edit this application.' : 'Could not save the changes. Please try again.')
      setBusy(false)
    }
  }

  const input = (f) => {
    const v = values[f.key] || ''
    if (f.type === 'date') return <DateInput value={v} onChange={(e) => set(f.key, e.target.value)} className={INPUT} />
    if (f.options) {
      return (
        <select value={v} onChange={(e) => set(f.key, e.target.value)} className={INPUT}>
          <option value="">— Select —</option>
          {f.options.map((o) => <option key={o} value={o}>{o}</option>)}
          {v && !f.options.includes(v) && <option value={v}>{v}</option>}
        </select>
      )
    }
    return <input type={f.type || 'text'} value={v} placeholder={f.placeholder || ''} onChange={(e) => set(f.key, e.target.value)} className={INPUT} autoComplete="off" />
  }

  return (
    <div className="mx-auto my-4 w-full max-w-[794px] bg-white shadow text-slate-800 flex flex-col">
      <div className="p-5 sm:p-8 space-y-5">
        <section>
          <h3 className="text-[11px] font-extrabold uppercase tracking-[.15em] text-blue-700 border-b-2 border-blue-700 pb-1">Candidate Information</h3>
          <div className="mt-3">
            <ApplicationPhotoField startCamera={startCamera} value={photo} original={app?.photoDataUrl || ''} onChange={setPhoto}
              name={app?.prefill?.displayName || [values.firstName, values.lastName].filter(Boolean).join(' ')} />
          </div>
          <div className="mt-3">
            <span className={LABEL}>Full Name (as on Government ID)</span>
            <div className="grid gap-2 sm:grid-cols-3">
              {[['firstName', 'First name'], ['middleName', 'Middle name'], ['lastName', 'Last name']].map(([k, ph]) => (
                <input key={k} aria-label={ph} placeholder={ph} value={values[k] || ''} onChange={(e) => set(k, e.target.value)} className={INPUT} autoComplete="off" />
              ))}
            </div>
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {FIELDS.filter((f) => f.key !== 'spouseName' || married).map((f) => (
              <label key={f.key} className={`block ${f.wide ? 'sm:col-span-2' : ''}`}>
                <span className={LABEL}>{f.label}{f.required && <span className="text-red-500"> *</span>}</span>
                {input(f)}
              </label>
            ))}
          </div>
        </section>
        {error && <p role="alert" className="text-sm font-semibold text-red-600">{error}</p>}
      </div>
      <div className="sticky bottom-0 border-t border-slate-200 bg-white px-5 sm:px-8 py-3 flex justify-end gap-2">
        <button type="button" disabled={busy} onClick={onCancel}
          className="min-h-[40px] px-4 rounded-xl border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60">Cancel</button>
        <button type="button" disabled={busy} onClick={save}
          className="min-h-[40px] px-4 rounded-xl bg-[#1e3a5f] text-white text-sm font-bold hover:bg-[#16304f] disabled:opacity-60">
          {busy ? 'Saving…' : 'Save Changes'}
        </button>
      </div>
    </div>
  )
}


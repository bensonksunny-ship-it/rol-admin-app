import { useState } from 'react'
import { createPortal } from 'react-dom'
import { useAuth } from '../../context/AuthContext'
import { saveBaptismCertificateDetails } from '../../services/firestore'
import { certificateMissing, certificateIsoDate } from '../../utils/baptismCertificate'
import DateInput from '../DateInput'

const INPUT = 'w-full min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#1e3a5f]/30'
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }

/**
 * Gate before a Certificate of Baptism is printed / downloaded: asks only for what the
 * certificate still lacks — "Son / Daughter of" (Father's / Mother's Name), "born on"
 * (full Date of Birth) and the Certificate Number (never made up: a batch code with no
 * serial does not count) — pre-filled with whatever is already recorded. Save writes
 * them to the PCS profile and the Baptism application (saveBaptismCertificateDetails),
 * then hands the completed certificates to `onSaved`, which prints / downloads.
 * Shows the person's display name only — never internal ids.
 */
export default function BaptismCertificateDetailsModal({ certs, onCancel, onSaved, actionLabel = 'Save & Download' }) {
  const { userProfile } = useAuth()
  // Which people need details — fixed when the modal opens, so a row doesn't vanish mid-typing.
  const [rows] = useState(() => certs.map((c, i) => ({ i, need: certificateMissing(c) })).filter((r) => r.need.any))
  const [values, setValues] = useState(() => Object.fromEntries(rows.map(({ i }) => {
    const c = certs[i]
    return [i, { fatherName: c.fatherName || '', motherName: c.motherName || '', dob: certificateIsoDate(c.dob), certificateNo: String(c.certificateNo || '').trim() }]
  })))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (i, key, v) => setValues((all) => ({ ...all, [i]: { ...all[i], [key]: v } }))
  const nameOf = (c) => c.displayName || c.name || 'Candidate'

  const problem = () => {
    for (const { i, need } of rows) {
      const v = values[i]
      const who = rows.length > 1 ? `${nameOf(certs[i])}: ` : ''
      if (need.parents && !v.fatherName.trim() && !v.motherName.trim()) return `${who}Enter the father's or mother's name.`
      if (need.dob && (!/^\d{4}-\d{2}-\d{2}$/.test(v.dob) || v.dob > today() || v.dob < '1900-01-01')) return `${who}Enter the full date of birth (DD/MM/YYYY).`
      if (need.certificateNo && !v.certificateNo.trim()) return `${who}Enter the certificate number.`
    }
    return ''
  }

  const save = async () => {
    const p = problem()
    if (p) { setError(p); return }
    setBusy(true); setError('')
    try {
      const by = userProfile?.email || userProfile?.displayName || ''
      const updated = [...certs]
      for (const { i, need } of rows) {
        const c = certs[i]
        const v = values[i]
        const patch = {
          ...(need.parents ? { fatherName: v.fatherName.trim(), motherName: v.motherName.trim() } : {}),
          ...(need.dob ? { dob: v.dob } : {}),
          ...(need.certificateNo ? { certificateNo: v.certificateNo.trim() } : {}),
        }
        if (!c.pcsEntryId && !c.visitorId) throw new Error(`${nameOf(c)} has no PCS profile — add them to PCS first.`)
        await saveBaptismCertificateDetails({ pcsEntryId: c.pcsEntryId, visitorId: c.visitorId, ...patch }, by)
        updated[i] = { ...c, ...patch }
      }
      setBusy(false)
      onSaved(updated)
    } catch (e) {
      console.error('Baptism certificate details', e)
      setError(e?.code === 'permission-denied' ? 'You do not have permission to update this PCS profile.' : (e?.message || 'Could not save the details. Please try again.'))
      setBusy(false)
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-[100] bg-black/60 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={busy ? undefined : onCancel}>
      <div role="dialog" aria-modal="true" aria-labelledby="bcd-title"
        className="w-full sm:max-w-xl max-h-[92vh] flex flex-col bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="bg-[#1e3a5f] text-white px-5 py-3">
          <p id="bcd-title" className="font-bold">Complete the certificate</p>
          <p className="text-xs text-blue-100 mt-0.5">
            {rows.length === 1 ? nameOf(certs[rows[0].i]) : `${rows.length} people`} — these details are missing. They will be saved to PCS and the Baptism application.
          </p>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-4">
          {rows.map(({ i, need }) => {
            const c = certs[i]
            const v = values[i]
            return (
              <div key={i} className={rows.length > 1 ? 'rounded-xl border border-slate-200 p-3 space-y-3' : 'space-y-3'}>
                {rows.length > 1 && <p className="text-sm font-bold text-slate-800">{nameOf(c)}</p>}
                {need.parents && (
                  <fieldset>
                    <legend className="text-xs font-bold text-slate-700">Son / Daughter of</legend>
                    <div className="mt-1 grid gap-2 sm:grid-cols-2">
                      <label className="block">
                        <span className="text-[11px] font-semibold text-slate-500">Father&apos;s Name</span>
                        <input value={v.fatherName} onChange={(e) => set(i, 'fatherName', e.target.value)} className={INPUT} autoComplete="off" />
                      </label>
                      <label className="block">
                        <span className="text-[11px] font-semibold text-slate-500">Mother&apos;s Name</span>
                        <input value={v.motherName} onChange={(e) => set(i, 'motherName', e.target.value)} className={INPUT} autoComplete="off" />
                      </label>
                    </div>
                  </fieldset>
                )}
                {need.dob && (
                  <label className="block">
                    <span className="text-xs font-bold text-slate-700">Born on (Date of Birth)</span>
                    <DateInput value={v.dob} max={today()} onChange={(e) => set(i, 'dob', e.target.value)} className={`${INPUT} mt-1`} />
                  </label>
                )}
                {need.certificateNo && (
                  <label className="block">
                    <span className="text-xs font-bold text-slate-700">Certificate Number</span>
                    <input value={v.certificateNo} onChange={(e) => set(i, 'certificateNo', e.target.value)} className={`${INPUT} mt-1`} autoComplete="off"
                      placeholder="As written in the baptism register" />
                    <span className="block mt-1 text-[11px] text-slate-500">
                      {String(c.regNo || '').trim() ? `Batch ${String(c.regNo).trim()} has no serial number recorded. ` : 'No batch serial is recorded. '}
                      Enter the number exactly as it should be printed.
                    </span>
                  </label>
                )}
              </div>
            )
          })}
          {error && <p role="alert" className="text-sm font-semibold text-red-600">{error}</p>}
        </div>
        <div className="border-t border-slate-200 px-5 py-3 flex justify-end gap-2">
          <button type="button" disabled={busy} onClick={onCancel}
            className="min-h-[40px] px-4 rounded-xl border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60">Cancel</button>
          <button type="button" disabled={busy} onClick={save}
            className="min-h-[40px] px-4 rounded-xl bg-[#1e3a5f] text-white text-sm font-bold hover:bg-[#16304f] disabled:opacity-60">
            {busy ? 'Saving…' : actionLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

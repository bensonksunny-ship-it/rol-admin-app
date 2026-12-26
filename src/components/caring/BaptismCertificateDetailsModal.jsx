import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useAuth } from '../../context/AuthContext'
import { saveBaptismCertificateDetails, getBaptismApplicationCertificateFields } from '../../services/firestore'
import { certificateIsoDate, certificateParents } from '../../utils/baptismCertificate'
import DateInput from '../DateInput'

const INPUT = 'w-full min-h-[40px] rounded-lg border bg-white px-3 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#1e3a5f]/30'
const OK = 'border-slate-300'
const EMPTY = 'border-amber-400 bg-amber-50/60'
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const t = (v) => String(v ?? '').trim()

/** Field values from what PCS gave the certificate (the fallback). */
const fromCert = (c) => ({
  fatherName: t(c.fatherName), motherName: t(c.motherName), dob: certificateIsoDate(c.dob),
  certificateNo: t(c.certificateNo), // never the batch / ROL number
})

/**
 * "Complete the certificate" — confirmation before a Certificate of Baptism is printed /
 * downloaded. Every field is shown for every person: "Son / Daughter of" (Father's /
 * Mother's Name), "born on" (full Date of Birth) and the Certificate Number, pre-filled
 * from the person's Baptism application first, then their PCS profile. The batch / ROL
 * number ("BAP-2026-B10 / #44") is never used as the Certificate Number. Empty fields are
 * highlighted; all stay editable. Save writes them to the Baptism application and PCS
 * (saveBaptismCertificateDetails), then hands the confirmed certificates to `onSaved`,
 * which makes the PDF. Display name only — never internal ids.
 */
export default function BaptismCertificateDetailsModal({ certs, onCancel, onSaved, actionLabel = 'Save & Download' }) {
  const { userProfile } = useAuth()
  const [values, setValues] = useState(() => certs.map(fromCert))
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (i, key, v) => setValues((all) => all.map((x, j) => (j === i ? { ...x, [key]: v } : x)))
  const nameOf = (c) => c.displayName || c.name || 'Candidate'
  const many = certs.length > 1

  // The Baptism application's answers win over PCS (unless edited meanwhile).
  useEffect(() => {
    let live = true
    Promise.all(certs.map((c) => (c.pcsEntryId ? getBaptismApplicationCertificateFields(c.pcsEntryId).catch(() => null) : null)))
      .then((apps) => {
        if (!live) return
        setValues((cur) => cur.map((v, i) => {
          const a = apps[i]
          if (!a) return v
          const base = fromCert(certs[i])
          const pick = (k, appVal) => (v[k] !== base[k] ? v[k] : appVal || v[k]) // keep anything typed already
          return {
            fatherName: pick('fatherName', a.fatherName), motherName: pick('motherName', a.motherName),
            dob: pick('dob', certificateIsoDate(a.dob)), certificateNo: pick('certificateNo', a.certificateNo),
          }
        }))
        setLoading(false)
      })
    return () => { live = false }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const parentsOk = (i) => !!(t(values[i].fatherName) || t(values[i].motherName) || certificateParents({ parents: certs[i].parents }))
  const dobOk = (i) => /^\d{4}-\d{2}-\d{2}$/.test(values[i].dob) && values[i].dob <= today() && values[i].dob >= '1900-01-01'
  const noOk = (i) => !!t(values[i].certificateNo)

  const problem = () => {
    for (let i = 0; i < certs.length; i++) {
      const who = many ? `${nameOf(certs[i])}: ` : ''
      if (!parentsOk(i)) return `${who}Enter the father's or mother's name.`
      if (!dobOk(i)) return `${who}Enter the full date of birth (DD/MM/YYYY).`
      if (!noOk(i)) return `${who}Enter the certificate number.`
    }
    return ''
  }

  const save = async () => {
    const p = problem()
    if (p) { setError(p); return }
    setBusy(true); setError('')
    try {
      const by = userProfile?.email || userProfile?.displayName || ''
      const updated = []
      for (let i = 0; i < certs.length; i++) {
        const c = certs[i]
        const v = values[i]
        const confirmed = { fatherName: t(v.fatherName), motherName: t(v.motherName), dob: v.dob, certificateNo: t(v.certificateNo) }
        if (!c.pcsEntryId && !c.visitorId) throw new Error(`${nameOf(c)} has no PCS profile — add them to PCS first.`)
        await saveBaptismCertificateDetails({ pcsEntryId: c.pcsEntryId, visitorId: c.visitorId, applicationId: c.applicationId, ...confirmed }, by)
        updated.push({ ...c, ...confirmed })
      }
      setBusy(false)
      onSaved(updated)
    } catch (e) {
      console.error('Baptism certificate details', e)
      setError(e?.code === 'permission-denied' ? 'You do not have permission to update this PCS profile.' : (e?.message || 'Could not save the details. Please try again.'))
      setBusy(false)
    }
  }

  const emptyCount = certs.reduce((n, _, i) => n + [parentsOk(i), dobOk(i), noOk(i)].filter((ok) => !ok).length, 0)

  return createPortal(
    <div className="fixed inset-0 z-[100] bg-black/60 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={busy ? undefined : onCancel}>
      <div role="dialog" aria-modal="true" aria-labelledby="bcd-title"
        className="w-full sm:max-w-xl max-h-[92vh] flex flex-col bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="bg-[#1e3a5f] text-white px-5 py-3">
          <p id="bcd-title" className="font-bold">Complete the certificate</p>
          <p className="text-xs text-blue-100 mt-0.5">
            {many ? `${certs.length} people` : nameOf(certs[0])} — check the details before the certificate is made. Changes are saved to the Baptism application and PCS.
          </p>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-4">
          {loading && <p className="text-xs text-slate-500">Loading the Baptism application…</p>}
          {!loading && emptyCount > 0 && (
            <p className="text-xs font-semibold text-amber-800">Fields highlighted in amber are empty — fill them in to continue.</p>
          )}
          {certs.map((c, i) => {
            const v = values[i]
            return (
              <div key={i} className={many ? 'rounded-xl border border-slate-200 p-3 space-y-3' : 'space-y-3'}>
                {many && <p className="text-sm font-bold text-slate-800">{nameOf(c)}</p>}
                <fieldset>
                  <legend className="text-xs font-bold text-slate-700">Son / Daughter of</legend>
                  <div className="mt-1 grid gap-2 sm:grid-cols-2">
                    <label className="block">
                      <span className="text-[11px] font-semibold text-slate-500">Father&apos;s Name</span>
                      <input value={v.fatherName} onChange={(e) => set(i, 'fatherName', e.target.value)} autoComplete="off"
                        className={`${INPUT} ${!loading && !parentsOk(i) ? EMPTY : OK}`} />
                    </label>
                    <label className="block">
                      <span className="text-[11px] font-semibold text-slate-500">Mother&apos;s Name</span>
                      <input value={v.motherName} onChange={(e) => set(i, 'motherName', e.target.value)} autoComplete="off"
                        className={`${INPUT} ${!loading && !parentsOk(i) ? EMPTY : OK}`} />
                    </label>
                  </div>
                  {!t(v.fatherName) && !t(v.motherName) && t(c.parents) && (
                    <span className="block mt-1 text-[11px] text-slate-500">Left blank, the certificate prints the linked parents: {t(c.parents)}.</span>
                  )}
                </fieldset>
                <label className="block">
                  <span className="text-xs font-bold text-slate-700">Born on (Date of Birth)</span>
                  <DateInput value={v.dob} max={today()} onChange={(e) => set(i, 'dob', e.target.value)}
                    className={`${INPUT} mt-1 ${!loading && !dobOk(i) ? EMPTY : OK}`} />
                </label>
                <label className="block">
                  <span className="text-xs font-bold text-slate-700">Certificate Number</span>
                  <input value={v.certificateNo} onChange={(e) => set(i, 'certificateNo', e.target.value)} autoComplete="off"
                    placeholder="As written in the baptism register"
                    className={`${INPUT} mt-1 ${!loading && !noOk(i) ? EMPTY : OK}`} />
                  <span className="block mt-1 text-[11px] text-slate-500">
                    {t(c.regNo) ? `Batch / ROL No. ${t(c.regNo)} is not the certificate number. ` : ''}Enter the certificate number exactly as it should be printed.
                  </span>
                </label>
              </div>
            )
          })}
          {error && <p role="alert" className="text-sm font-semibold text-red-600">{error}</p>}
        </div>
        <div className="border-t border-slate-200 px-5 py-3 flex justify-end gap-2">
          <button type="button" disabled={busy} onClick={onCancel}
            className="min-h-[40px] px-4 rounded-xl border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60">Cancel</button>
          <button type="button" disabled={busy || loading} onClick={save}
            className="min-h-[40px] px-4 rounded-xl bg-[#1e3a5f] text-white text-sm font-bold hover:bg-[#16304f] disabled:opacity-60">
            {busy ? 'Saving…' : actionLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}

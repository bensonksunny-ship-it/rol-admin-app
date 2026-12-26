import { useState } from 'react'
import { updateApplication, syncApplicationToProfile } from '../../services/firestore'
import { applicantFullName } from '../../utils/baptismFormPrint'
import { idCheckMissing, idCheckRecord, nameMatchOf } from '../../utils/idVerification'
import { legalNamePayload, splitName } from '../../utils/legalName'
import IdCheckFields from '../caring/IdCheckFields'
import SharedDocumentsPanel from '../caring/SharedDocumentsPanel'

const BTN = 'inline-flex items-center justify-center min-h-[34px] px-3 rounded-lg text-xs font-bold disabled:opacity-50 whitespace-nowrap'

/**
 * Baptism Stage 2, Verification: government ID number + name check, then Approve.
 * A Caring Assistant fills it in and saves; the approval stays with those who decide.
 * `run(label, fn, okText)` is BaptismStageActions' saver; `children` = Request Info.
 */
export default function BaptismIdVerification({ app, rights, busy, run, children }) {
  const [edit, setEdit] = useState({})
  const [newName, setNewName] = useState('')
  const by = rights?.by || ''
  const name = applicantFullName(app)
  const value = { ...(app.idVerification || {}), ...edit }
  const missing = idCheckMissing(value, name)
  const mismatch = nameMatchOf(value, name) === 'no'

  const save = () => run('idcheck', async () => {
    await updateApplication('baptism', app.id, { idVerification: idCheckRecord(value, by) })
    setEdit({})
  }, 'ID check saved.')

  const correctName = () => {
    const parts = legalNamePayload(splitName(newName))
    return run('name', async () => {
      const checked = { ...value, nameMatch: 'yes', checkedName: parts.legalFullName }
      await updateApplication('baptism', app.id, {
        ...Object.fromEntries(Object.entries(parts).map(([k, v]) => [`applicant.${k}`, v])),
        idVerification: idCheckRecord(checked, by),
      })
      setEdit({}); setNewName('')
    }, 'Name corrected on this application. If their PCS profile has the old Official Name, correct it there too.')
  }

  const approve = () => run('approve', async () => {
    const idVerification = idCheckRecord(value, by)
    await updateApplication('baptism', app.id, { status: 'approved', decidedBy: by, decidedAt: new Date(), idVerification })
    await syncApplicationToProfile('baptism', app, by).catch(() => {})
  }, 'Verified. Next: Cell Leader Sign Off.')

  return (
    <div className="w-full space-y-2">
      <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
        <SharedDocumentsPanel app={app} only={['idProof']} title="ID card on file" compact />
        <IdCheckFields name={name} value={value} disabled={!!busy} onChange={(patch) => setEdit((v) => ({ ...v, ...patch }))} />
        {mismatch && (
          <div className="flex flex-col sm:flex-row gap-2">
            <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Full name exactly as on the ID card" aria-label="Full name exactly as on the ID card"
              className="min-w-0 flex-1 min-h-[34px] px-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-800" />
            <button type="button" disabled={!!busy || !newName.trim()} onClick={correctName} className={`${BTN} bg-indigo-600 text-white hover:bg-indigo-700`}>
              {busy === 'name' ? 'Saving…' : 'Correct the Name'}
            </button>
          </div>
        )}
        {missing.length > 0 && <p className="text-[11px] text-amber-700">Still needed: {missing.join(', ')}.</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {rights.canDecide ? (
          <button type="button" disabled={!!busy || missing.length > 0} onClick={approve} className={`${BTN} bg-emerald-600 text-white hover:bg-emerald-700`}>
            {busy === 'approve' ? 'Saving…' : 'Approve / Verify'}
          </button>
        ) : (
          <span className={`${BTN} bg-amber-50 border border-amber-200 text-amber-800`}>Awaiting Director&apos;s decision</span>
        )}
        <button type="button" disabled={!!busy || !Object.keys(edit).length} onClick={save} className={`${BTN} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}>
          {busy === 'idcheck' ? 'Saving…' : 'Save ID Check'}
        </button>
        {children}
      </div>
    </div>
  )
}

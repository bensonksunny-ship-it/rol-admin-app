import { useEffect, useState } from 'react'
import { subscribePersonDocuments, setBaptismPrintout, getLastBaptismFileNo, archiveBaptismFile } from '../../services/firestore'
import { BAPTISM_PRINTOUTS, nextFileNo } from '../../utils/baptismProgress'
import { openBaptismFormPrint } from '../../utils/baptismFormPrint'
import { openBaptismExamPaperPrint } from '../../utils/baptismExamPaperPdf'
import { lastExamPaper, examPaperPdfData } from '../../utils/baptismExamPaper'
import { openIdCardPrint } from '../../utils/idCardPrint'
import { imageFileToDataUrl } from '../../utils/imageDataUrl'

const BTN = 'inline-flex items-center justify-center min-h-[34px] px-3 rounded-lg text-xs font-bold border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap'

/**
 * Baptism Stage 7, Documentation: the three printouts for the office file — application
 * form, exam paper, government ID card. Each has Print and a "Printed" tick; once all three
 * are ticked they are filed under a file number, which completes the stage. The number after
 * the last one used is filled in (the very first is typed) and can be changed. The ID card is the one on file for the person (handed
 * in with a Membership / Marriage application); without one, a photo chosen here is only
 * printed, never stored.
 */
export default function BaptismDocumentation({ app, name, by }) {
  const [vault, setVault] = useState(null)
  const [idPhoto, setIdPhoto] = useState('') // this screen only
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  useEffect(() => subscribePersonDocuments(app.pcsEntryId, setVault, () => setVault(null)), [app.pcsEntryId])

  const [fileNo, setFileNo] = useState('')
  const [lastNo, setLastNo] = useState('')
  useEffect(() => {
    let live = true
    getLastBaptismFileNo().then((no) => {
      if (!live || !no) return
      setLastNo(no)
      setFileNo((cur) => cur || nextFileNo(no))
    }).catch((e) => console.warn('Last baptism file number', e))
    return () => { live = false }
  }, [])

  const prints = app.certificatePrints || {}
  const paper = lastExamPaper(app)
  const idDoc = vault?.documents?.idProof || app.sharedDocuments?.idProof || null
  const idUrl = idPhoto || idDoc?.url || ''

  const run = async (label, fn, failText) => {
    setBusy(label); setError('')
    try { await fn() } catch (e) { console.error(`Baptism documentation (${label})`, e); setError(failText) }
    setBusy('')
  }
  const tick = (key, on) => {
    run(key, () => setBaptismPrintout(app, key, on, { by }), 'Could not save. Please try again.')
  }
  const allPrinted = BAPTISM_PRINTOUTS.every((p) => prints[p.key]?.at)
  const file = async () => {
    setBusy('file'); setError('')
    try { await archiveBaptismFile(app, fileNo, { by }) } catch (e) {
      console.error('Baptism documentation (file)', e)
      setError(e?.code ? 'Could not save the file number. Please try again.' : e.message)
    }
    setBusy('')
  }
  const printExam = () => run('print', async () => {
    if (!openBaptismExamPaperPrint(await examPaperPdfData(app, name))) setError('The browser blocked the print window. Allow pop-ups and try again.')
  }, 'Could not prepare the exam paper. Please try again.')
  const printId = () => { setError(openIdCardPrint(idUrl, name) ? '' : 'The browser blocked the print window. Allow pop-ups and try again.') }

  const rows = {
    form: { action: <button type="button" className={BTN} onClick={() => openBaptismFormPrint(app)}>Print</button> },
    exam: paper
      ? { action: <button type="button" disabled={!!busy} className={BTN} onClick={printExam}>{busy === 'print' ? 'Preparing…' : 'Print'}</button> }
      : { hint: 'No exam paper in the app. Tick once the paper copy is filed, or if the exam was oral.' },
    idCard: {
      hint: idPhoto ? 'Photo chosen: print it now, it is not saved.'
        : idUrl ? 'On file'
        : idDoc?.purged || idDoc?.physical ? 'A paper copy was already handed in.'
        : 'No ID card on file. Take or choose a photo to print, or tick once a photocopy is filed.',
      action: (
        <>
          {idUrl && <button type="button" className={BTN} onClick={printId}>Print</button>}
          <label className={`${BTN} cursor-pointer`}>
            {idUrl ? 'Use another photo' : 'Add ID photo'}
            <input type="file" accept="image/*" className="sr-only" onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) run('photo', async () => setIdPhoto(await imageFileToDataUrl(file, 1800, 0.9)), 'Could not read that photo. Please choose another.')
            }} />
          </label>
        </>
      ),
    },
  }

  return (
    <div className="w-full space-y-1.5">
      {BAPTISM_PRINTOUTS.map(({ key, label }) => (
        <div key={key} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2">
          <div className="min-w-0 flex-1 basis-40">
            <p className="text-xs font-bold text-slate-800">{label}</p>
            {rows[key].hint && <p className="text-[11px] text-slate-500">{rows[key].hint}</p>}
          </div>
          {rows[key].action}
          <label className="inline-flex items-center gap-1.5 min-h-[34px] text-xs font-semibold text-slate-700 cursor-pointer">
            <input type="checkbox" checked={!!prints[key]?.at} disabled={!!busy} onChange={(e) => tick(key, e.target.checked)} className="w-4 h-4 accent-emerald-600" />
            Printed
          </label>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2">
        <label className="min-w-0 flex-1 basis-40">
          <span className="block text-xs font-bold text-slate-800">File No.</span>
          <span className="block text-[11px] text-slate-500">
            {!allPrinted ? 'Tick all three printouts first.' : lastNo ? `Last used: ${lastNo}` : 'First file: enter the number written on it. The next ones follow on from it.'}
          </span>
          <input value={fileNo} onChange={(e) => setFileNo(e.target.value)} disabled={!allPrinted || !!busy} autoComplete="off"
            className="mt-1 w-full sm:w-48 min-h-[34px] px-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-800 disabled:bg-slate-50" />
        </label>
        <button type="button" disabled={!allPrinted || !fileNo.trim() || !!busy} onClick={file}
          className="inline-flex items-center justify-center min-h-[34px] px-3 rounded-lg text-xs font-bold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 whitespace-nowrap">
          {busy === 'file' ? 'Saving…' : 'File in Records'}
        </button>
      </div>
      {error && <p role="alert" className="text-[11px] text-red-600">{error}</p>}
    </div>
  )
}

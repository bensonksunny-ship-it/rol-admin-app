import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Download, Printer, X } from 'lucide-react'
import { buildMarriageCertificatePdf, downloadMarriageCertificate } from '../../utils/marriageCertificate'

/**
 * Preview Certificate — the Certificate Of Marriage (A4 portrait PDF) full-screen,
 * with one-click Print and Download PDF. "Church seal" / "Pastor's signature"
 * stamp them digitally; switch them off for a sheet that will be signed and
 * stamped by hand. `certificates` = one marriageCertificateData (or several, one
 * page each — the Marriage event's couples).
 */
export default function MarriageCertificatePreview({ certificates, onClose }) {
  const list = Array.isArray(certificates) ? certificates : [certificates]
  const [seal, setSeal] = useState(true)
  const [signature, setSignature] = useState(true)
  const [bytes, setBytes] = useState(null)
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const frameRef = useRef(null)
  const key = JSON.stringify(list)

  useEffect(() => {
    let cancelled = false
    let objectUrl = ''
    buildMarriageCertificatePdf(JSON.parse(key), { seal, signature })
      .then((b) => {
        if (cancelled) return
        objectUrl = URL.createObjectURL(new Blob([b], { type: 'application/pdf' }))
        setBytes(b)
        setUrl(objectUrl)
        setError('')
      })
      .catch((e) => { console.error('Marriage certificate', e); if (!cancelled) setError('Could not create the certificate. Please try again.') })
    return () => { cancelled = true; if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [key, seal, signature])

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prev }
  }, [onClose])

  // The PDF viewer prints the A4 page itself — no browser header / footer or app UI.
  const print = () => {
    try {
      frameRef.current.contentWindow.focus()
      frameRef.current.contentWindow.print()
    } catch {
      window.open(url, '_blank', 'noopener')
    }
  }

  const btn = 'inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-lg text-xs font-semibold transition-colors disabled:opacity-50'
  const first = list[0] || {}
  const couple = [first.groomName, first.brideName].filter(Boolean).join(' & ')

  return createPortal(
    <div className="fixed inset-0 z-[960] flex flex-col bg-slate-900/70 backdrop-blur-sm" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Certificate Of Marriage" onClick={(e) => e.stopPropagation()}
        className="m-2 sm:m-6 flex-1 min-h-0 flex flex-col rounded-2xl overflow-hidden bg-white shadow-2xl border border-slate-200">
        <div className="flex items-center gap-2 px-3 sm:px-4 py-2 border-b border-slate-200 bg-white shrink-0">
          <div className="flex-1 min-w-0">
            <p className="text-sm font-bold text-slate-900 truncate">Certificate Of Marriage</p>
            <p className="text-xs text-slate-500 truncate">{list.length > 1 ? `${list.length} couples` : couple}</p>
          </div>
          <button type="button" onClick={print} disabled={!url} className={`${btn} bg-white text-slate-700 border border-slate-300 hover:bg-slate-50`}>
            <Printer size={14} aria-hidden="true" /> <span className="hidden sm:inline">Print</span>
          </button>
          <button type="button" onClick={() => downloadMarriageCertificate(list, bytes)} disabled={!bytes} className={`${btn} bg-[#1e3a5f] text-white hover:bg-[#2a4d7a]`}>
            <Download size={14} aria-hidden="true" /> <span className="hidden sm:inline">Print /</span> Download PDF
          </button>
          <button type="button" onClick={onClose} aria-label="Close" className="w-9 h-9 flex items-center justify-center rounded-full text-slate-500 hover:bg-slate-100 shrink-0">
            <X size={18} />
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 sm:px-4 py-2 border-b border-slate-200 bg-slate-50 text-xs text-slate-700 shrink-0">
          <label className="inline-flex items-center gap-1.5">
            <input type="checkbox" checked={seal} onChange={(e) => { setUrl(''); setBytes(null); setSeal(e.target.checked) }} className="w-4 h-4 accent-[#1e3a5f]" /> Church seal
          </label>
          <label className="inline-flex items-center gap-1.5">
            <input type="checkbox" checked={signature} onChange={(e) => { setUrl(''); setBytes(null); setSignature(e.target.checked) }} className="w-4 h-4 accent-[#1e3a5f]" /> Pastor&apos;s signature
          </label>
          <span className="text-slate-500">Untick both to print a sheet that will be signed and stamped by hand.</span>
        </div>
        <div className="flex-1 min-h-0 bg-slate-100">
          {error ? (
            <p className="p-6 text-sm text-center text-red-600">{error}</p>
          ) : !url ? (
            <p className="p-6 text-sm text-center text-slate-500">Preparing certificate…</p>
          ) : (
            <div className="w-full h-full flex flex-col">
              <iframe ref={frameRef} src={`${url}#toolbar=0&view=Fit`} title="Certificate Of Marriage" className="w-full flex-1 min-h-0 border-0" />
              <p className="sm:hidden px-4 py-2 text-xs text-center text-slate-500 bg-white border-t border-slate-200">
                Certificate not showing? Tap <strong>Download PDF</strong> to open or print it.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}

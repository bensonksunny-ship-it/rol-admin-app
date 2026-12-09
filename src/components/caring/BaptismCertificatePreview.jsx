import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { baptismCertificatesUrl, printOrDownloadBaptismCertificates, downloadBaptismCertificates } from '../../utils/baptismCertificate'

/**
 * "Preview Certificate": the filled Certificate of Baptism (official template, one page
 * per person) shown in the app, with Print / Download PDF. `certs` = the certificate
 * data (utils/baptismCertificate.js); `filename` for a batch download. Only names and
 * the certificate number appear — never internal ids.
 */
export default function BaptismCertificatePreview({ certs, filename, onClose }) {
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    let made = ''
    baptismCertificatesUrl(certs)
      .then((u) => { made = u; if (live) setUrl(u); else URL.revokeObjectURL(u) })
      .catch((e) => { console.error('Baptism certificate preview', e); if (live) setError(e?.message || 'Could not create the certificate.') })
    return () => { live = false; if (made) URL.revokeObjectURL(made) }
  }, [certs])

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const run = async (fn) => {
    setBusy(true); setError('')
    try { await fn(certs, filename) } catch (e) { console.error('Baptism certificate', e); setError('Could not create the certificate. Please try again.') }
    setBusy(false)
  }

  return createPortal(
    <div className="fixed inset-0 z-[95] bg-black/60 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div className="w-full sm:max-w-3xl h-[94vh] sm:h-[92vh] flex flex-col bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="bg-[#1e3a5f] text-white px-4 sm:px-5 py-3 flex flex-wrap items-center gap-2">
          <p className="flex-1 min-w-0 font-bold truncate">
            Certificate of Baptism{certs.length === 1 && certs[0]?.name ? ` — ${certs[0].name}` : certs.length > 1 ? ` (${certs.length})` : ''}
          </p>
          <button type="button" disabled={busy || !url} onClick={() => run(printOrDownloadBaptismCertificates)}
            className="min-h-[36px] px-3 rounded-lg bg-white text-[#1e3a5f] text-xs font-bold hover:bg-blue-50 disabled:opacity-60">
            {busy ? 'Preparing…' : 'Print / Download PDF'}
          </button>
          <button type="button" onClick={onClose} aria-label="Close" className="w-9 h-9 rounded-full hover:bg-white/15 flex items-center justify-center text-lg">×</button>
        </div>
        <div className="flex-1 min-h-0 bg-slate-200">
          {error ? <p className="p-6 text-sm font-semibold text-red-600">{error}</p>
            : !url ? <p className="p-6 text-sm text-slate-500 text-center">Preparing the certificate…</p>
            : (
              <object data={`${url}#view=FitH&toolbar=0`} type="application/pdf" className="w-full h-full" aria-label="Certificate preview">
                {/* Browsers without a built-in PDF viewer (most phones). */}
                <div className="p-6 text-center space-y-3">
                  <p className="text-sm text-slate-600">This device can't show the certificate here.</p>
                  <button type="button" disabled={busy} onClick={() => run(downloadBaptismCertificates)}
                    className="min-h-[40px] px-4 rounded-xl bg-[#1e3a5f] text-white text-sm font-bold">Download PDF</button>
                </div>
              </object>
            )}
        </div>
      </div>
    </div>,
    document.body,
  )
}

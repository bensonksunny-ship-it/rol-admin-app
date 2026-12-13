import { useEffect, useMemo, useState } from 'react'
import { membershipFullName } from '../../constants/membershipForm'
import { isPdfDataUrl, dataUrlToObjectUrl } from '../../utils/paymentProof'

/**
 * ₹500 Membership Payment Screenshot uploaded by the applicant
 * (documents.membershipPayment): a thumbnail that expands into an inline preview,
 * so staff verify the payment without leaving the page. Labelled with the
 * applicant's name only. Renders nothing (or `emptyText`) when none was uploaded.
 */
export default function MembershipPaymentProof({ application, indent = true, emptyText = '' }) {
  const url = application?.documents?.membershipPayment || ''
  const pdf = isPdfDataUrl(url)
  const [open, setOpen] = useState(false)
  const pdfUrl = useMemo(() => (open && pdf ? dataUrlToObjectUrl(url) : ''), [open, pdf, url])
  useEffect(() => () => { if (pdfUrl) URL.revokeObjectURL(pdfUrl) }, [pdfUrl])

  const pad = indent ? 'pl-7 pr-3 pb-2.5' : ''
  if (typeof url !== 'string' || !url) {
    return emptyText ? <div className={pad}><p className="text-xs text-slate-500">{emptyText}</p></div> : null
  }
  const name = membershipFullName(application) || 'Applicant'

  return (
    <div className={`${pad} space-y-2`}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
        className="inline-flex items-center gap-2 text-xs font-medium text-indigo-700 hover:underline text-left">
        {pdf
          ? <span className="w-14 h-10 flex items-center justify-center rounded border border-slate-200 bg-rose-50 text-[10px] font-bold text-rose-700">PDF</span>
          : <img src={url} alt="" className="w-14 h-10 object-cover rounded border border-slate-200" />}
        <span>{open ? 'Hide' : 'View'} ₹500 payment screenshot</span>
      </button>
      {open && (
        <figure className="rounded-xl border border-slate-200 bg-slate-50 p-2">
          {pdf
            ? (pdfUrl
              ? <iframe src={pdfUrl} title={`₹500 payment receipt — ${name}`} className="w-full h-[60vh] rounded-lg bg-white" />
              : <p className="text-xs text-slate-500 p-3">Could not preview this PDF.</p>)
            : <img src={url} alt={`₹500 payment screenshot — ${name}`} className="w-full max-h-[60vh] object-contain rounded-lg bg-white" />}
          <figcaption className="mt-1.5 text-[11px] text-slate-500">₹500 Membership Payment — {name}</figcaption>
        </figure>
      )}
    </div>
  )
}

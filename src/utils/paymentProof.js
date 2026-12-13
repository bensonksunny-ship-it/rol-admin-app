import { imageFileToDataUrl } from './imageDataUrl'

// ₹500 Membership Payment Screenshot (documents.membershipPayment). The public
// application page is signed out and can't upload to Storage, so the receipt is
// kept inside the application doc as a data URL: images are shrunk to a JPEG,
// PDFs are kept as-is under a size cap (the doc is limited to 1 MB in total).
export const PAYMENT_PROOF_ACCEPT = 'image/jpeg,image/png,image/webp,image/*,application/pdf'
export const PAYMENT_PROOF_MAX_PDF_BYTES = 450 * 1024

export const isPdfDataUrl = (url) => typeof url === 'string' && url.startsWith('data:application/pdf')

export function paymentProofFileToDataUrl(file) {
  if (!file) return Promise.reject(new Error('No file'))
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '')) {
    if (file.size > PAYMENT_PROOF_MAX_PDF_BYTES) {
      return Promise.reject(new Error('That PDF is too large (max 450 KB). Please upload a screenshot image instead.'))
    }
    return new Promise((resolve, reject) => {
      const r = new FileReader()
      r.onload = () => resolve(String(r.result).replace(/^data:[^;,]*/, 'data:application/pdf'))
      r.onerror = () => reject(new Error('Could not read that PDF.'))
      r.readAsDataURL(file)
    })
  }
  return imageFileToDataUrl(file, 1400, 0.75)
}

/** A blob: URL for previewing a data URL (Chrome won't open data: PDFs directly). */
export function dataUrlToObjectUrl(dataUrl) {
  try {
    const [head, b64] = String(dataUrl).split(',')
    const mime = head.match(/^data:([^;]+)/)?.[1] || 'application/octet-stream'
    const bin = atob(b64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return URL.createObjectURL(new Blob([bytes], { type: mime }))
  } catch {
    return ''
  }
}

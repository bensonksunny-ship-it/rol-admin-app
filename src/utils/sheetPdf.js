/**
 * Save one A4 page as a PDF. `html` is a full document whose `.sheet` element is
 * 210 × 297 mm; it is drawn off-screen, so what the sheet shows is what is saved.
 */
export async function downloadSheetPdf(html, fileName) {
  const [{ default: html2canvas }, { jsPDF }] = await Promise.all([import('html2canvas'), import('jspdf')])
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  Object.assign(frame.style, { position: 'fixed', left: '-10000px', top: '0', width: '794px', height: '1123px', border: '0' })
  document.body.appendChild(frame)
  try {
    const d = frame.contentDocument
    d.open(); d.write(html); d.close()
    await Promise.all([...d.images].map((img) => img.decode().catch(() => img.remove())))
    await new Promise((r) => setTimeout(r, 50))
    const canvas = await html2canvas(d.querySelector('.sheet'), { scale: 3, backgroundColor: '#ffffff', windowWidth: 794, windowHeight: 1123 })
    const pdf = new jsPDF({ unit: 'mm', format: 'a4' })
    pdf.addImage(canvas.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, 210, 297)
    pdf.save(fileName)
  } finally {
    frame.remove()
  }
}

/** "Asha Mathew" → "Asha-Mathew" for a file name. */
export const fileNamePart = (v, fallback) => String(v || '').replace(/[^\p{L}\p{M}\p{N}\s-]/gu, '').trim().replace(/\s+/g, '-') || fallback

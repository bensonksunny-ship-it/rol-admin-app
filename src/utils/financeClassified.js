// Every printed / exported finance report carries this notice (Dec 2026, user's
// call): finance files are Grade A Classified (wording below is the user's own —
// keep it word for word). Used by:
//  - utils/financeStatement.js                 Income / Expense statement PDF + print
//  - pages/accounts/TallyPage.jsx              Account sheet PDF
//  - pages/accounts/tally/index.js             Account sheet Excel (print header)
//  - pages/accounts/insights/annualReport.js   Insights report + page prints
// A new finance print or export must carry it too.

export const CLASSIFIED_TITLE = 'GRADE A CLASSIFIED FILE'
export const CLASSIFIED_NOTE_1 = 'Grade A files are strictly confidential and may be accessed or viewed only under the direct supervision of the Office of the Senior Pastor.'
export const CLASSIFIED_NOTE_2 = 'They must not be displayed, shared, or disclosed to any other individual without prior authorisation.'
export const CLASSIFIED_NOTE = `${CLASSIFIED_NOTE_1} ${CLASSIFIED_NOTE_2}`

const RED = [185, 28, 28]

/**
 * Stamps every page of a jsPDF document: a red notice across the top margin
 * (y = 2.5mm to ~13mm, so content should start at 14mm or lower) and a faint
 * diagonal "GRADE A CLASSIFIED" watermark across the page.
 */
export function stampClassifiedPdf(doc) {
  const pages = doc.getNumberOfPages()
  const W = doc.internal.pageSize.getWidth()
  const H = doc.internal.pageSize.getHeight()
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p)
    // Watermark (behind nothing — very faint so the figures stay readable).
    doc.saveGraphicsState()
    if (doc.GState) doc.setGState(new doc.GState({ opacity: 0.07 }))
    doc.setFont('helvetica', 'bold'); doc.setFontSize(54); doc.setTextColor(...RED)
    doc.text('GRADE A CLASSIFIED', W / 2, H / 2, { align: 'center', angle: 35 })
    doc.restoreGraphicsState()
    // Top notice.
    const boxW = W - 20
    doc.setFont('helvetica', 'normal'); doc.setFontSize(6.2)
    const lines = doc.splitTextToSize(CLASSIFIED_NOTE, boxW - 6).slice(0, 2)
    doc.setDrawColor(...RED); doc.setLineWidth(0.4)
    doc.roundedRect(10, 2.5, boxW, 10.8, 1.5, 1.5, 'S')
    doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(...RED)
    doc.text(CLASSIFIED_TITLE, W / 2, 5.6, { align: 'center' })
    doc.setFont('helvetica', 'normal'); doc.setFontSize(6.2)
    doc.text(lines, W / 2, 8.6, { align: 'center', lineHeightFactor: 1.15 })
  }
}

/** The same notice for HTML print sheets: a banner + a fixed (every page) watermark. */
export const CLASSIFIED_HTML_CSS = `
  .classified { border: 2px solid #b91c1c; color: #b91c1c; border-radius: 8px; padding: 6px 10px; margin: 0 0 12px; text-align: center; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
  .classified b { display: block; font-size: 13px; letter-spacing: .12em; }
  .classified span { display: block; font-size: 10.5px; margin-top: 1px; }
  .classified-mark { position: fixed; top: 45%; left: 0; right: 0; text-align: center; transform: rotate(-35deg); font: 800 64px system-ui, sans-serif; color: rgba(185, 28, 28, 0.07); pointer-events: none; z-index: 9999; white-space: nowrap; }
`
export const CLASSIFIED_HTML = `<div class="classified"><b>${CLASSIFIED_TITLE}</b><span>${CLASSIFIED_NOTE}</span></div><div class="classified-mark" aria-hidden="true">GRADE A CLASSIFIED</div>`

// Excel print header + footer (every printed page of every sheet). Excel caps each
// at 255 characters, so the notice is split: title + first sentence on top, the
// second sentence at the foot.
export const CLASSIFIED_XLSX_HEADER = `&C&"Arial,Bold"&10&KB91C1C${CLASSIFIED_TITLE}&"Arial,Regular"&7
${CLASSIFIED_NOTE_1}`
export const CLASSIFIED_XLSX_FOOTER = `&C&"Arial,Regular"&7&KB91C1C${CLASSIFIED_NOTE_2}`

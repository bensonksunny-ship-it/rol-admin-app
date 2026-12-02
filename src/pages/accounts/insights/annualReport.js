// Finance → Insights: the Annual Financial Report as plain lines (shared by the
// on-screen cards in AnnualReportCards.jsx and the printed / PDF sheet).
import { CLASSIFIED_HTML, CLASSIFIED_HTML_CSS } from '../../../utils/financeClassified'

export const CHURCH_HEADER = 'River of Life Christian Church, Bangalore'

const inr = (n) => `₹${Math.round(Math.abs(Number(n) || 0)).toLocaleString('en-IN')}`
const signedInr = (n) => `${n < 0 ? '−' : ''}${inr(n)}`
const pctTxt = (x) => (x == null ? '' : ` (${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(1)}%)`)
const qTxt = (q) => (q ? `${q.label} (${q.span}${q.partial ? ', so far' : ''}) · ${signedInr(q.net === undefined ? 0 : q.net)}` : '—')
const changeTxt = (c, unit = '') => {
  if (!c) return '—'
  if (Math.round(c.diff) === 0) return `No change${unit}`
  return `${c.diff > 0 ? 'Increased' : 'Decreased'} by ${inr(c.diff)}${unit}${pctTxt(c.pct)}`
}

/** The three report parts as plain lines (used on screen and in the PDF). */
export function reportLines(r, closing) {
  const y = r.year
  const closingValue = closing?.error ? 'Could not work out' : closing == null ? 'Working out…' : signedInr(closing.value)
  const closingNote = closing?.value == null ? ''
    : `${closing.value >= 0 ? 'In surplus' : 'In deficit'}${r.isPartYear ? ' · as of today' : ` · 31 Dec ${y}`} · same as the Tally tab's opening balance for Jan ${y + 1}`
  const q = (quarter, field) => (quarter ? `${quarter.label} (${quarter.span}${quarter.partial ? ', so far' : ''}) · ${inr(quarter[field])}` : '—')

  const findings = [
    { label: `Closing finance balance${r.isPartYear ? ' (so far)' : ''}`, value: closingValue, note: closingNote },
    { label: 'Highest income quarter', value: q(r.highestIncome, 'income') },
    { label: 'Lowest income quarter', value: q(r.lowestIncome, 'income') },
    { label: 'Highest expense quarter', value: q(r.highestExpense, 'expense') },
    { label: 'Lowest expense quarter', value: q(r.lowestExpense, 'expense') },
    r.deficitQuarter
      ? { label: 'Highest debt / deficit quarter', value: qTxt(r.deficitQuarter), note: 'Expense exceeded income by this much' }
      : { label: 'Highest debt / deficit quarter', value: 'None — no quarter spent more than it received', note: r.lowestSurplusQuarter ? `Smallest surplus: ${qTxt(r.lowestSurplusQuarter)}` : '' },
    r.surplusQuarter
      ? { label: 'Highest savings / surplus quarter', value: qTxt(r.surplusQuarter) }
      : { label: 'Highest savings / surplus quarter', value: 'None — every quarter ran a deficit' },
    { label: `Total annual budget / target ${y}`, value: r.totalBudget ? inr(r.totalBudget) : 'No budget entered', note: r.totalBudget ? 'From Finance → Budget (undated items count every year)' : '' },
  ]

  const c = r.compare
  const per = c.source === 'full' ? '12 months'
    : c.source === 'completed' ? `${r.avgMonths} completed month${r.avgMonths > 1 ? 's' : ''} (${c.label})`
    : `${r.avgMonths} months so far (no month marked completed yet)`
  const analysis = [
    { label: `Total expense ${y}`, value: inr(r.analysis.totalExpense) },
    { label: 'Average expense per month', value: `${inr(r.analysis.avgExpense)} / month`, note: `Average over ${per}` },
    { label: `Total income ${y}`, value: inr(r.analysis.totalIncome) },
    { label: 'Average income per month', value: `${inr(r.analysis.avgIncome)} / month`, note: `Average over ${per}` },
  ]

  const s = r.yoy.incomeShare
  const yoy = r.yoy.hasPrev ? [
    { label: 'Annual expense', value: changeTxt(r.yoy.expense), note: `Compared over ${r.basisLabel}` },
    { label: 'Annual income', value: changeTxt(r.yoy.income), note: `Compared over ${r.basisLabel}` },
    { label: 'Monthly average expense', value: changeTxt(r.yoy.avgExpense, ' / month'), note: `Average over ${c.label} of both years` },
    { label: 'Monthly average income', value: changeTxt(r.yoy.avgIncome, ' / month'), note: `Average over ${c.label} of both years` },
    { label: `Income proportion ${y - 1} – ${y}`, value: s ? `${(s.prev * 100).toFixed(1)}% – ${(s.now * 100).toFixed(1)}%` : '—', note: `Share of the two years' combined income over ${c.label}` },
  ] : []

  return { findings, analysis, yoy }
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

/** Opens the report on a clean A4 sheet and the browser's print dialog (Save as PDF). */
export function printAnnualReport(report, closing) {
  const { findings, analysis, yoy } = reportLines(report, closing)
  const y = report.year
  const row = (label, value, note, n) => `
    <tr>${n != null ? `<td class="n">${n}.</td>` : ''}<td class="l">${esc(label)}${note ? `<div class="note">${esc(note)}</div>` : ''}</td><td class="v">${esc(value)}</td></tr>`
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Annual Financial Report ${y} - ${esc(CHURCH_HEADER)}</title>
<style>
  @page { size: A4; margin: 16mm 14mm; }${CLASSIFIED_HTML_CSS}
  * { box-sizing: border-box; }
  body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; color: #191919; margin: 0; }
  header { display: flex; align-items: center; gap: 14px; border-bottom: 3px solid #005044; padding-bottom: 10px; margin-bottom: 14px; }
  header img { width: 52px; height: 52px; border-radius: 12px; }
  h1 { font-size: 20px; margin: 0; letter-spacing: .02em; }
  .sub { font-size: 13px; color: #555; margin-top: 2px; }
  h2 { font-size: 14px; margin: 18px 0 6px; padding: 6px 10px; background: #e8f3f1; color: #005044; border-radius: 6px; text-transform: uppercase; letter-spacing: .06em; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  td { padding: 7px 8px; border-bottom: 1px solid #e5e5e5; vertical-align: top; }
  td.n { width: 28px; color: #777; font-weight: 700; }
  td.l { color: #333; }
  td.v { text-align: right; font-weight: 700; white-space: nowrap; }
  .note { font-size: 11px; color: #888; font-weight: 400; margin-top: 2px; }
  footer { margin-top: 22px; font-size: 10px; color: #999; text-align: center; }
  section { break-inside: avoid; }
</style></head><body>
${CLASSIFIED_HTML}
<header>
  <img src="${location.origin}/icons/pwa-192.png" alt="" onerror="this.style.display='none'" />
  <div><h1>${esc(CHURCH_HEADER.toUpperCase())}</h1>
  <div class="sub">Annual Financial Report ${y}${report.isPartYear ? ` · year to date (Jan–${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][report.activeMonths - 1]})` : ''}</div></div>
</header>
<section><h2>Findings</h2><table>${findings.map((f, i) => row(f.label, f.value, f.note, i + 1)).join('')}</table></section>
<section><h2>Analysis table</h2><table>${analysis.map((a) => row(a.label, a.value, a.note)).join('')}</table></section>
<section><h2>${y - 1} – ${y} comparison</h2>${yoy.length ? `<table>${yoy.map((c, i) => row(c.label, c.value, c.note, i + 1)).join('')}</table>` : `<p style="font-size:13px;color:#777">No entries for ${y - 1} to compare with.</p>`}</section>
<footer>Generated from the ROL Admin finance records on ${new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'long', year: 'numeric' })}.</footer>
<script>window.onload = function () { setTimeout(function () { window.print() }, 250) }</script>
</body></html>`
  const w = window.open('', '_blank')
  if (!w) { alert('Please allow pop-ups for this site to print the report.'); return }
  w.document.open()
  w.document.write(html)
  w.document.close()
}

/**
 * Prints the whole Insights page (report, findings, charts, tables) without the
 * app's menus: the page is copied — with the app's own stylesheets, so it looks the
 * same — into a clean window under the church header, and that window prints.
 * Charts are SVG, so they copy as they are. Controls marked `data-print-hide`
 * (year buttons, print buttons) are left out; "Show as table" sections print open.
 * The page is shrunk to fit A4 width when it is wider.
 */
export function printInsightsPage(root, year, title = 'Financial Insights') {
  if (!root) return
  const width = Math.ceil(root.getBoundingClientRect().width) || 1000
  const clone = root.cloneNode(true)
  clone.querySelectorAll('[data-print-hide]').forEach((el) => el.remove())
  clone.querySelectorAll('details').forEach((el) => el.setAttribute('open', ''))
  const styles = [...document.querySelectorAll('link[rel="stylesheet"], style')].map((el) => el.outerHTML).join('\n')
  const a4 = 718 // A4 width minus 12mm margins, in CSS px
  const zoom = width > a4 ? (a4 / width).toFixed(3) : 1
  const html = `<!doctype html><html><head><meta charset="utf-8"><base href="${location.origin}/">
<title>${esc(title)} ${year} - ${esc(CHURCH_HEADER)}</title>
${styles}
<style>
  @page { size: A4; margin: 12mm; }${CLASSIFIED_HTML_CSS}
  html, body { background: #fff !important; margin: 0; }
  body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  /* The app's stylesheet (copied above) has print rules for the PCS face sheet
     (index.css @media print): they hide everything else, clip #root and zero the
     page margins — which cut this printout down to one page. Undo them here. */
  @media print {
    @page { size: A4; margin: 12mm; }
    html, body { height: auto !important; min-height: 0 !important; overflow: visible !important; }
    body * { visibility: visible !important; }
    .print-root, .print-root * { overflow: visible !important; }
  }
  .print-root { width: ${width}px; zoom: ${zoom}; }
  .print-root section, .print-root .recharts-wrapper { break-inside: avoid; }
  .print-head { display: flex; align-items: center; gap: 12px; border-bottom: 3px solid #005044; padding-bottom: 8px; margin-bottom: 14px; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
  .print-head img { width: 44px; height: 44px; border-radius: 10px; }
  .print-head h1 { font-size: 18px; margin: 0; color: #191919; letter-spacing: .02em; }
  .print-head p { font-size: 12px; margin: 2px 0 0; color: #555; }
</style></head><body>
${CLASSIFIED_HTML}
<div class="print-root">
  <div class="print-head">
    <img src="${location.origin}/icons/pwa-192.png" alt="" onerror="this.style.display='none'" />
    <div><h1>${esc(CHURCH_HEADER.toUpperCase())}</h1><p>${esc(title)} ${year} · printed ${new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'long', year: 'numeric' })}</p></div>
  </div>
  ${clone.outerHTML}
</div>
<script>window.onload = function () { setTimeout(function () { window.print() }, 400) }</script>
</body></html>`
  const w = window.open('', '_blank')
  if (!w) { alert('Please allow pop-ups for this site to print the page.'); return }
  w.document.open()
  w.document.write(html)
  w.document.close()
}

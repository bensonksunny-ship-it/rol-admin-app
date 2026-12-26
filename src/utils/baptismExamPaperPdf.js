// One exam paper as a single A4 sheet (Baptism Confirmation (Exam)): the same HTML is the
// staff preview, the staff print window and the downloaded PDF, so all three match. The
// applicant downloads their own copy once Caring releases the result; it holds only
// their own set. Shows names and the batch code only, never an internal id.
import { BAPTISM_CHURCH_NAME } from '../constants/baptismForm'
import { BAPTISM_EXAM_PASS_PERCENT, examPassCount } from '../constants/baptismExam'
import { formatShortDate } from './date'

const LETTERS = 'ABCDE'
const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
/** A stored answer as an option index, or null when it was not answered. */
const pickOf = (q, v) => (v === null || v === undefined || v === '' || q.options?.[Number(v)] == null ? null : Number(v))

// Runs inside the sheet: starts at 10pt and steps the question type down until both columns fit;
// as a last resort scales them. Always exactly one A4 page. The header is the focus, questions stay plain.
const FIT_SCRIPT = `(function(){
  var cols=[].slice.call(document.querySelectorAll('.col')),box=document.querySelector('.cols');
  function over(){return cols.some(function(c){return c.scrollHeight>c.clientHeight+1})}
  for(var s=10;s>=7&&(box.style.fontSize=s+'pt',over());s-=0.25);
  if(over()){
    var k=Math.min.apply(null,cols.map(function(c){return c.clientHeight/c.scrollHeight}));
    cols.forEach(function(c){var i=c.firstElementChild;i.style.transformOrigin='top left';i.style.transform='scale('+k+')'});
  }
})()`

/**
 * The sheet as a full HTML document, 210 × 297 mm on screen.
 * paper = { name, cellName?, batch?, questions: [{ id, text, options }], answers: { id: index },
 *           answerKey: { id: index } | null, score, total, passCount, passed, submittedAt }
 */
export function baptismExamPaperHtml(paper, { autoPrint = false } = {}) {
  const { questions, answerKey } = paper
  const scored = Number.isFinite(paper.score)
  const passCount = Number.isFinite(paper.passCount) ? paper.passCount : examPassCount(paper.total)
  const meta = [
    ['Candidate', esc(paper.name) || '—', 'wide'],
    paper.cellName && ['Cell Group', esc(paper.cellName)],
    paper.batch && ['Batch', esc(paper.batch)],
    ['Exam Date', formatShortDate(paper.submittedAt) || '—'],
    ['Score', scored ? `${paper.score}/${paper.total} · ${paper.passed ? 'Pass' : 'Not passed'}` : 'Not available yet', scored ? (paper.passed ? 'pass' : 'fail') : ''],
  ].filter(Boolean)

  const item = (q, i) => {
    const mine = pickOf(q, paper.answers?.[q.id])
    const correct = answerKey ? pickOf(q, answerKey[q.id]) : null
    const right = !!answerKey && mine !== null && mine === correct
    const opt = (n) => `${LETTERS[n]}. ${esc(q.options[n])}`
    const state = !answerKey ? '' : right ? 'ok' : 'no'
    return `<li class="q"><span class="n">${i + 1}</span><div class="b"><p class="t">${esc(q.text)}</p>
      <p class="a ${state}">${state ? `<span class="m">${right ? '✓' : '✗'}</span>` : ''}<span>${mine === null ? 'Not answered' : opt(mine)}</span></p>${
      state === 'no' && correct !== null ? `<p class="a key"><span class="m">✓</span><span>Correct: ${opt(correct)}</span></p>` : ''}</div></li>`
  }
  const half = Math.ceil(questions.length / 2)
  const column = (from, to) => `<div class="col"><ol>${questions.slice(from, to).map((q, i) => item(q, from + i)).join('')}</ol></div>`

  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Baptism Exam — ${esc(paper.name)}</title>
<style>
  @page { size: A4 portrait; margin: 10mm; }
  * { box-sizing: border-box; margin: 0; padding: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
  body { background: #fff; color: #0f172a; font-family: 'Segoe UI', Roboto, Arial, sans-serif; }
  .sheet { width: 210mm; height: 297mm; padding: 10mm 10mm 11mm; display: flex; flex-direction: column; overflow: hidden; background: #fff; }
  .head { border: 2px solid #166534; border-radius: 10px; overflow: hidden; background: #f0fdf4; flex-shrink: 0; }
  .title { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 24px 24px 22px; background: #166534; border-bottom: 5px solid #f59e0b; }
  .church { font-size: 11pt; font-weight: 700; color: #fde68a; margin-bottom: 4px; }
  h1 { font-size: 25pt; line-height: 1.15; font-weight: 800; color: #fff; }
  .badge { flex-shrink: 0; padding: 8px 22px; border-radius: 8px; font-size: 15pt; line-height: 1.3; font-weight: 800; color: #166534; background: #fff; }
  .badge.fail { color: #b91c1c; }
  .meta { display: flex; }
  .meta div { flex: 1 1 0; min-width: 0; padding: 14px 8px 15px 14px; border-left: 1px solid #bbf7d0; }
  .meta div:first-child { border-left: 0; padding-left: 24px; } .meta .wide { flex-grow: 1.5; }
  .meta dt { font-size: 8.5pt; color: #b45309; font-weight: 600; margin-bottom: 2px; } .meta dd { font-size: 11.5pt; line-height: 1.25; font-weight: 700; color: #1e3a5f; overflow-wrap: anywhere; }
  .meta .pass dd { color: #15803d; } .meta .fail dd { color: #b91c1c; }
  .cols { flex: 1; min-height: 0; display: flex; gap: 7mm; margin-top: 4mm; font-size: 10pt; line-height: 1.3; }
  .col { flex: 1 1 0; min-width: 0; height: 100%; overflow: hidden; }
  ol { list-style: none; min-height: 100%; display: flex; flex-direction: column; }
  .q { flex: 1 0 auto; display: flex; align-items: center; gap: 6px; padding: 3px 2px; border-bottom: 1px solid #e2e8f0; break-inside: avoid; page-break-inside: avoid; }
  .q:last-child { border-bottom: 0; }
  .n { flex-shrink: 0; align-self: center; width: 1.7em; text-align: right; font-weight: 700; color: #64748b; }
  .b { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .t { color: #334155; }
  .a { display: flex; gap: 5px; margin-top: 1px; color: #334155; }
  .m { flex-shrink: 0; font-weight: 800; }
  .ok, .key { color: #15803d; } .no { color: #b91c1c; }
  .foot { flex-shrink: 0; margin-top: 2mm; font-size: 7.5pt; color: #475569; display: flex; justify-content: space-between; }
  @media print { .sheet { width: 190mm; height: 276mm; padding: 0; } }
</style></head><body><div class="sheet">
  <header class="head">
    <div class="title"><div><p class="church">${esc(BAPTISM_CHURCH_NAME)}</p><h1>Baptism Confirmation Exam</h1></div>
      ${scored ? `<span class="badge ${paper.passed ? '' : 'fail'}">${paper.passed ? 'Pass' : 'Not passed'}</span>` : ''}</div>
    <dl class="meta">${meta.map(([label, value, cls]) => `<div class="${cls || ''}"><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>
  </header>
  <main class="cols">${column(0, half)}${column(half)}</main>
  <footer class="foot"><span>Pass mark: ${passCount} of ${paper.total} (${BAPTISM_EXAM_PASS_PERCENT}%)</span><span>${answerKey ? '✓ Correct answer' : ''}</span></footer>
</div><script>${FIT_SCRIPT}${autoPrint ? ';window.onload=function(){window.print()}' : ''}</script></body></html>`
}

/**
 * Staff Print (Baptism Documentation). Needs no on-demand library, so it also works in a
 * tab opened before an app update. Returns false when the window was blocked.
 */
export function openBaptismExamPaperPrint(paper) {
  const html = baptismExamPaperHtml(paper, { autoPrint: true })
  const win = window.open('', '_blank', 'width=900,height=900')
  if (!win) return false
  win.document.write(html)
  win.document.close()
  return true
}

/** Download PDF: the sheet drawn off-screen onto exactly one A4 page. */
export async function downloadBaptismExamPaper(paper) {
  const [{ default: html2canvas }, { jsPDF }] = await Promise.all([import('html2canvas'), import('jspdf')])
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  Object.assign(frame.style, { position: 'fixed', left: '-10000px', top: '0', width: '794px', height: '1123px', border: '0' })
  document.body.appendChild(frame)
  try {
    const d = frame.contentDocument
    d.open(); d.write(baptismExamPaperHtml(paper)); d.close()
    await new Promise((r) => setTimeout(r, 50))
    const canvas = await html2canvas(d.querySelector('.sheet'), { scale: 3, backgroundColor: '#ffffff', windowWidth: 794, windowHeight: 1123 })
    const pdf = new jsPDF({ unit: 'mm', format: 'a4' })
    pdf.addImage(canvas.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, 210, 297)
    const safe = String(paper.name || 'Applicant').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-') || 'Applicant'
    pdf.save(`Baptism-Exam-${safe}.pdf`)
  } finally {
    frame.remove()
  }
}

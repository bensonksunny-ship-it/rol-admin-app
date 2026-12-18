// Application Questions → Baptism Confirmation Exam → Download (PDF): one question set
// as a printable staff copy WITH the correct answers marked (Dec 2026, user's call).
// Opens a print window; the browser's "Save as PDF" makes the file. Staff only: it
// carries the answer key, so never link it from an applicant page.
import { BAPTISM_CHURCH_NAME } from '../constants/baptismForm'
import { examSetLabel, examPassCount, EXAM_DURATION_MINUTES, BAPTISM_EXAM_PASS_PERCENT } from '../constants/baptismExam'

const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const LETTERS = 'ABCDE'

/** Returns false when the browser blocked the print window. */
export function openBaptismExamSetPrint(setKey, set, { unsavedChanges = false } = {}) {
  const questions = (set?.questions || []).filter((q) => String(q.text || '').trim())
  const total = questions.length
  const date = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
  const label = examSetLabel(setKey)

  const items = questions.map((q, i) => {
    const opts = q.options.map((o, oi) => {
      const right = oi === q.answer
      return `<li class="${right ? 'ok' : ''}"><span class="l">${LETTERS[oi]}</span><span class="t">${esc(o.trim())}</span>${right ? '<span class="tick">✓ Correct</span>' : ''}</li>`
    }).join('')
    const missing = Number.isInteger(q.answer) ? '' : '<p class="warn">No correct answer marked yet</p>'
    return `<li class="q"><p class="qt"><b>${i + 1}.</b> ${esc(q.text.trim())}</p><ul>${opts}</ul>${missing}</li>`
  }).join('')

  const key = questions.map((q, i) => `<span><b>${i + 1}</b> ${Number.isInteger(q.answer) ? LETTERS[q.answer] : '–'}</span>`).join('')

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Baptism Exam ${esc(label)} – Answer Key</title>
<style>
  @page { size: A4; margin: 14mm; }
  * { box-sizing: border-box; }
  body { font-family: 'Segoe UI', Arial, sans-serif; color: #0f172a; margin: 0; font-size: 12.5px; }
  .head { border-bottom: 3px solid #1e3a5f; padding-bottom: 8px; margin-bottom: 12px; }
  .church { font-size: 10px; font-weight: 800; letter-spacing: .12em; color: #1e3a5f; margin: 0; }
  h1 { font-size: 20px; margin: 4px 0 2px; }
  .meta { color: #475569; margin: 0; }
  .badge { display: inline-block; margin-top: 6px; padding: 2px 8px; border: 1.5px solid #b91c1c; color: #b91c1c; border-radius: 6px; font-weight: 800; font-size: 10px; letter-spacing: .08em; }
  .note { color: #92400e; background: #fffbeb; border: 1px solid #fcd34d; border-radius: 6px; padding: 6px 8px; margin: 0 0 10px; }
  ol.qs { list-style: none; padding: 0; margin: 0; }
  .q { break-inside: avoid; border: 1px solid #e2e8f0; border-radius: 8px; padding: 9px 11px; margin-bottom: 8px; }
  .qt { margin: 0 0 6px; font-weight: 600; }
  ul { list-style: none; padding: 0; margin: 0; }
  ul li { display: flex; gap: 8px; align-items: flex-start; padding: 3px 6px; border-radius: 5px; }
  ul li.ok { background: #ecfdf5; font-weight: 700; color: #065f46; }
  .l { width: 16px; flex-shrink: 0; font-weight: 700; }
  .t { flex: 1; }
  .tick { flex-shrink: 0; font-size: 10.5px; }
  .warn { color: #b91c1c; margin: 4px 0 0; font-size: 11px; }
  .key { break-inside: avoid; margin-top: 14px; border-top: 2px solid #1e3a5f; padding-top: 8px; }
  .key h2 { font-size: 13px; margin: 0 0 6px; }
  .grid { display: grid; grid-template-columns: repeat(10, 1fr); gap: 4px; }
  .grid span { border: 1px solid #cbd5e1; border-radius: 4px; text-align: center; padding: 3px 0; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
</style></head><body>
  <div class="head">
    <p class="church">${esc(BAPTISM_CHURCH_NAME)}</p>
    <h1>Baptism Confirmation (Exam) — ${esc(label)}</h1>
    <p class="meta">${total} question${total === 1 ? '' : 's'} · 1 mark each · Pass mark ${examPassCount(total)} / ${total} (${BAPTISM_EXAM_PASS_PERCENT}%) · ${EXAM_DURATION_MINUTES} minutes · Printed ${esc(date)}</p>
    <span class="badge">ANSWER KEY — STAFF ONLY</span>
  </div>
  ${unsavedChanges ? '<p class="note">This is the last saved version of the set. Unsaved changes on screen are not included.</p>' : ''}
  ${total ? `<ol class="qs">${items}</ol><div class="key"><h2>Answer key</h2><div class="grid">${key}</div></div>` : '<p>No questions written in this set yet.</p>'}
  <script>window.onload=function(){window.print()}</script>
</body></html>`

  const win = window.open('', '_blank', 'width=900,height=900')
  if (!win) return false
  win.document.write(html)
  win.document.close()
  return true
}

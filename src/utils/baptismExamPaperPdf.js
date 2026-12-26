// The applicant's own exam paper as a PDF (Baptism Confirmation (Exam), after Caring
// releases the result): score, then every question with their answer and the correct
// one. Downloaded from their application link, so it holds only their own set.
import { BAPTISM_CHURCH_NAME } from '../constants/baptismForm'
import { BAPTISM_EXAM_PASS_PERCENT } from '../constants/baptismExam'

const LETTERS = 'ABCDE'
const NAVY = [30, 58, 95]
const optionText = (q, i) => (Number.isInteger(i) && i >= 0 && q.options[i] != null ? `${LETTERS[i]}. ${q.options[i]}` : 'Not answered')

/**
 * paper = { name, questions: [{ id, text, options }], answers: { id: index },
 *           answerKey: { id: index } | null, score, total, passCount, passed, submittedAt }
 */
export async function downloadBaptismExamPaper(paper, { onePage = false, print = false } = {}) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const W = doc.internal.pageSize.getWidth()
  const M = 14

  doc.setFillColor(...NAVY)
  doc.rect(0, 0, W, 30, 'F')
  doc.setTextColor(191, 219, 254)
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8)
  doc.text(BAPTISM_CHURCH_NAME.toUpperCase(), M, 10)
  doc.setTextColor(255, 255, 255); doc.setFontSize(16)
  doc.text('Baptism Confirmation (Exam)', M, 18)
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10)
  doc.text(paper.name || '', M, 25)

  const pct = paper.total ? Math.round((paper.score / paper.total) * 100) : 0
  const when = paper.submittedAt ? new Date(paper.submittedAt) : null
  doc.setTextColor(15, 23, 42)
  doc.setFont('helvetica', 'bold'); doc.setFontSize(22)
  const scored = Number.isFinite(paper.score)
  doc.text(scored ? `${paper.score} / ${paper.total}` : 'Answer sheet', M, 44)
  doc.setFontSize(11)
  doc.setTextColor(...(!scored ? [71, 85, 105] : paper.passed ? [4, 120, 87] : [185, 28, 28]))
  doc.text(scored ? `${pct}%  ·  ${paper.passed ? 'PASSED' : 'NOT PASSED'}` : 'Score not available', M, 51)
  doc.setTextColor(71, 85, 105); doc.setFont('helvetica', 'normal'); doc.setFontSize(9)
  doc.text(`Pass mark ${paper.passCount} of ${paper.total} (${BAPTISM_EXAM_PASS_PERCENT}%)${when && !Number.isNaN(when.getTime()) ? `  ·  Submitted ${when.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}` : ''}`, M, 57)

  const keyed = !!paper.answerKey
  autoTable(doc, {
    startY: 63,
    margin: { left: M, right: M },
    head: [keyed ? ['#', 'Question', paper.answerLabel || 'Your answer', 'Correct answer', ''] : ['#', 'Question', paper.answerLabel || 'Your answer']],
    body: paper.questions.map((q, i) => {
      const mine = paper.answers?.[q.id]
      const right = keyed && Number(mine) === Number(paper.answerKey[q.id])
      return keyed
        ? [i + 1, q.text, optionText(q, mine), optionText(q, paper.answerKey[q.id]), right ? 'Correct' : 'Wrong']
        : [i + 1, q.text, optionText(q, mine)]
    }),
    // onePage (staff Download): smaller type so all 20 questions fit one A4 sheet.
    styles: { fontSize: onePage ? 7 : 8.5, cellPadding: onePage ? 1.2 : 2, valign: 'top', overflow: 'linebreak' },
    headStyles: { fillColor: NAVY, textColor: 255, fontStyle: 'bold' },
    columnStyles: keyed
      ? { 0: { cellWidth: 8 }, 1: { cellWidth: 70 }, 4: { cellWidth: 16, fontStyle: 'bold' } }
      : { 0: { cellWidth: 8 }, 1: { cellWidth: 95 } },
    didParseCell: (d) => {
      if (keyed && d.section === 'body' && d.column.index === 4) {
        d.cell.styles.textColor = d.cell.raw === 'Correct' ? [4, 120, 87] : [185, 28, 28]
      }
    },
  })

  const safe = String(paper.name || 'Applicant').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-') || 'Applicant'
  // print: the print dialog on a computer; phones can't print a hidden PDF, so they get the file.
  if (print && !window.matchMedia?.('(pointer: coarse)').matches) {
    const url = URL.createObjectURL(doc.output('blob'))
    const frame = document.createElement('iframe')
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'
    frame.src = url
    frame.onload = () => {
      try { frame.contentWindow.focus(); frame.contentWindow.print() } catch { window.open(url, '_blank') }
      setTimeout(() => { frame.remove(); URL.revokeObjectURL(url) }, 60000)
    }
    document.body.appendChild(frame)
    return
  }
  doc.save(`Baptism-Exam-${safe}.pdf`)
}

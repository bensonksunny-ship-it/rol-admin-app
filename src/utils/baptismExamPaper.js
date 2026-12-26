import { subscribeBaptismExamKey } from '../services/firestore'
import { gradeExam } from '../constants/baptismExam'
import { baptismFieldValue } from '../constants/baptismForm'
import { baptismRoll } from './baptismRoll'

/** The latest submitted exam paper: { last, questions, answers } or null. */
export function lastExamPaper(app) {
  const attempts = app?.exam?.attempts || []
  const last = attempts[attempts.length - 1]
  if (!last) return null
  const questions = last.questions || (app.examSet?.key === last.setKey ? app.examSet?.questions : null) || []
  return questions.length ? { last, questions, answers: last.answers || {} } : null
}

/** One read of the staff-only answer key (null when there is none / not allowed). */
const readExamKey = (appId) => new Promise((resolve) => {
  let unsub = null; let done = false
  const finish = (k) => { if (done) return; done = true; resolve(k); if (unsub) unsub() }
  unsub = subscribeBaptismExamKey(appId, finish, () => finish(null))
  if (done) unsub()
})

/** Header details of the exam sheet: cell group and baptism batch code ('' when unknown). */
export const examPaperDetails = (app) => ({
  cellName: String(app?.cellLeaderRequest?.cellName || (app && baptismFieldValue(app, 'cellName')) || '').trim(),
  batch: app ? baptismRoll(app).batch || '' : '',
})

/** The latest paper as baptismExamPaperPdf.js wants it (staff copy), or null. */
export function buildExamPaper(app, name, keyAnswers = null) {
  const paper = lastExamPaper(app)
  if (!paper) return null
  const { last, questions, answers } = paper
  const answerKey = last.answerKey || keyAnswers
  const r = Number.isFinite(last.score) ? last : answerKey ? gradeExam(answers, answerKey) : null
  return {
    name, ...examPaperDetails(app), questions, answers, answerKey,
    score: r ? r.score : null, total: r ? r.total : questions.length, passCount: r?.passCount,
    passed: !!r?.passed, submittedAt: last.at,
  }
}

/** Same, reading the staff-only answer key first when the paper doesn't carry it. */
export async function examPaperPdfData(app, name) {
  const last = lastExamPaper(app)?.last
  if (!last) return null
  const key = last.answerKey ? null : await readExamKey(app.id)
  return buildExamPaper(app, name, key?.answers && key.setKey === last.setKey ? key.answers : null)
}

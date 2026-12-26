import { subscribeBaptismExamKey } from '../services/firestore'
import { gradeExam } from '../constants/baptismExam'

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

/** Everything downloadBaptismExamPaper needs for the latest paper (staff copy), or null. */
export async function examPaperPdfData(app, name) {
  const paper = lastExamPaper(app)
  if (!paper) return null
  const { last, questions, answers } = paper
  const key = last.answerKey ? null : await readExamKey(app.id)
  const answerKey = last.answerKey || (key?.answers && key.setKey === last.setKey ? key.answers : null)
  const r = Number.isFinite(last.score) ? last : answerKey ? gradeExam(answers, answerKey) : null
  return {
    name, questions, answers, answerKey, answerLabel: 'Answer given',
    score: r ? r.score : null, total: r ? r.total : questions.length, passCount: r?.passCount ?? '—',
    passed: !!r?.passed, submittedAt: last.at,
  }
}

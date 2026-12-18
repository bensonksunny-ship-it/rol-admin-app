// Baptism Confirmation (Exam) — Baptism Application, Stage 5. The applicant takes it
// on /baptism-exam?token=… after the Baptism Class.
//
// THREE QUESTION SETS (Dec 2026, user's call), 20 MCQs each, 1 mark per question.
// Written in Application Questions → Baptism Exam and stored in
// baptism_exam_bank/sets (staff only). Sending an exam link binds one complete set to
// the applicant (assignBaptismExamSet in services/firestore.js):
//   • baptism_applications/{token}.examSet — the questions WITHOUT the answers, because
//     the applicant's browser can read that doc;
//   • baptism_exam_keys/{token} — the answer key, staff only.
// Never put a correct answer, or a score that isn't released yet, on the application.

export const BAPTISM_EXAM_PASS_PERCENT = 70
export const EXAM_SET_KEYS = ['A', 'B', 'C']
export const examSetLabel = (key) => (EXAM_SET_KEYS.includes(key) ? `Set ${EXAM_SET_KEYS.indexOf(key) + 1}` : '')
export const EXAM_QUESTIONS_PER_SET = 20 // = total marks
export const EXAM_MIN_OPTIONS = 2
export const EXAM_MAX_OPTIONS = 5
export const examPassCount = (total) => Math.ceil((BAPTISM_EXAM_PASS_PERCENT / 100) * total)
// Dec 2026, user's call: 20 minutes from when the questions first appear; at 0:00 the
// paper submits itself with whatever is selected.
export const EXAM_DURATION_MINUTES = 20

/**
 * Every question in `answers`, unanswered ones as -1 (never matches an option, so no
 * mark). firestore.rules (isExamSubmission) wants one answer per question, and a
 * timed-out or "Submit anyway" paper can have gaps. Not null: Number(null) is 0.
 */
export const fillUnanswered = (questions, answers = {}) => Object.fromEntries(
  questions.map((q) => [q.id, Number.isInteger(answers[q.id]) ? answers[q.id] : -1]),
)

// The earlier single 10-question exam. Kept to score attempts made on it (they have no
// `setKey`) and as the starting point of Set 1 until that set is first saved.
export const LEGACY_EXAM_QUESTIONS = [
  {
    id: 'q1',
    text: 'What does water baptism publicly declare?',
    options: [
      'That I have joined a church committee',
      'My faith in Jesus Christ, and that I belong to Him',
      'That I will never face difficulties again',
      'That my family has decided for me',
    ],
    answer: 1,
  },
  {
    id: 'q2',
    text: 'Who should be baptised?',
    options: [
      'Anyone who attends church on Sunday',
      'Only people who have read the whole Bible',
      'A person who has repented and believed in Jesus as Lord and Saviour',
      'Only children of church members',
    ],
    answer: 2,
  },
  {
    id: 'q3',
    text: 'In whose name did Jesus command His disciples to baptise (Matthew 28:19)?',
    options: [
      'In the name of the church',
      'In the name of the Father, and of the Son, and of the Holy Spirit',
      'In the name of the pastor',
      'In the name of the apostles',
    ],
    answer: 1,
  },
  {
    id: 'q4',
    text: 'What does going down into the water and coming up out of it picture (Romans 6:4)?',
    options: [
      'Being washed of physical dirt',
      'Dying to the old life and rising to a new life with Christ',
      'Joining a new family name',
      'A ritual that has no meaning',
    ],
    answer: 1,
  },
  {
    id: 'q5',
    text: 'How are we saved?',
    options: [
      'By being baptised alone',
      'By doing more good works than bad',
      'By grace, through faith in Jesus Christ',
      'By attending church regularly',
    ],
    answer: 2,
  },
  {
    id: 'q6',
    text: 'According to Acts 2:38, what comes before baptism?',
    options: ['Repentance', 'Marriage', 'Becoming a church member', 'Paying tithe'],
    answer: 0,
  },
  {
    id: 'q7',
    text: 'How is baptism done at River of Life Christian Church?',
    options: [
      'Sprinkling water on the head',
      'By immersion — the whole body goes under the water',
      'Pouring oil on the forehead',
      'Signing a certificate only',
    ],
    answer: 1,
  },
  {
    id: 'q8',
    text: 'Whose decision should it be to take baptism?',
    options: [
      'My parents\' or spouse\'s decision',
      'The cell leader\'s decision',
      'My own free decision, without any compulsion',
      'Whoever brought me to church',
    ],
    answer: 2,
  },
  {
    id: 'q9',
    text: 'After baptism, how does a believer keep growing?',
    options: [
      'Nothing more is needed after baptism',
      'Through prayer, reading God\'s Word and fellowship with other believers',
      'By being baptised again every year',
      'Only by attending special events',
    ],
    answer: 1,
  },
  {
    id: 'q10',
    text: 'Who is the head of the Church?',
    options: ['The Senior Pastor', 'The church board', 'Jesus Christ', 'The oldest member'],
    answer: 2,
  },
]

/** Score of an attempt on the earlier 10-question exam. */
export function scoreLegacyExam(answers = {}) {
  const key = Object.fromEntries(LEGACY_EXAM_QUESTIONS.map((q) => [q.id, q.answer]))
  return gradeExam(answers, key)
}

/** Marks for answers ({ [questionId]: optionIndex }) against a key of the same shape. */
export function gradeExam(answers = {}, key = {}) {
  const ids = Object.keys(key || {})
  const total = ids.length
  const score = ids.filter((id) => answers?.[id] !== undefined && Number(answers[id]) === Number(key[id])).length
  const passCount = examPassCount(total)
  return { score, total, passCount, passed: total > 0 && score >= passCount }
}

// ── Question sets ────────────────────────────────────────────────────────────
// A question: { id, text, options: [string], answer: index | null }.
const blankQuestion = (i) => ({ id: `q${i + 1}`, text: '', options: ['', '', '', ''], answer: null })

/** A set always has exactly 20 questions: missing ones are blank, extra ones dropped. */
export function normalizeExamSet(set) {
  const list = Array.isArray(set?.questions) ? set.questions : []
  return {
    questions: Array.from({ length: EXAM_QUESTIONS_PER_SET }, (_, i) => {
      const q = list[i]
      const blank = blankQuestion(i)
      if (!q) return blank
      const options = (Array.isArray(q.options) ? q.options : []).slice(0, EXAM_MAX_OPTIONS).map((o) => String(o ?? ''))
      while (options.length < EXAM_MIN_OPTIONS) options.push('')
      const answer = Number.isInteger(q.answer) && q.answer >= 0 && q.answer < options.length ? q.answer : null
      return { id: blank.id, text: String(q.text || ''), options, answer }
    }),
  }
}

/** { A, B, C } from the stored doc; Set 1 starts with the earlier exam's questions. */
export const normalizeExamBank = (data) => Object.fromEntries(EXAM_SET_KEYS.map((k) => [
  k, normalizeExamSet(data?.[k] || (k === 'A' ? { questions: LEGACY_EXAM_QUESTIONS } : null)),
]))

/** What a question still needs ('' when it is ready). */
export function examQuestionProblem(q) {
  if (!q.text.trim()) return 'Add the question'
  const opts = q.options.map((o) => o.trim().toLowerCase())
  if (opts.some((o) => !o)) return 'Fill in or remove the empty options'
  if (new Set(opts).size !== opts.length) return 'Two options are the same'
  if (q.answer === null) return 'Mark the correct answer'
  return ''
}
export const examSetReadyCount = (set) => set.questions.filter((q) => !examQuestionProblem(q)).length
export const examSetComplete = (set) => examSetReadyCount(set) === EXAM_QUESTIONS_PER_SET

/**
 * Pick a set for one applicant: among the complete sets, the least used so far, with
 * ties broken at random. `exclude` (retakes) is avoided unless it is the only one.
 */
export function pickExamSet(readyKeys, usedKeys = [], exclude = '') {
  const others = readyKeys.filter((k) => k !== exclude)
  const pool = others.length ? others : readyKeys
  const uses = (k) => usedKeys.filter((u) => u === k).length
  const least = Math.min(...pool.map(uses))
  const tied = pool.filter((k) => uses(k) === least)
  return tied[Math.floor(Math.random() * tied.length)] || ''
}

/** What to tell staff when assigning, releasing or re-opening an exam fails. */
export const examErrorText = (e) => (e?.code === 'exam-sets-incomplete'
  ? 'No question set is complete yet. Finish one in Application Questions → Baptism Confirmation Exam, then send the link.'
  : e?.code === 'exam-key-missing' ? 'The answer key for this exam is missing, so it can’t be marked.'
  : e?.code === 'exam-not-pending' ? 'This result was already released.'
  : e?.code === 'permission-denied' ? "You don't have permission for this step."
  : 'Could not save. Please try again.')

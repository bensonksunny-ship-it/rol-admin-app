// Application Questions & Instructions — the review questions and instructions a
// Cell Leader / Deacon sees when reviewing a Baptism or Membership application.
// Editable on /settings/application-questions (saved to Firestore
// settings/application_review_templates); these defaults are the original wording
// and apply until a template is saved, and for any template never saved.
import { INTERVIEW_QUESTIONS, INTERVIEW_ANSWERS } from './membershipInterview'

// Answer types (user's call, Dec 2026): MCQ (pick one option — Yes / No by default),
// Paragraph (multi-line answer) or Short Answer (one line). An older 'yesno' tick
// question loads as an MCQ with Yes / No.
export const QUESTION_TYPES = [
  { value: 'choice', label: 'MCQ', hint: 'The reviewer picks one option' },
  { value: 'long', label: 'Paragraph', hint: 'The reviewer writes a few lines' },
  { value: 'short', label: 'Short Answer', hint: 'The reviewer writes one line' },
]
export const isTextQuestion = (q) => q?.type === 'long' || q?.type === 'short'
export const MAX_ANSWER_LENGTH = 2000
export const MCQ_DEFAULT_OPTIONS = ['Yes', 'No']
export const MIN_MCQ_OPTIONS = 2

export const TEMPLATE_KEYS = ['baptismCellLeader', 'membershipCellLeader', 'membershipDeacon']

export const TEMPLATE_META = {
  baptismCellLeader: {
    title: 'Baptism — Cell Leader Sign-Off',
    who: 'Cell Leader',
    blurb: 'Shown when a Cell Leader confirms a candidate is ready for baptism (Baptism Stage 2).',
  },
  membershipCellLeader: {
    title: 'Membership — Cell Leader Review',
    who: 'Cell Leader',
    blurb: "Shown on the Cell Leader's membership call checklist (Membership Stage 5).",
  },
  membershipDeacon: {
    title: 'Membership — Deacon Review',
    who: 'Deacon',
    blurb: "Part 1 of the Deacon's membership interview (Membership Stage 6).",
  },
}

const DEACON_OPTIONS = INTERVIEW_ANSWERS.map((a) => a.label) // 'Yes / Positive', 'Needs Guidance'

export const DEFAULT_TEMPLATES = {
  baptismCellLeader: {
    instructions: 'Confirm after a shared cell meeting with {name}.',
    questions: [
      { key: 'attendsCell', title: '', text: 'Attends our cell group regularly', hint: '', type: 'choice', required: true, options: [...MCQ_DEFAULT_OPTIONS] },
      { key: 'discussedAtCell', title: '', text: 'We talked about baptism together at our cell meeting', hint: '', type: 'choice', required: true, options: [...MCQ_DEFAULT_OPTIONS] },
      { key: 'understandsAndReady', title: '', text: 'Understands what baptism means and is ready to take it', hint: '', type: 'choice', required: true, options: [...MCQ_DEFAULT_OPTIONS] },
    ],
  },
  membershipCellLeader: {
    instructions: 'Call {name} and choose the answer that fits for each question.',
    questions: [
      { key: 'enjoyingCellGroup', title: '', text: 'Are you enjoying being part of our cell group?', hint: '', type: 'choice', required: true, options: [...MCQ_DEFAULT_OPTIONS] },
      { key: 'acceptedJesus', title: '', text: 'Have you accepted Jesus as your Lord and Saviour?', hint: '', type: 'choice', required: true, options: [...MCQ_DEFAULT_OPTIONS] },
      { key: 'desireToGrowAtROL', title: '', text: 'Would you like to continue growing with our River of Life church family?', hint: '', type: 'choice', required: true, options: [...MCQ_DEFAULT_OPTIONS] },
    ],
  },
  membershipDeacon: {
    instructions: 'Have a warm, friendly conversation with {name}. For each question choose the answer that fits best, and add a short note where it helps.',
    questions: INTERVIEW_QUESTIONS.map((q) => ({
      key: q.key, title: '', text: q.text, hint: '', type: 'choice', required: true, options: [...DEACON_OPTIONS],
    })),
  },
}

const str = (v) => String(v ?? '')

/** One question, cleaned: a known type; MCQ keeps ≥ 2 options, text types a placeholder / limit. */
export function normalizeQuestion(q, i = 0) {
  const saved = Array.isArray(q?.options) ? q.options.map(str) : []
  const type = q?.type === 'long' || q?.type === 'short' ? q.type : 'choice'
  const isText = type !== 'choice'
  const maxLength = Math.min(Math.max(parseInt(q?.maxLength, 10) || 0, 0), MAX_ANSWER_LENGTH)
  return {
    key: str(q?.key).trim() || `q${Date.now().toString(36)}${i}`,
    title: '', // short titles were removed from the builder (Nov 2026): the question text stands alone
    text: str(q?.text),
    hint: str(q?.hint),
    type,
    required: q?.required !== false,
    options: isText ? [] : (saved.filter((o) => o.trim()).length >= MIN_MCQ_OPTIONS ? saved : [...MCQ_DEFAULT_OPTIONS]),
    placeholder: isText ? str(q?.placeholder) : '',
    maxLength: isText ? maxLength : 0, // 0 = no limit
  }
}

/** A template from Firestore merged over its default (instructions + questions). */
export function normalizeTemplate(key, saved) {
  const base = DEFAULT_TEMPLATES[key]
  if (!saved || !Array.isArray(saved.questions)) return { instructions: base.instructions, questions: base.questions.map(normalizeQuestion) }
  return {
    instructions: typeof saved.instructions === 'string' ? saved.instructions : base.instructions,
    questions: saved.questions.map(normalizeQuestion),
  }
}

/** "{name}" in instructions → the applicant's first name. */
export const fillInstructions = (text, name) =>
  str(text).replace(/\{name\}/g, String(name || 'the applicant').trim().split(/\s+/)[0] || 'the applicant')

/** Whether a question has an answer (an option picked or text written; a legacy tick counts). */
export function isAnswered(q, value) {
  return value === true || str(value).trim() !== ''
}

/** A "Yes"-type answer: a legacy tick, or an option starting with "Yes". */
export const isYesAnswer = (value) => value === true || /^\s*yes\b/i.test(str(value))

/** Required questions still unanswered. */
export const missingRequired = (questions, answers) =>
  questions.filter((q) => q.required && !isAnswered(q, answers?.[q.key]))

/**
 * What a submitted form keeps alongside its answers, so the record still reads
 * right after the questions are edited later.
 */
export const questionSnapshot = (questions, answers) =>
  questions.map((q) => ({
    key: q.key, question: q.title ? `${q.title}: ${q.text}` : q.text, type: q.type,
    ...(q.type === 'choice' ? { options: q.options.filter((o) => o.trim()) } : {}),
    answer: str(answers?.[q.key]).trim(),
  }))

/** ✔ / ✖ / • beside a saved answer: only MCQ (and older tick) answers get a tick or cross. */
export const answerMark = (type, value) => {
  if (type === 'long' || type === 'short') return '•'
  if (isYesAnswer(value)) return '✔'
  return value === false || /^\s*no\b/i.test(str(value)) ? '✖' : '•'
}

/** A saved answer shown as text (older tick boxes read Yes / No). */
export const answerText = (type, value) =>
  typeof value === 'boolean' || type === 'yesno' ? (value ? 'Yes' : 'No') : (str(value).trim() || '—')

/** Deacon interview: option label ↔ the value older records store. */
export const deaconAnswerValue = (label) => INTERVIEW_ANSWERS.find((a) => a.label === label)?.value || label
export const deaconAnswerLabel = (value) => INTERVIEW_ANSWERS.find((a) => a.value === value)?.label || str(value)

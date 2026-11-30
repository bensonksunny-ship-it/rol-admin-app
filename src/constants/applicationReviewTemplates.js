// Application Questions & Instructions — the review questions and instructions a
// Cell Leader / Deacon sees when reviewing a Baptism or Membership application.
// Editable on /settings/application-questions (saved to Firestore
// settings/application_review_templates); these defaults are the original wording
// and apply until a template is saved, and for any template never saved.
import { INTERVIEW_QUESTIONS, INTERVIEW_ANSWERS } from './membershipInterview'

// Every review question is an MCQ (user's call, Nov 2026): the reviewer picks one
// option. Older saved types ('yesno' / 'short' / 'long') load as MCQ with Yes / No.
export const QUESTION_TYPES = [{ value: 'choice', label: 'MCQ' }]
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

/** One question, cleaned — always an MCQ with at least two options. */
export function normalizeQuestion(q, i = 0) {
  const saved = Array.isArray(q?.options) ? q.options.map(str) : []
  return {
    key: str(q?.key).trim() || `q${Date.now().toString(36)}${i}`,
    title: '', // short titles were removed from the builder (Nov 2026): the question text stands alone
    text: str(q?.text),
    hint: str(q?.hint),
    type: 'choice',
    required: q?.required !== false,
    options: saved.filter((o) => o.trim()).length >= MIN_MCQ_OPTIONS ? saved : [...MCQ_DEFAULT_OPTIONS],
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

/** Whether a question has an answer (an option picked; a legacy tick counts). */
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
    options: q.options.filter((o) => o.trim()),
    answer: str(answers?.[q.key]).trim(),
  }))

/** A saved answer shown as text (older tick boxes read Yes / No). */
export const answerText = (type, value) =>
  typeof value === 'boolean' || type === 'yesno' ? (value ? 'Yes' : 'No') : (str(value).trim() || '—')

/** Deacon interview: option label ↔ the value older records store. */
export const deaconAnswerValue = (label) => INTERVIEW_ANSWERS.find((a) => a.label === label)?.value || label
export const deaconAnswerLabel = (value) => INTERVIEW_ANSWERS.find((a) => a.value === value)?.label || str(value)

// Application Questions → "Application Forms" (Dec 2026, user's call): every field of
// the Baptism, Membership and Marriage application forms, plus the questions Caring
// adds to each form.
//
// • The built-in fields, their sections and the per-form layout (wording, required,
//   hidden, order) live in constants/applicationFormLayout.js.
// • Added questions are saved to settings/application_form_questions as
//   { baptism: [q], membership: [q], marriage: [q] } and mirrored (active only) to
//   settings/application_form_public, which the apply pages read live. A new link
//   still copies the active questions onto itself (`customQuestions`) as a fallback
//   when that read fails. The applicant's answers are saved in
//   applicant.customAnswers as [{ key, question, type, answer }].

export const FORM_KEYS = ['baptism', 'membership', 'marriage']

export const FORM_META = {
  baptism: { title: 'Baptism Application', short: 'Baptism', accent: 'sky', blurb: 'Candidate details, family, declaration and the Baptism exam.' },
  membership: { title: 'Membership Application', short: 'Membership', accent: 'amber', blurb: 'Personal details, water baptism, documents handed over and office verification.' },
  marriage: { title: 'Marriage Application', short: 'Marriage', accent: 'rose', blurb: 'Bride & Groom details, marriage / engagement / counselling, cell endorsement and documents.' },
}

// Where a standard field's answer comes from, as one plain sentence (shown in its editor).
const CHURCH_RECORD = 'Filled in from the church record when we have it. Otherwise the applicant answers it.'
export const FIELD_SOURCE_TEXT = {
  pcs: CHURCH_RECORD,
  pcsSuggest: `${CHURCH_RECORD} The applicant can suggest a correction.`,
  event: 'Filled in from the marriage event when it is known. Otherwise the applicant answers it.',
  applicant: 'The applicant answers this.',
}

// Plain name of every answer type.
export const ANSWER_TYPE_LABELS = {
  short: 'Short Text', text: 'Short Text', long: 'Long Text', address: 'Long Text', date: 'Date', select: 'Dropdown',
  choice: 'Choose One', multi: 'Choose Several', yesno: 'Yes / No', tel: 'Phone Number', email: 'Email', number: 'Number',
  file: 'Photo / File', signature: 'Signature', declaration: 'Tick to Agree', mcq: 'Multiple Choice', checklist: 'Ticked by the office',
}

// ── Additional (configurable) questions ─────────────────────────────────────

export const CUSTOM_INPUT_TYPES = ['short', 'long', 'select', 'date', 'yesno', 'file', 'declaration']
  .map((value) => ({ value, label: ANSWER_TYPE_LABELS[value] }))
export const MIN_SELECT_OPTIONS = 2

export const newCustomQuestionKey = () => `fq_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

export function normalizeCustomQuestion(q, i = 0) {
  const type = CUSTOM_INPUT_TYPES.some((t) => t.value === q?.type) ? q.type : 'short'
  return {
    key: String(q?.key || `fq_${i}`),
    text: String(q?.text || ''),
    hint: String(q?.hint || ''),
    section: String(q?.section || ''),
    type,
    options: type === 'select' ? (Array.isArray(q?.options) ? q.options.map(String) : []) : [],
    required: q?.required !== false,
    active: q?.active !== false,
  }
}

export const normalizeFormQuestions = (data) =>
  Object.fromEntries(FORM_KEYS.map((k) => [k, (Array.isArray(data?.[k]) ? data[k] : []).map(normalizeCustomQuestion)]))

/** The active questions of a form, trimmed — what a new application link carries. */
export const activeFormQuestions = (form, data) =>
  normalizeFormQuestions(data)[form]
    .filter((q) => q.active && q.text.trim())
    .map(({ key, text, hint, section, type, options, required }) => ({
      key, text: text.trim(), hint: hint.trim(), section: section.trim(), type, required,
      options: options.map((o) => o.trim()).filter(Boolean),
    }))

const answered = (q, v) => (q.type === 'declaration' ? v === true : String(v ?? '').trim() !== '')

/** Question texts of required questions still unanswered. */
export const missingCustomAnswers = (questions, answers) =>
  (questions || []).filter((q) => q.required && !answered(q, answers?.[q.key])).map((q) => q.text)

/** Stored answers: each carries its question text, so the record reads on its own.
 *  A File Upload answer is a small JPEG data URL (the apply pages run signed-out). */
export const customAnswersPayload = (questions, answers) =>
  (questions || []).filter((q) => answered(q, answers?.[q.key])).map((q) => ({
    key: q.key, question: q.text, type: q.type,
    answer: q.type === 'declaration' ? 'Agreed' : String(answers[q.key]).trim(),
  }))

/** Total characters of File Upload answers (Firestore doc size budget). */
export const customAnswersFileChars = (questions, answers) =>
  (questions || []).filter((q) => q.type === 'file').reduce((n, q) => n + String(answers?.[q.key] || '').length, 0)

/** Answers saved on an application → { key: value } to start the form from. */
export const customAnswersMap = (app) =>
  Object.fromEntries((app?.applicant?.customAnswers || []).map((a) => [a.key, a.type === 'declaration' ? true : a.answer]))

/** What still has to be fixed before an added question can be saved ('' when it is fine). */
export function customQuestionProblem(q) {
  if (!q.text.trim()) return 'Type the question text.'
  if (q.type !== 'select') return ''
  const opts = q.options.map((o) => o.trim().toLowerCase()).filter(Boolean)
  if (opts.length < MIN_SELECT_OPTIONS) return `Add at least ${MIN_SELECT_OPTIONS} dropdown options.`
  return new Set(opts).size !== opts.length ? 'Two dropdown options are the same.' : ''
}

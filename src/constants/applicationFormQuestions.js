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
  baptism: { title: 'Baptism Application Form', short: 'Baptism', accent: 'sky', blurb: 'Candidate details, family, declaration and the Baptism exam.' },
  membership: { title: 'Membership Application Form', short: 'Membership', accent: 'amber', blurb: 'Personal details, water baptism, documents handed over and office verification.' },
  marriage: { title: 'Marriage Application Form', short: 'Marriage', accent: 'rose', blurb: 'Bride & Groom details, marriage / engagement / counselling, cell endorsement and documents.' },
}

// Where a field's value comes from.
export const FIELD_SOURCES = {
  pcs: { label: 'Auto-filled from PCS', hint: 'Locked when PCS has it; asked when blank', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  pcsSuggest: { label: 'Auto-filled from PCS · Suggest Change', hint: 'Locked; the applicant can only suggest a change for Caring to confirm', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  official: { label: 'Official Name', hint: 'Starts from the PCS name; the applicant matches it to their government ID', cls: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
  officialSuggest: { label: 'Official Name · Suggest Change', hint: 'Locked from the Marriage event + PCS; the applicant can suggest a change', cls: 'bg-indigo-50 text-indigo-700 border-indigo-200' },
  event: { label: 'From Marriage event · Suggest Change', hint: 'Locked when the event has it; asked when blank', cls: 'bg-violet-50 text-violet-700 border-violet-200' },
  applicant: { label: 'Applicant-Editable', hint: 'Always answered by the applicant', cls: 'bg-sky-50 text-sky-700 border-sky-200' },
  office: { label: 'Church office', hint: 'Filled in by staff, not the applicant', cls: 'bg-slate-100 text-slate-600 border-slate-200' },
}

// Badge text for a field's input type.
export const INPUT_LABELS = {
  text: 'Text', long: 'Paragraph', date: 'Date', tel: 'Phone', email: 'Email', select: 'Select', choice: 'Choice',
  multi: 'Multi-select', yesno: 'Yes / No', file: 'File Upload', signature: 'Signature', declaration: 'Declaration',
  address: 'Address', number: 'Number', mcq: 'MCQ', checklist: 'Checklist',
}

// ── Additional (configurable) questions ─────────────────────────────────────

export const CUSTOM_INPUT_TYPES = [
  { value: 'short', label: 'Text' },
  { value: 'long', label: 'Paragraph' },
  { value: 'date', label: 'Date' },
  { value: 'select', label: 'Select' },
  { value: 'yesno', label: 'Yes / No' },
  { value: 'file', label: 'File Upload' },
  { value: 'declaration', label: 'Declaration' },
]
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

/** Problems that block saving a form's questions. */
export function customQuestionProblems(list) {
  const out = []
  ;(list || []).forEach((q, i) => {
    if (!q.text.trim()) out.push(`Question ${i + 1} has no text.`)
    if (q.type !== 'select') return
    const opts = q.options.map((o) => o.trim().toLowerCase()).filter(Boolean)
    if (opts.length < MIN_SELECT_OPTIONS) out.push(`Question ${i + 1} needs at least ${MIN_SELECT_OPTIONS} options.`)
    else if (new Set(opts).size !== opts.length) out.push(`Question ${i + 1} has the same option twice.`)
  })
  return out
}

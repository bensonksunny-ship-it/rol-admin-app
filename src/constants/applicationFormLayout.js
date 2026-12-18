// Application Questions → Application Forms: one unified, editable question list per
// form (Dec 2026, user's call — "Safe edits").
//
// Every form is a list of sections. A section holds:
//   • built-in fields  (kind 'field')  — the keyed fields the form renders from its
//     field lists. Caring can change the wording + helper text, Required / Optional,
//     hide / restore and the order within the section. The input type and where the
//     value comes from stay fixed (certificates, PCS sync and the printed forms rely
//     on them). `core` fields (name-critical / certificate fields) can't be hidden and
//     keep their Required setting.
//   • fixed blocks     (kind 'fixed')  — parts written into the form page itself
//     (photo, legal name, signature, declaration, documents, family, exam). Shown for
//     reference, locked.
//   • added questions  — Caring's own questions, fully editable, in any section that
//     `accepts` them (or the Additional Questions section).
//
// Saved per form as `<form>Layout` = { order: [itemId], fields: { id: { label, hint,
// required, hidden } } } in settings/application_form_questions, and mirrored (with the
// active questions, no staff names) to settings/application_form_public, which the
// signed-out apply pages read so a change shows on the live forms straight away.
// Item ids: built-in `f:<field key | person base>`, added question `q:<key>`.

import { BAPTISM_FIELDS, BAPTISM_DECLARATION_TEXT } from './baptismForm'
import { EXAM_SET_KEYS, EXAM_QUESTIONS_PER_SET, BAPTISM_EXAM_PASS_PERCENT } from './baptismExam'
import { MEMBERSHIP_PREFILL_FIELDS, MEMBERSHIP_APPLICANT_FIELDS, MEMBERSHIP_DOCUMENTS, MEMBERSHIP_TALENTS } from './membershipForm'
import { VERIFICATION_CHECKLIST } from './membershipRevision'
import {
  MARRIAGE_APPLICANT_EXTRA_FIELDS, MARRIAGE_PERSON_FIELDS, MARRIAGE_WEDDING_FIELDS, MARRIAGE_CELL_FIELDS,
  MARRIAGE_DOCUMENTS, MARRIAGE_PERM_ADDRESS_LABEL, MARRIAGE_FORM_APPLICANT_RELATIONS,
} from './marriageForm'

export const EXTRA_SECTION = 'extra'
const LEGAL_NAME = ['firstName', 'middleName', 'lastName']

export const fieldItemId = (key) => `f:${key}`
export const questionItemId = (key) => `q:${key}`
/** The override key of a live form field (Marriage person fields share one per side). */
export const layoutKeyOf = (f) => f.base || f.key

const inputOf = (f) => (f.type === 'date' ? 'date' : f.type === 'tel' ? 'tel' : f.type === 'email' ? 'email'
  : f.options ? (f.radio ? 'choice' : 'select') : f.multiline ? 'long' : f.age ? 'number' : 'text')

// Built-in keyed field.
const K = (f, source, { core = false, note = '' } = {}) => ({
  kind: 'field', id: fieldItemId(layoutKeyOf(f)), key: layoutKeyOf(f), label: f.label, input: inputOf(f),
  required: !!f.required, source, core, note, options: f.options || [],
})
// Fixed block.
const X = (key, label, input, required, source, note = '', options = []) => ({
  kind: 'fixed', id: `x:${key}`, key, label, input, required, source, note, options,
})
const S = (key, label, items, { accepts = false, note = '' } = {}) => ({ key, label, items, accepts, note })

const BAPTISM_CORE = ['dob', 'gender', 'fatherName', 'motherName', 'maritalStatus', 'phone']
const MEMBERSHIP_CORE = ['gender', 'dob', 'phone', 'baptismDate', 'baptismChurch']
const MARRIAGE_CORE = ['gender', 'maritalStatus', 'dob', 'phone', 'currentAddress', 'fatherName', 'motherName', 'marriageDate']

function baptismSections() {
  const body = BAPTISM_FIELDS.filter((f) => !LEGAL_NAME.includes(f.key) && f.key !== 'spouseName')
  const applicantOnly = ['baptismPlace']
  const k = (f) => K(f, applicantOnly.includes(f.key) ? 'applicant' : 'pcs', {
    core: BAPTISM_CORE.includes(f.key),
    note: f.key === 'gender' ? 'Decides “Son of / Daughter of” on the certificate'
      : ['fatherName', 'motherName'].includes(f.key) ? 'Printed on the certificate after “Son / Daughter of”'
      : f.key === 'dob' ? 'Full date (DD/MM/YYYY) — printed on the certificate as “born on”' : '',
  })
  return [
    S('intro', 'Photo', [X('photo', 'Photograph', 'file', 'optional', 'applicant')]),
    S('candidate', 'Candidate Information', [
      X('legalName', 'Full Name (First / Middle / Last)', 'text', 'required', 'official'),
      X('nameMatchesId', 'My name matches my government ID', 'declaration', 'required', 'applicant'),
      ...body.filter((f) => f.section !== 'family').map(k),
    ], { accepts: true }),
    S('family', 'Family & Personal Details', body.filter((f) => f.section === 'family').map(k), { accepts: true }),
    S('familyDetails', 'Spouse & Children', [X('family', 'Spouse & Children', 'text', 'conditional', 'pcs', 'Asked only when married')]),
    S(EXTRA_SECTION, 'Additional Questions', [], { accepts: true, note: 'Asked before the declaration.' }),
    S('declaration', 'Applicant Declaration', [
      X('declaration', BAPTISM_DECLARATION_TEXT.replace('{name}', '(applicant’s name)'), 'declaration', 'required', 'applicant'),
      X('signature', 'Signature of the Applicant', 'signature', 'required', 'applicant'),
    ]),
    S('exam', 'Baptism Confirmation Exam (after the Baptism Class)', [
      X('exam', `${EXAM_SET_KEYS.length} question sets of ${EXAM_QUESTIONS_PER_SET} multiple-choice questions, one set per applicant`, 'mcq', 'required', 'applicant', `Pass mark ${BAPTISM_EXAM_PASS_PERCENT}%. Edit the questions in the Baptism Confirmation Exam tab above`),
    ]),
    S('office', 'Office', [X('batch', 'Batch No. / Serial No.', 'text', 'optional', 'office', 'Assigned by Caring when linking to a Baptism event')]),
  ]
}

function membershipSections() {
  const fields = [...MEMBERSHIP_PREFILL_FIELDS, ...MEMBERSHIP_APPLICANT_FIELDS].filter((f) => !LEGAL_NAME.includes(f.key) && f.key !== 'currentAddress')
  const fromPcs = new Set(MEMBERSHIP_PREFILL_FIELDS.map((f) => f.key))
  return [
    S('photo', 'Photo & Name', [
      X('photo', 'Passport-size Photograph', 'file', 'required', 'applicant'),
      X('legalName', 'Full Name (First / Middle / Last)', 'text', 'required', 'official'),
      X('nameMatchesId', 'My name matches my government ID', 'declaration', 'required', 'applicant'),
    ]),
    S('details', 'Personal Details', [
      X('currentAddress', 'Current Address', 'address', 'required', 'applicant', 'Filled in from the church record when known'),
      ...fields.map((f) => K(f, fromPcs.has(f.key) ? 'pcs' : 'applicant', { core: MEMBERSHIP_CORE.includes(f.key) })),
    ], { accepts: true }),
    S('family', 'Spouse & Children', [X('family', 'Spouse & Children', 'text', 'conditional', 'pcs', 'Spouse is asked only when married')]),
    S('talents', 'Talents / Gifts', [
      X('talents', 'Talents / Gifts', 'multi', 'optional', 'applicant', '', MEMBERSHIP_TALENTS),
      X('talentsOther', 'Other talent', 'text', 'optional', 'applicant'),
    ]),
    S('waterBaptism', 'Water Baptism', [
      X('baptized', 'Baptised in water?', 'yesno', 'required', 'applicant', 'Must be Yes to apply'),
      X('hasCert', 'Have a baptism certificate?', 'yesno', 'required', 'applicant'),
      X('selfDeclaration', 'Baptism Self-Declaration', 'declaration', 'conditional', 'applicant', 'Asked only when there is no certificate'),
    ]),
    S('documents', 'Handed to the church office', MEMBERSHIP_DOCUMENTS.map((d) => X(d.key, d.confirm, 'declaration',
      d.key === 'hasSubmittedPhysicalBaptismCertificate' ? 'conditional' : 'required', 'applicant'))),
    S(EXTRA_SECTION, 'Additional Questions', [], { accepts: true, note: 'Asked before the signature.' }),
    S('signature', 'Signature', [X('signature', 'Signature of the Applicant', 'signature', 'required', 'applicant')]),
    S('office', 'Office Verification (Stage 4)', VERIFICATION_CHECKLIST.map((c) => X(c.key || c.label, c.label, 'checklist', 'required', 'office'))),
  ]
}

function marriageSections() {
  const person = MARRIAGE_PERSON_FIELDS.map((f) => K(f, 'pcsSuggest', {
    core: MARRIAGE_CORE.includes(f.base),
    note: f.age ? 'Worked out from the date of birth' : f.group === 'perm' ? MARRIAGE_PERM_ADDRESS_LABEL : '',
  }))
  return [
    S('applicant', 'Applicant & Photo', [
      X('formApplicantRelation', 'Form filled by', 'select', 'required', 'applicant', '', MARRIAGE_FORM_APPLICANT_RELATIONS),
      X('formApplicantName', 'Name of the Applicant', 'text', 'conditional', 'applicant', 'Asked only when someone else fills in the form'),
      X('photo', 'Photograph', 'file', 'optional', 'applicant'),
    ]),
    S('person', 'Bride & Groom Details (both sides)', [
      X('officialName', 'Full Name', 'text', 'required', 'officialSuggest'),
      ...MARRIAGE_APPLICANT_EXTRA_FIELDS.map((f) => K(f, 'pcsSuggest', { core: MARRIAGE_CORE.includes(f.key), note: "Applicant's side only" })),
      ...person,
    ], { note: 'Each change applies to both the Bride and the Groom.' }),
    S('wedding', 'Marriage, Engagement & Counselling', MARRIAGE_WEDDING_FIELDS.map((f) => K(f, f.event ? 'event' : 'applicant', { core: MARRIAGE_CORE.includes(f.key) })), { accepts: true }),
    S('cell', 'Cell Meeting & Endorsement', [
      ...MARRIAGE_CELL_FIELDS.map((f) => K(f, 'pcsSuggest', { note: 'From their cell group' })),
      X('endorsement', 'Cell Leader endorsement + signature', 'signature', 'required', 'office', 'Collected from the cell leader after submission'),
    ], { accepts: true }),
    S('family', 'Family', [X('children', 'Children (if any)', 'text', 'optional', 'pcs')]),
    S('documents', 'Required Documents (copies)', MARRIAGE_DOCUMENTS.map((d) => X(d.key, d.role ? `${d.label} (${d.role === 'bride' ? 'Bride' : 'Groom'})` : d.label, 'file', 'optional', 'applicant', 'Attach a scan or bring a copy'))),
    S(EXTRA_SECTION, 'Additional Questions', [], { accepts: true, note: 'Asked before the declaration.' }),
    S('declaration', 'Declaration', [
      X('declaration', 'Marriage declaration (free will, legally free to marry)', 'declaration', 'required', 'applicant'),
      X('signature', 'Signature of the Applicant', 'signature', 'required', 'applicant'),
    ]),
  ]
}

export const FORM_SECTIONS = {
  baptism: baptismSections(),
  membership: membershipSections(),
  marriage: marriageSections(),
}

/** Sections an added question can be placed in. */
export const acceptingSections = (form) => FORM_SECTIONS[form].filter((s) => s.accepts)

/** A question's section on this form (an unknown / blank section → Additional Questions). */
export const questionSection = (form, q) =>
  (acceptingSections(form).some((s) => s.key === q?.section) ? q.section : EXTRA_SECTION)

// ── Layout (overrides + order) ──────────────────────────────────────────────

const str = (v) => (typeof v === 'string' ? v : '')

export function normalizeLayout(raw) {
  const fields = {}
  for (const [k, v] of Object.entries(raw?.fields || {})) {
    if (!v || typeof v !== 'object') continue
    const o = {}
    if (str(v.label).trim()) o.label = str(v.label)
    if (str(v.hint).trim()) o.hint = str(v.hint)
    if (typeof v.required === 'boolean') o.required = v.required
    if (v.hidden === true) o.hidden = true
    if (Object.keys(o).length) fields[k] = o
  }
  return { order: Array.isArray(raw?.order) ? raw.order.map(String) : [], fields }
}

export const normalizeFormLayouts = (data, formKeys) =>
  Object.fromEntries(formKeys.map((k) => [k, normalizeLayout(data?.[`${k}Layout`])]))

const builtInById = (form) => new Map(FORM_SECTIONS[form].flatMap((s) => s.items.filter((i) => i.kind === 'field').map((i) => [i.key, i])))

/** A built-in field as the form shows it after Caring's edits (core fields keep Required, never hide). */
export function effectiveBuiltIn(form, item, layout) {
  const o = layout?.fields?.[item.key] || {}
  return {
    ...item,
    label: o.label || item.label,
    hint: o.hint || '',
    required: item.core || typeof o.required !== 'boolean' ? item.required : o.required,
    hidden: !item.core && o.hidden === true,
    edited: !!(o.label || o.hint || typeof o.required === 'boolean'),
  }
}

/** Sort `list` by the saved order (items not in it keep their place after the ordered ones). */
export function sortByOrder(list, idOf, order) {
  const rank = new Map((order || []).map((id, i) => [id, i]))
  return list.map((x, i) => ({ x, i, r: rank.has(idOf(x)) ? rank.get(idOf(x)) : 100000 + i }))
    .sort((a, b) => a.r - b.r || a.i - b.i).map((e) => e.x)
}

/**
 * Live form: the form's field list (`fields`, each with key / base) after the layout —
 * hidden ones dropped (core never), label / helper / required replaced, re-ordered.
 */
export function applyFieldLayout(form, fields, layout) {
  if (!layout) return fields
  const items = builtInById(form)
  const out = []
  for (const f of fields) {
    const item = items.get(layoutKeyOf(f))
    if (!item) { out.push(f); continue }
    const e = effectiveBuiltIn(form, item, layout)
    if (e.hidden) continue
    out.push({ ...f, label: e.label, hint: e.hint, required: e.required })
  }
  return sortByOrder(out, (f) => fieldItemId(layoutKeyOf(f)), layout.order)
}

/** Live form: added questions of one section, in the saved order. */
export const questionsInSection = (form, questions, sectionKey, layout) =>
  sortByOrder((questions || []).filter((q) => questionSection(form, q) === sectionKey), (q) => questionItemId(q.key), layout?.order)

/**
 * Live form: one section's built-in fields + added questions merged in the saved order —
 * [{ kind: 'field', f } | { kind: 'question', q }].
 */
export function sectionItems(form, sectionKey, fields, questions, layout) {
  const list = [
    ...applyFieldLayout(form, fields, layout).map((f) => ({ kind: 'field', f, id: fieldItemId(layoutKeyOf(f)) })),
    ...questionsInSection(form, questions, sectionKey, layout).map((q) => ({ kind: 'question', q, id: questionItemId(q.key) })),
  ]
  return sortByOrder(list, (x) => x.id, layout?.order)
}

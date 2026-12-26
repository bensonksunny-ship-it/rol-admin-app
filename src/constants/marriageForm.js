// Holy Matrimony / Marriage Application form — wording and field list.
//
// Fields follow the church's paper Marriage Application Form (Dec 2026); the staff modal, the public QR page
// (/marriage-apply), the office viewer and the queue all read from this one file.

import { hasValue } from './baptismForm'
import { inHouseBaptismText } from '../utils/baptismCertificate'

export { hasValue }

export const MARRIAGE_CHURCH_NAME = 'RIVER OF LIFE CHRISTIAN CHURCH - BANGALORE'
export const MARRIAGE_FORM_TITLE = 'Application for Holy Matrimony'

export const MARRIAGE_INTRO_POINTS = [
  'Both partners should be born-again believers and baptised by immersion.',
  'Pre-marital counselling with the Pastoral Office is required before the wedding date is confirmed.',
  'Please apply at least three months before the proposed wedding date.',
]

// {name} / {partner} are replaced with the applicant's and partner's full names.
export const MARRIAGE_DECLARATION_TEXT =
  'I, {name}, declare that I wish to enter into Holy Matrimony with {partner} of my own free will, that the details given here are true, and that I am legally free to marry.'

// ── Official form: River of Life Christian Church, Bangalore — Marriage Application ──
// The same field set is asked for the Bride and the Groom (MARRIAGE_PERSON_FIELDS).
// Stored keys: the applicant's side uses the base key ('dob'), the partner's side
// 'partner' + Base ('partnerDob'), so applications made before this layout still read.

/** Who fills in the form (top of the paper form). */
export const MARRIAGE_FORM_APPLICANT_RELATIONS = ['Self', 'Parent', 'Others']

export const MARRIAGE_PERSON_FIELDS = [
  { base: 'dob',            label: 'Date of Birth',          required: true, type: 'date' },
  { base: 'age',            label: 'Age',                    age: true },
  { base: 'occupation',     label: 'Occupation' },
  { base: 'education',      label: 'Education' },
  { base: 'phone',          label: 'Phone Number',           required: true, type: 'tel' },
  { base: 'currentAddress', label: 'Current Address',        required: true, wide: true },
  { base: 'fatherName',     label: "Father's Name",          required: true },
  { base: 'motherName',     label: "Mother's Name",          required: true },
  { base: 'permHouse',      label: 'House No. / Street',     group: 'perm', required: true },
  { base: 'permVillage',    label: 'Village',                group: 'perm' },
  { base: 'permTaluk',      label: 'Taluk',                  group: 'perm' },
  { base: 'permDistrictPin', label: 'District & PIN Code',   group: 'perm', required: true },
  { base: 'baptismDate',    label: 'Date of Baptism',        type: 'date' },
  { base: 'church',         label: 'Home Church' },
  { base: 'pastor',         label: "Pastor's Name" },
]
export const MARRIAGE_PERM_ADDRESS_LABEL = 'Permanent / Native Address'

/** Stored key of a person field on one side ('applicant' | 'partner'). */
export const marriagePersonKey = (side, base) => (side === 'applicant' ? base : `partner${base[0].toUpperCase()}${base.slice(1)}`)
export const marriagePersonFields = (side) => MARRIAGE_PERSON_FIELDS.map((f) => ({ ...f, key: marriagePersonKey(side, f.base) }))

// Applicant-only extras kept from the first version of the form (PCS pre-fill).
export const MARRIAGE_APPLICANT_EXTRA_FIELDS = [
  { key: 'gender',        label: 'Gender',                 required: true, options: ['Male', 'Female'] },
  { key: 'maritalStatus', label: 'Current Marital Status', required: true, options: ['Single', 'Widowed', 'Divorced'] },
  { key: 'email',         label: 'Email',                  required: false, type: 'email' },
]

// Applicant fields (name parts + extras + the person fields). Pre-filled from PCS and
// locked when known; blank → the applicant is asked.
export const MARRIAGE_APPLICANT_FIELDS = [
  { key: 'firstName',     label: 'First Name',            required: true },
  { key: 'middleName',    label: 'Middle Name',           required: false },
  { key: 'lastName',      label: 'Last Name',             required: true },
  ...MARRIAGE_APPLICANT_EXTRA_FIELDS,
  ...marriagePersonFields('applicant'),
]

// Partner: pre-filled + locked when the partner is on PCS; otherwise asked.
export const MARRIAGE_PARTNER_FIELDS = marriagePersonFields('partner')

// Marriage, engagement and premarital counselling. `event: true` = pre-filled from the
// linked Marriage event (locked, Suggest Change); asked when the event has no value yet.
export const MARRIAGE_WEDDING_FIELDS = [
  // Optional: often not known yet. The Marriage Engagement event (Caring → Events)
  // shows it until the event itself has a date.
  { key: 'preferredEngagementDate', label: 'Preferable Date for Marriage Engagement', required: false, type: 'date' },
  { key: 'marriageDate',        label: 'Date of the Marriage',                required: true, type: 'date', event: true },
  { key: 'marriagePlace',       label: 'Place of Marriage',                   required: false, event: true },
  { key: 'presidingChurch',     label: 'Presiding Church of the Marriage',    required: false, event: true },
  { key: 'solemnizationPastor', label: 'Pastor of Solemnization',             required: false, event: true },
  { key: 'counsellorName',      label: 'Name of the Premarital Counsellor',   required: false },
  { key: 'counsellingCentre',   label: 'Name of the Premarital Counselling Centre', required: false },
  { key: 'notes',               label: 'Anything the office should know',     required: false, wide: true, multiline: true },
]
export const MARRIAGE_EVENT_KEYS = MARRIAGE_WEDDING_FIELDS.filter((f) => f.event).map((f) => f.key)

// Cell meeting: from the applicant's PCS cell group (locked, Suggest Change).
export const MARRIAGE_CELL_FIELDS = [
  { key: 'cellName',       label: 'Name of the Cell Meeting You Attend', required: false },
  { key: 'cellLeaderName', label: 'Name of the Cell Leader',             required: false },
]

// Documents (paper form note). Copies only — no originals.
export const MARRIAGE_DOCUMENTS = [
  { key: 'baptismBride',   label: 'Baptism certificate', role: 'bride' },
  { key: 'baptismGroom',   label: 'Baptism certificate', role: 'groom' },
  { key: 'membershipCard', label: 'Membership card' },
  { key: 'identityCard',   label: 'Identity card' },
]
export const MARRIAGE_DOCUMENTS_NOTE = 'No need to submit originals of any documents.'

/**
 * For a baptism-certificate document: "Baptism taken at … on DD/MM/YYYY" when that
 * person was baptised at our church (no certificate needed), else ''. Stamped on the
 * link by the office; older applications fall back to the pipeline's PCS facts.
 */
export function marriageInHouseBaptism(app, d) {
  if (!d?.role) return ''
  // Unknown bride / groom → the first certificate is the applicant's, the second the partner's.
  const mine = app?.prefill?.applicantRole ? d.role === app.prefill.applicantRole : d.role === 'bride'
  const facts = app?.pipeline?.facts || {}
  const inHouse = mine ? app?.prefill?.baptisedInHouse === 'yes' || facts.baptisedInHouse === true
    : app?.prefill?.partnerBaptisedInHouse === 'yes' || facts.partnerBaptisedInHouse === true
  return inHouse ? inHouseBaptismText(marriageFieldValue(app, marriagePersonKey(mine ? 'applicant' : 'partner', 'baptismDate'))) : ''
}

// Older applications stored these under their first names.
const LEGACY_KEYS = { marriageDate: 'proposedDate', marriagePlace: 'preferredVenue', church: 'baptismChurch' }

/** Age in whole years on today's date from a YYYY-MM-DD (or Date) birth date; '' if unknown. */
export function marriageAgeFrom(dob) {
  if (!dob) return ''
  const d = dob instanceof Date ? dob : new Date(String(dob).length === 10 ? `${dob}T12:00:00` : dob)
  if (isNaN(d.getTime())) return ''
  const now = new Date()
  let age = now.getFullYear() - d.getFullYear()
  if (now.getMonth() < d.getMonth() || (now.getMonth() === d.getMonth() && now.getDate() < d.getDate())) age -= 1
  return age >= 0 && age < 130 ? String(age) : ''
}

/** Effective value: the applicant's entry wins over the pre-fill (PCS / event). */
export const marriageFieldValue = (app, key) => {
  const v = hasValue(app?.applicant?.[key]) ? app.applicant[key] : (app?.prefill?.[key] || '')
  if (hasValue(v)) return v
  if (LEGACY_KEYS[key]) return app?.applicant?.[LEGACY_KEYS[key]] || ''
  // Age: typed (override) or worked out from the date of birth.
  if (key === 'age' || key === 'partnerAge') return marriageAgeFrom(marriageFieldValue(app, key === 'age' ? 'dob' : 'partnerDob'))
  return ''
}

/** Who filled in the form: relation + name (Self → the applicant). */
export const marriageFormApplicant = (app) => {
  const rel = app?.applicant?.formApplicantRelation || ''
  const name = app?.applicant?.formApplicantName || (rel === 'Self' || !rel ? marriageApplicantName(app) : '')
  return { relation: rel, name }
}

export const marriageApplicantName = (app) => app?.applicant?.legalFullName || app?.prefill?.applicantName
  || [marriageFieldValue(app, 'firstName'), marriageFieldValue(app, 'middleName'), marriageFieldValue(app, 'lastName')].filter(hasValue).join(' ')

export const marriagePartnerName = (app) => app?.applicant?.partnerLegalFullName || app?.prefill?.partnerName || ''

/** "Asha Mathew & Joel Thomas" for lists and the viewer title. */
export const marriageCoupleName = (app) => [marriageApplicantName(app), marriagePartnerName(app)].filter(hasValue).join(' & ')

/**
 * The two people on the form in paper order (Bride, then Groom): which stored side
 * each is ('applicant' = the PCS person the link was made for, 'partner' = the other)
 * and its label. Unknown genders → "Applicant" / "Partner".
 */
export function marriageSides(app) {
  const role = app?.prefill?.applicantRole || ''
  const me = { side: 'applicant', name: marriageApplicantName(app) }
  const other = { side: 'partner', name: marriagePartnerName(app) }
  if (role === 'bride') return [{ ...me, role: 'bride', label: 'Bride' }, { ...other, role: 'groom', label: 'Groom' }]
  if (role === 'groom') return [{ ...other, role: 'bride', label: 'Bride' }, { ...me, role: 'groom', label: 'Groom' }]
  return [{ ...me, role: '', label: 'Applicant' }, { ...other, role: '', label: 'Partner' }]
}

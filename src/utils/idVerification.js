// Verification stage of Baptism, Marriage and Membership (Dec 2026, user's rule): the
// office fills in the government ID's document number and checks the name on the
// application against that ID card. Both are required before the stage completes.
//
//   check = { idType, idNumber, nameMatch: 'yes' | 'no' | '', checkedName, by?, at? }
//
// checkedName is the name that was compared: if the name changes later, it is asked again.
// Kept on: baptism / membership application → idVerification; marriage application →
// pipeline.stages.verification (applicantId… / partnerId…); a paper membership form →
// person_documents/{pcsEntryId}.idVerification. NEVER on caring_pcs, which every
// signed-in user can read.
import { marriageSides } from '../constants/marriageForm'

export const ID_TYPES = ['Aadhaar', 'Passport', 'Voter ID', 'Driving Licence']
const same = (a, b) => String(a || '').trim().replace(/\s+/g, ' ').toLowerCase() === String(b || '').trim().replace(/\s+/g, ' ').toLowerCase()

/** Letters and digits only, capitals. */
export const cleanIdNumber = (no) => String(no || '').toUpperCase().replace(/[^A-Z0-9]/g, '')

/** Aadhaar shown as 1234 5678 9012. */
export const formatIdNumber = (type, no) => (type === 'Aadhaar' ? cleanIdNumber(no).replace(/(\d{4})(?=\d)/g, '$1 ') : cleanIdNumber(no))

/** Why this number can't be right, or ''. */
export function idNumberProblem(type, no) {
  const n = cleanIdNumber(no)
  if (!n) return ''
  if (type === 'Aadhaar') return /^\d{12}$/.test(n) ? '' : 'An Aadhaar number has 12 digits.'
  return n.length < 5 ? 'This number looks too short.' : ''
}

/** The answer to "does the name match?", dropped when the name has changed since. */
export const nameMatchOf = (check, name) => (check?.nameMatch && same(check.checkedName, name) ? check.nameMatch : '')

/** ID type or number not (properly) recorded: what is needed, or ''. Blocks downloads (useIdNumberGate). */
export const idNumberMissing = (check) => [
  !check?.idType && 'type of ID card',
  !cleanIdNumber(check?.idNumber) ? 'ID card number' : idNumberProblem(check?.idType, check?.idNumber) && 'a valid ID card number',
].filter(Boolean).join(', ')

/** What is still needed, in words; [] when the ID check is complete. */
export function idCheckMissing(check, name) {
  const match = nameMatchOf(check, name)
  return [
    !check?.idType && 'ID type',
    !cleanIdNumber(check?.idNumber) ? 'document number' : idNumberProblem(check?.idType, check?.idNumber) && 'a valid document number',
    match === 'no' ? 'the name corrected to match the ID card' : !match && 'the name check',
  ].filter(Boolean)
}

/** Ready to store. */
export const idCheckRecord = (check, by = '') => ({
  idType: check?.idType || '', idNumber: cleanIdNumber(check?.idNumber),
  nameMatch: check?.nameMatch || '', checkedName: check?.checkedName || '',
  by: by || '', at: new Date().toISOString(),
})

/** Marriage: one partner's check out of the Stage 4 record. */
export const marriageIdCheck = (rec, side) => ({
  idType: rec?.[`${side}IdType`] || '', idNumber: rec?.[`${side}IdNumber`] || '',
  nameMatch: rec?.[`${side}NameMatch`] || '', checkedName: rec?.[`${side}CheckedName`] || '',
})
/** …and a change to it, back in the record's keys. */
export const marriageIdPatch = (side, patch) => Object.fromEntries(
  Object.entries(patch).map(([k, v]) => [`${side}${k[0].toUpperCase()}${k.slice(1)}`, v]))

/** Recorded checks as [label, text] rows, for the application view and the printed form. */
export function idCheckRows(type, app) {
  const text = (c) => [
    [c.idType, `No. ${formatIdNumber(c.idType, c.idNumber)}`].filter(Boolean).join(', '),
    c.nameMatch === 'yes' ? 'Name matches the ID' : c.nameMatch === 'no' ? 'Name does NOT match the ID' : '',
  ].filter(Boolean).join(' · ')
  if (type === 'marriage') {
    const rec = app?.pipeline?.stages?.verification
    return marriageSides(app).map((s) => [s.label, marriageIdCheck(rec, s.side)])
      .filter(([, c]) => c.idNumber).map(([label, c]) => [`Government ID card (${label})`, text(c)])
  }
  return app?.idVerification?.idNumber ? [['Government ID card', text(app.idVerification)]] : []
}

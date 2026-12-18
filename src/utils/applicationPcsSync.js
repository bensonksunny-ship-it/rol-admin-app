// Verified application → PCS Member Profile (Dec 2026, user's call).
//
// When a Baptism, Membership or Marriage application is Verified / Approved, its
// submitted answers are routed into the PCS profile by category:
//   • Contact & Personal  — phone, email, date of birth, native place, current /
//                           permanent address, gender, occupation, education, and
//                           the verified Official Name (caring_pcs.legalName; the
//                           Display Name is never touched)
//   • Personal & Family   — marital status, spouse, parents (children / spouse
//                           details go through syncApplicationFamilyToProfile)
//   • Spiritual           — baptism date / church
//   • Activity History    — one "… application verified" line (firestore.js)
//
// Safe merge: a value is written only where PCS is blank. Anything already on PCS
// (verified earlier, or newer than the application) is kept; a blank answer never
// clears anything. Pure functions: the reads / writes live in
// services/firestore.js → syncVerifiedApplicationToPcs.

export const PCS_SYNC_CATEGORY = {
  phone: 'Contact & Personal', email: 'Contact & Personal', dob: 'Contact & Personal', nativity: 'Contact & Personal',
  currentPlace: 'Contact & Personal', permanentAddress: 'Contact & Personal', gender: 'Contact & Personal',
  occupation: 'Contact & Personal', education: 'Contact & Personal', legalName: 'Contact & Personal',
  maritalStatus: 'Personal', spouseName: 'Personal', fatherName: 'Personal', motherName: 'Personal',
  baptised: 'Spiritual', baptismDate: 'Spiritual', baptismChurch: 'Spiritual', baptismPlace: 'Spiritual',
  photoUrl: 'Contact & Personal',
}

export const PCS_SYNC_LABEL = {
  phone: 'Phone', email: 'Email', dob: 'Date of Birth', nativity: 'Native Place', currentPlace: 'Current Address',
  permanentAddress: 'Permanent Address', gender: 'Gender', occupation: 'Occupation', education: 'Education',
  legalName: 'Official Name', maritalStatus: 'Marital Status', spouseName: 'Spouse Name', fatherName: "Father's Name",
  motherName: "Mother's Name", baptised: 'Baptised', baptismDate: 'Baptism Date', baptismChurch: 'Baptism Church',
  baptismPlace: 'Baptism Place', photoUrl: 'Photo',
}

const s = (v) => String(v ?? '').trim()
const join = (...parts) => parts.map(s).filter(Boolean).join(', ')

/** Answer on the submitted application (applicant's answer, else the pre-fill). */
const answer = (app) => (k) => s(app?.applicant?.[k]) || s(app?.prefill?.[k])

const nameFromParts = (v) => [v('firstName'), v('middleName'), v('lastName')].filter(Boolean).join(' ')

/** Marriage person fields for one side ('applicant' base keys, partner 'partnerX'). */
function marriageSide(v, side) {
  const k = (base) => (side === 'applicant' ? base : `partner${base[0].toUpperCase()}${base.slice(1)}`)
  return {
    phone: v(k('phone')), dob: v(k('dob')), occupation: v(k('occupation')), education: v(k('education')),
    currentPlace: v(k('currentAddress')), fatherName: v(k('fatherName')), motherName: v(k('motherName')),
    permanentAddress: join(v(k('permHouse')), v(k('permVillage')), v(k('permTaluk')), v(k('permDistrictPin'))),
    baptismDate: v(k('baptismDate')),
    ...(side === 'applicant' ? { email: v('email'), gender: v('gender') } : {}),
  }
}

/**
 * The people an application updates and the values for each:
 * [{ side: 'applicant' | 'partner', values: { profileField: value }, officialName }]
 * The applicant is app.pcsEntryId; a marriage partner is synced only when on PCS.
 */
export function applicationPcsTargets(type, app) {
  if (!app) return []
  const v = answer(app)
  if (type === 'baptism') {
    const married = v('maritalStatus') === 'Married'
    return [{
      side: 'applicant',
      officialName: nameFromParts(v),
      values: {
        phone: v('phone'), email: v('email'), dob: v('dob'), gender: v('gender'),
        currentPlace: join(v('street'), v('city'), v('state'), v('zip'), v('country')),
        fatherName: v('fatherName'), motherName: v('motherName'),
        maritalStatus: v('maritalStatus'), spouseName: married ? v('spouseName') : '',
      },
    }]
  }
  if (type === 'membership') {
    const baptismDate = v('baptismDate')
    return [{
      side: 'applicant',
      officialName: nameFromParts(v),
      values: {
        phone: v('phone'), email: v('email'), dob: v('dob'), gender: v('gender'),
        currentPlace: v('currentAddress'), permanentAddress: v('permanentAddress'),
        // Baptism declared on the form (Membership needs it). Withheld while a
        // baptism is in process — see `baptismInProcess` in mergeVerifiedValues.
        baptised: baptismDate ? 'yes' : '', baptismDate, baptismChurch: v('baptismChurch'),
      },
    }]
  }
  if (type === 'marriage') {
    return [
      { side: 'applicant', officialName: s(app.applicant?.legalFullName) || s(app.prefill?.applicantName), values: marriageSide(v, 'applicant') },
      { side: 'partner', officialName: s(app.applicant?.partnerLegalFullName) || s(app.prefill?.partnerName), values: marriageSide(v, 'partner') },
    ]
  }
  return []
}

const SPIRITUAL_BAPTISM = ['baptised', 'baptismDate', 'baptismChurch', 'baptismPlace']

/**
 * Safe merge: only fields where the application has a value and PCS has none.
 * `current(field)` = the value the PCS profile shows now (member profile, else the
 * PCS entry / visitor record). Baptism fields are left alone while a baptism is in
 * process (Baptised only when its event is marked Completed).
 */
export function mergeVerifiedValues(values, current, { baptismInProcess = false } = {}) {
  const patch = {}
  for (const [field, value] of Object.entries(values || {})) {
    if (!s(value) || s(current(field))) continue
    if (baptismInProcess && SPIRITUAL_BAPTISM.includes(field)) continue
    patch[field] = s(value)
  }
  return patch
}

/** "Contact & Personal: Phone, Email · Personal: Father's Name" for Activity History. */
export function describeSyncedFields(fields) {
  const byCat = {}
  for (const f of fields) (byCat[PCS_SYNC_CATEGORY[f] || 'Profile'] ||= []).push(PCS_SYNC_LABEL[f] || f)
  return Object.entries(byCat).map(([cat, labels]) => `${cat}: ${labels.join(', ')}`).join(' · ')
}

/** "Saved · PCS updated: Personal: Father's Name" — the note shown after a save. */
export function baptismEditResultNote(result) {
  if (!result?.changed?.length) return result?.notesChanged ? 'Notes saved.' : 'No changes to save.'
  const parts = ['Changes saved.']
  if (result.synced?.length) parts.push(`PCS updated — ${describeSyncedFields(result.synced)}.`)
  if (result.photoError) parts.push(result.photoError)
  if (result.kept?.length) parts.push(`PCS kept its own ${describeSyncedFields(result.kept)} (different from the application) — change it in PCS if needed.`)
  return parts.join(' ')
}
